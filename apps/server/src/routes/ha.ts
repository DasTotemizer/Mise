import type { FastifyInstance } from 'fastify';
import { and, asc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import { normaliseName, todayISO, formatQty, pluralUnit } from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { runCommand } from '../commands/index.js';
import { requireScope } from '../lib/auth.js';
import { AppError } from '../lib/errors.js';
import { HouseholdData } from '../services/household.js';
import { getIntegrations, getSetting } from '../services/settings.js';
import { sendPush } from '../services/push.js';

/**
 * Home Assistant API. Home Assistant authenticates with a Mise API token
 * (scope "ha"), so Mise never stores Home Assistant credentials. Writes go
 * through the same command engine as the app.
 */
export function haRoutes(app: FastifyInstance, db: DB) {
  async function guard(req: Parameters<typeof requireScope>[0]) {
    const a = requireScope(req, 'ha');
    const settings = await getIntegrations(db, a.householdId);
    if (!settings.homeAssistant.enabled) throw new AppError('ha_disabled', 'Home Assistant integration is turned off in Mise settings', 403);
    return a;
  }

  app.get('/api/ha/state', async (req) => {
    const a = await guard(req);
    const data = new HouseholdData(db, a.householdId);
    const [stock, low, expiring, shopping, nextMeal, budget, holiday] = await Promise.all([
      data.stock(),
      data.lowStock(),
      data.expiring(3),
      data.shoppingItems(),
      data.nextMeal(),
      data.budget(),
      data.holidayToday(),
    ]);
    const cooking = await getSetting<{ active: boolean; recipe: string | null } | null>(db, a.householdId, 'cooking_state', null);
    const byLocation = new Map<string, number>();
    for (const r of stock.summary) for (const l of r.byLocation) if (l.location) byLocation.set(l.location.name, (byLocation.get(l.location.name) ?? 0) + l.quantity);
    return {
      stock_items: stock.summary.filter((r) => r.total > 0).length,
      stock_by_location: Object.fromEntries(byLocation),
      low_stock_count: low.length,
      low_stock: low.map((l) => l.name),
      expiring_count: expiring.length,
      expiring: expiring.map((e) => ({ name: e.name, date: e.date, estimated: e.confidence !== 'confirmed' })),
      shopping_count: shopping.length,
      shopping: shopping.map((i) => i.text),
      next_meal: nextMeal,
      budget: { month: budget.month, budget: budget.budget, spent: budget.spent, remaining: budget.remaining, forecast: budget.forecast, over: budget.remaining !== null && budget.remaining < 0 },
      cooking: { active: !!cooking?.active, recipe: cooking?.recipe ?? null },
      holiday,
    };
  });

  app.get('/api/ha/events', async (req) => {
    const a = await guard(req);
    const { since } = z.object({ since: z.coerce.number().int().min(0).default(0) }).parse(req.query);
    const rows = await db
      .select()
      .from(s.haEvents)
      .where(and(eq(s.haEvents.householdId, a.householdId), gt(s.haEvents.id, since)))
      .orderBy(asc(s.haEvents.id))
      .limit(200);
    // First call: only return the cursor, so HA does not replay history.
    if (since === 0) {
      const last = await db.select({ id: s.haEvents.id }).from(s.haEvents).where(eq(s.haEvents.householdId, a.householdId)).orderBy(asc(s.haEvents.id));
      return { cursor: last.length ? last[last.length - 1].id : 0, events: [] };
    }
    return { cursor: rows.length ? rows[rows.length - 1].id : since, events: rows.map((r) => ({ id: r.id, type: r.type, data: r.data, at: r.createdAt })) };
  });

  app.get('/api/ha/shopping', async (req) => {
    const a = await guard(req);
    const items = await new HouseholdData(db, a.householdId).shoppingItems();
    return items.map((i) => ({ id: i.id, summary: i.quantity > 1 ? `${i.text} ×${formatQty(i.quantity)}` : i.text, status: i.state === 'in_trolley' ? 'completed' : 'needs_action', version: i.version }));
  });

  app.post('/api/ha/shopping', async (req) => {
    const a = await guard(req);
    const raw = z.object({ text: z.string().trim().min(1).max(120), quantity: z.number().positive().max(100).optional() }).parse(req.body);
    const split = splitQuantity(raw.text);
    const body = { text: split.text, quantity: raw.quantity ?? split.quantity };
    const data = new HouseholdData(db, a.householdId);
    const listId = await data.mainListId();
    if (!listId) throw new AppError('no_list', 'No shopping list exists', 409);
    const existing = (await data.shoppingItems()).find((i) => i.text.toLowerCase() === body.text.toLowerCase());
    if (existing) return { ok: true, id: existing.id, duplicate: true, speech: `${body.text} is already on the list.` };
    const { products } = await data.stock();
    const product = products.find((p) => normaliseName(p.name) === normaliseName(body.text));
    const id = crypto.randomUUID();
    const res = await runCommand(db, { householdId: a.householdId, userId: a.userId, via: 'ha' }, {
      id: crypto.randomUUID(),
      type: 'entity.upsert',
      createdAt: new Date().toISOString(),
      payload: {
        entity: 'listItems',
        id,
        fields: {
          listId,
          text: product?.name ?? body.text,
          quantity: body.quantity ?? 1,
          productId: product?.id ?? null,
          retailerId: product?.preferredRetailerId ?? null,
          aisle: product?.aisle ?? null,
        },
      },
    });
    if (!res.ok) throw new AppError(res.code ?? 'failed', res.error ?? 'Could not add the item', 400);
    return { ok: true, id, speech: `Added ${body.text} to the shopping list.` };
  });

  app.post('/api/ha/shopping/:id', async (req) => {
    const a = await guard(req);
    const { id } = req.params as { id: string };
    const body = z.object({ status: z.enum(['completed', 'needs_action']).optional(), text: z.string().trim().min(1).max(120).optional() }).parse(req.body);
    const fields: Record<string, unknown> = {};
    // Ticking in Home Assistant means "in the trolley", never "in stock".
    if (body.status) fields.state = body.status === 'completed' ? 'in_trolley' : 'needed';
    if (body.text) {
      // HA sends back the summary we gave it ("Bread ×2"), so split the quantity off again.
      const t = splitQuantity(body.text);
      fields.text = t.text;
      if (t.quantity) fields.quantity = t.quantity;
    }
    const [item] = await db.select().from(s.listItems).where(and(eq(s.listItems.id, id), eq(s.listItems.householdId, a.householdId))).limit(1);
    if (!item) throw new AppError('not_found', 'Item not found', 404);
    const res = await runCommand(db, { householdId: a.householdId, userId: a.userId, via: 'ha' }, {
      id: crypto.randomUUID(),
      type: 'entity.upsert',
      createdAt: new Date().toISOString(),
      payload: { entity: 'listItems', id, fields: { listId: item.listId, ...fields } },
    });
    if (!res.ok) throw new AppError(res.code ?? 'failed', res.error ?? 'Could not update the item', 400);
    return { ok: true };
  });

  app.delete('/api/ha/shopping/:id', async (req) => {
    const a = await guard(req);
    const { id } = req.params as { id: string };
    const res = await runCommand(db, { householdId: a.householdId, userId: a.userId, via: 'ha' }, {
      id: crypto.randomUUID(),
      type: 'entity.delete',
      createdAt: new Date().toISOString(),
      payload: { entity: 'listItems', id },
    });
    if (!res.ok) throw new AppError(res.code ?? 'failed', res.error ?? 'Could not remove the item', 400);
    return { ok: true };
  });

  /** Adds stock by name, using the product's remembered location. */
  app.post('/api/ha/stock', async (req) => {
    const a = await guard(req);
    const body = z.object({ text: z.string().trim().min(1).max(120), quantity: z.number().positive().max(100).default(1) }).parse(req.body);
    const { products } = await new HouseholdData(db, a.householdId).stock();
    const key = normaliseName(body.text);
    const product = products.find((p) => normaliseName(p.name) === key) ?? products.find((p) => normaliseName(p.name).includes(key));
    if (!product) return { ok: false, speech: `I don't know ${body.text} yet. Add it once in the Mise app first.` };
    if (!product.defaultLocationId) return { ok: false, speech: `I don't know where ${product.name} is kept. Add it in the Mise app first.` };
    const res = await runCommand(db, { householdId: a.householdId, userId: a.userId, via: 'ha' }, {
      id: crypto.randomUUID(),
      type: 'stock.add',
      createdAt: new Date().toISOString(),
      payload: { batchId: crypto.randomUUID(), productId: product.id, locationId: product.defaultLocationId, quantity: body.quantity },
    });
    if (!res.ok) return { ok: false, speech: res.error };
    return { ok: true, speech: `Added ${formatQty(body.quantity)} ${pluralUnit(product.unit, body.quantity)} of ${product.name}.` };
  });

  /** Answers simple questions deterministically, for Assist voice intents. */
  app.post('/api/ha/ask', async (req) => {
    const a = await guard(req);
    const { question } = z.object({ question: z.string().trim().min(1).max(300) }).parse(req.body);
    return { speech: await answer(new HouseholdData(db, a.householdId), question) };
  });

  /** Presence hook: an HA automation calls this when someone is near a shop or arriving home. */
  app.post('/api/ha/presence', async (req) => {
    const a = await guard(req);
    const body = z.object({ event: z.enum(['near_shop', 'arriving_home']), person: z.string().max(60).optional(), shop: z.string().max(60).optional() }).parse(req.body);
    const data = new HouseholdData(db, a.householdId);
    if (await data.holidayToday()) return { ok: true, notified: 0 };
    const items = await data.shoppingItems();
    if (body.event !== 'near_shop' || !items.length) return { ok: true, notified: 0 };
    const users = await db.select().from(s.users).where(and(eq(s.users.householdId, a.householdId), eq(s.users.deleted, false)));
    const target = body.person ? users.filter((u) => u.displayName.toLowerCase() === body.person!.toLowerCase()) : users;
    let n = 0;
    for (const u of target) n += await sendPush(db, u.id, { title: body.shop ? `Near ${body.shop}` : 'Near a shop', body: `${items.length} item${items.length === 1 ? '' : 's'} on the shopping list`, url: '/shopping', tag: 'near-shop' });
    return { ok: true, notified: n };
  });
}

/** "Bread ×2" or "Bread x 2" → { text: "Bread", quantity: 2 }. */
export function splitQuantity(input: string): { text: string; quantity?: number } {
  const m = /^(.*\S)\s*[×x]\s*(\d+(?:\.\d+)?)$/i.exec(input.trim());
  if (!m) return { text: input.trim() };
  const q = Number(m[2]);
  return q > 0 && q <= 100 ? { text: m[1], quantity: q } : { text: input.trim() };
}

export async function answer(data: HouseholdData, q: string): Promise<string> {
  const text = q.toLowerCase().replace(/[?!.]/g, '').trim();
  if (/(dinner|tea|supper|next meal|what.*(eat|cook)|meal plan)/.test(text)) {
    const m = await data.nextMeal();
    return m ? `${m.date === todayISO() ? 'Today' : m.date}: ${m.title} for ${m.slot}.` : 'Nothing is planned yet.';
  }
  if (/(expir|going off|use up|out of date)/.test(text)) {
    const e = await data.expiring(3);
    if (!e.length) return 'Nothing is close to its date.';
    return `${e.length} item${e.length === 1 ? '' : 's'} to use soon: ${e.slice(0, 5).map((x) => x.name).join(', ')}.`;
  }
  if (/shopping list/.test(text)) {
    const items = await data.shoppingItems();
    if (!items.length) return 'The shopping list is empty.';
    return `${items.length} item${items.length === 1 ? '' : 's'}: ${items.slice(0, 8).map((i) => i.text).join(', ')}${items.length > 8 ? ', and more' : ''}.`;
  }
  if (/(budget|spent|spending)/.test(text)) {
    const b = await data.budget();
    if (b.budget === null) return `You've spent £${b.spent.toFixed(2)} on food this month. No budget is set.`;
    return `£${b.spent.toFixed(2)} of £${b.budget.toFixed(2)} spent this month.`;
  }
  const m = text.match(/(?:do we have|have we got|is there|are there|how many|how much)\s+(?:any\s+)?(.+?)(?:\s+left|\s+in stock|\s+in the house)?$/);
  if (m) {
    const item = m[1].replace(/^(some|the)\s+/, '');
    const rows = await data.searchStock(item);
    if (!rows.length) {
      const key = normaliseName(item);
      const all = await data.searchStock();
      const fuzzy = all.filter((r) => normaliseName(r.name).includes(key) || key.includes(normaliseName(r.name)));
      if (!fuzzy.length) return `No ${item} in stock.`;
      rows.push(...fuzzy);
    }
    return rows
      .slice(0, 3)
      .map((r) => `${formatQty(r.total)} ${pluralUnit(r.unit, r.total)} of ${r.name}${r.remaining_percent !== null ? ` (open, about ${r.remaining_percent}% left)` : ''}${r.locations.length ? ` in ${r.locations.map((l) => l.split(':')[0]).join(' and ')}` : ''}`)
      .join('; ')
      .concat('.');
  }
  return "Sorry, I can answer about stock, the shopping list, what's for dinner, what's expiring and the food budget.";
}
