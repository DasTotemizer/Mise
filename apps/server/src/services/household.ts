import { and, eq, gte, lte, lt, desc } from 'drizzle-orm';
import {
  budgetSummary,
  effectiveExpiry,
  expiryStatus,
  householdAway,
  ingredientAvailability,
  summariseStock,
  todayISO,
  type Absence,
  type ListItem,
  type PlannedMeal,
  type PriceObservation,
  type Product,
  type Recipe,
  type StockBatch,
  type StorageLocation,
  type Exclusion,
  type Routine,
  isoWeekday,
  addDays,
} from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';

/** Read-only household views shared by Home Assistant and the AI assistant. */
export class HouseholdData {
  constructor(
    private db: DB,
    private householdId: string,
  ) {}

  private live<T extends { householdId: unknown; deleted: unknown }>(t: T) {
    return and(eq(t.householdId as never, this.householdId), eq(t.deleted as never, false));
  }

  async stock() {
    const [products, batches, locations] = await Promise.all([
      this.db.select().from(s.products).where(this.live(s.products)),
      this.db.select().from(s.batches).where(this.live(s.batches)),
      this.db.select().from(s.locations).where(this.live(s.locations)),
    ]);
    return {
      products: products as unknown as Product[],
      locations: locations as unknown as StorageLocation[],
      summary: summariseStock(products as unknown as Product[], batches as unknown as StockBatch[], locations as unknown as StorageLocation[]),
    };
  }

  async searchStock(query?: string) {
    const { summary } = await this.stock();
    const q = query?.toLowerCase().trim();
    return summary
      .filter((r) => r.total > 0)
      .filter((r) => !q || r.product.name.toLowerCase().includes(q) || (r.product.brand ?? '').toLowerCase().includes(q))
      .slice(0, 60)
      .map((r) => ({
        name: r.product.name,
        total: r.total,
        unit: r.product.unit,
        locations: r.byLocation.map((l) => `${l.location?.name ?? '?'}: ${l.quantity}`),
        soonest_date: r.soonest?.date ?? null,
        soonest_date_kind: r.soonest ? r.soonest.label : null,
        opened: r.batches.some((b) => !!b.openedAt),
        remaining_percent: r.batches.find((b) => b.remainingPercent !== null)?.remainingPercent ?? null,
      }));
  }

  async expiring(days = 3) {
    const { summary } = await this.stock();
    const today = todayISO();
    const out: { name: string; date: string; status: string; confidence: string; quantity: number; location: string | undefined }[] = [];
    for (const r of summary) {
      for (const b of r.batches) {
        const e = effectiveExpiry(b);
        const st = expiryStatus(e.date, today, days);
        if (st === 'expired' || st === 'today' || st === 'soon') {
          out.push({ name: r.product.name, date: e.date!, status: st, confidence: e.confidence, quantity: b.quantity, location: r.byLocation.find((l) => l.location?.id === b.locationId)?.location?.name });
        }
      }
    }
    return out.sort((a, b) => a.date.localeCompare(b.date));
  }

  async lowStock() {
    const { summary } = await this.stock();
    return summary.filter((r) => r.lowStock).map((r) => ({ name: r.product.name, total: r.total, min: r.product.minStock }));
  }

  async shoppingItems(): Promise<ListItem[]> {
    const items = await this.db.select().from(s.listItems).where(this.live(s.listItems));
    const lists = await this.db.select().from(s.lists).where(this.live(s.lists));
    const main = lists.find((l) => l.isMain) ?? lists[0];
    return (items as unknown as ListItem[]).filter((i) => (!main || i.listId === main.id) && (i.state === 'needed' || i.state === 'in_trolley'));
  }

  async mainListId(): Promise<string | null> {
    const lists = await this.db.select().from(s.lists).where(this.live(s.lists));
    return (lists.find((l) => l.isMain) ?? lists[0])?.id ?? null;
  }

  async meals(from: string, to: string): Promise<PlannedMeal[]> {
    const rows = await this.db
      .select()
      .from(s.meals)
      .where(and(this.live(s.meals), gte(s.meals.date, from), lte(s.meals.date, to)));
    return rows as unknown as PlannedMeal[];
  }

  async absences(): Promise<Absence[]> {
    return (await this.db.select().from(s.absences).where(this.live(s.absences))) as unknown as Absence[];
  }

  async routines(): Promise<Routine[]> {
    return (await this.db.select().from(s.routines).where(this.live(s.routines))) as unknown as Routine[];
  }

  /** The next planned meal from today, never invented: routines only count when active and not on holiday. */
  async nextMeal(): Promise<{ date: string; slot: string; title: string } | null> {
    const today = todayISO();
    const meals = (await this.meals(today, addDays(today, 14))).filter((m) => m.confirmation === 'pending' && m.kind !== 'away');
    const order = { breakfast: 0, lunch: 1, dinner: 2 } as const;
    meals.sort((a, b) => a.date.localeCompare(b.date) || order[a.slot] - order[b.slot]);
    const hour = new Date().getHours();
    const upcoming = meals.find((m) => m.date > today || (m.slot === 'dinner' ? hour < 21 : m.slot === 'lunch' ? hour < 14 : hour < 10));
    return upcoming ? { date: upcoming.date, slot: upcoming.slot, title: upcoming.title } : null;
  }

  async recipes(): Promise<Recipe[]> {
    return (await this.db.select().from(s.recipes).where(this.live(s.recipes))) as unknown as Recipe[];
  }

  async searchRecipes(query?: string) {
    const [recipes, { summary }] = await Promise.all([this.recipes(), this.stock()]);
    const q = query?.toLowerCase().trim();
    return recipes
      .filter((r) => !r.adaptedFromId || true)
      .filter((r) => !q || r.title.toLowerCase().includes(q) || r.ingredients.some((i) => i.text.toLowerCase().includes(q)) || (r.cuisine ?? '').toLowerCase().includes(q))
      .slice(0, 30)
      .map((r) => {
        const av = ingredientAvailability(r, summary);
        return {
          id: r.id,
          title: r.title,
          minutes: (r.prepMinutes ?? 0) + (r.cookMinutes ?? 0) || null,
          favourite: r.favourite,
          availability: av.status,
          missing: av.missing.map((m) => m.name || m.text).slice(0, 8),
          last_cooked: r.lastCookedAt ? String(r.lastCookedAt).slice(0, 10) : null,
        };
      });
  }

  async exclusions(): Promise<Exclusion[]> {
    return (await this.db.select().from(s.exclusions).where(this.live(s.exclusions))) as unknown as Exclusion[];
  }

  async recentMeals(days = 21) {
    const today = todayISO();
    const rows = await this.db
      .select()
      .from(s.meals)
      .where(and(this.live(s.meals), gte(s.meals.date, addDays(today, -days)), lte(s.meals.date, today)))
      .orderBy(desc(s.meals.date));
    return rows.filter((m) => m.confirmation === 'made').map((m) => ({ date: m.date, title: m.title }));
  }

  async budget(month = todayISO().slice(0, 7)) {
    const prices = (await this.db
      .select()
      .from(s.prices)
      .where(and(this.live(s.prices), gte(s.prices.observedOn, `${month}-01`), lt(s.prices.observedOn, nextMonthStart(month))))) as unknown as PriceObservation[];
    const [b] = await this.db
      .select()
      .from(s.budgets)
      .where(and(this.live(s.budgets), eq(s.budgets.month, month)));
    return budgetSummary(month, prices, b?.amount ?? null);
  }

  async holidayToday(): Promise<boolean> {
    return householdAway(todayISO(), await this.absences());
  }

  async routineToday(slot: string): Promise<string | null> {
    const today = todayISO();
    if (await this.holidayToday()) return null;
    const r = (await this.routines()).find((x) => x.active && x.slot === slot && x.weekdays.includes(isoWeekday(today)));
    return r?.title ?? null;
  }
}

function nextMonthStart(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
