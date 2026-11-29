import { and, eq, gt, ne, sql } from 'drizzle-orm';
import { entityFieldSchemas, type CommandPayload, type EditableEntity } from '@mise/shared';
import * as s from '../db/schema.js';
import { AppError, badRequest, forbidden } from '../lib/errors.js';
import { audit, getRow, insertRow, updateRow, type WriteContext } from '../lib/sync.js';

const PERSONAL: EditableEntity[] = ['ratings', 'notes'];

const DEFAULTS: Partial<Record<EditableEntity, Record<string, unknown>>> = {
  products: { unit: 'item', isFood: true, barcodes: [], source: 'manual', favourite: false },
  listItems: { quantity: 1, state: 'needed' },
  recipes: { ingredients: [], steps: [], categories: [] },
  routines: { active: true },
};

function eqish(a: unknown, b: unknown): boolean {
  if (a instanceof Date) a = a.toISOString();
  if (b instanceof Date) b = b.toISOString();
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export const entityHandlers = {
  async 'entity.upsert'(ctx: WriteContext, p: CommandPayload<'entity.upsert'>) {
    const schema = entityFieldSchemas[p.entity];
    const existing = await getRow<Record<string, unknown>>(ctx, p.entity, p.id);

    if (!existing) {
      const parsed = schema.safeParse(p.fields);
      if (!parsed.success) throw badRequest('Some fields are not valid', parsed.error.flatten());
      const values: Record<string, unknown> = { ...DEFAULTS[p.entity], ...parsed.data, id: p.id };
      if (PERSONAL.includes(p.entity)) values.userId = ctx.userId;
      if (p.entity === 'listItems') values.addedById = ctx.userId;
      await beforeWrite(ctx, p.entity, values, null);
      await insertRow(ctx, p.entity, values);
      afterWrite(ctx, p.entity, values);
      return { created: true };
    }

    if (existing.deleted) throw new AppError('deleted', 'This was deleted on another device', 409);
    if (PERSONAL.includes(p.entity) && existing.userId !== ctx.userId) throw forbidden('You can only change your own ratings and notes');

    const parsed = (schema as unknown as { partial: () => typeof schema }).partial().safeParse(p.fields);
    if (!parsed.success) throw badRequest('Some fields are not valid', parsed.error.flatten());
    const patch = parsed.data as Record<string, unknown>;

    // Conflict detection: a field changed elsewhere since this device saw it.
    const conflicts: Record<string, { yours: unknown; theirs: unknown }> = {};
    if (p.base) {
      for (const [k, baseVal] of Object.entries(p.base)) {
        if (!(k in patch)) continue;
        if (!eqish(existing[k], baseVal) && !eqish(existing[k], patch[k])) conflicts[k] = { yours: patch[k], theirs: existing[k] };
      }
    }
    await beforeWrite(ctx, p.entity, { ...existing, ...patch }, existing);
    await updateRow(ctx, p.entity, p.id, patch);
    if (Object.keys(conflicts).length) {
      // Latest edit wins, but the overwritten value is kept so it can be restored.
      await audit(ctx, 'conflict', p.entity, p.id, `Edited at the same time on two devices: ${Object.keys(conflicts).join(', ')}`, {
        entity: p.entity,
        fields: conflicts,
      });
    }
    afterWrite(ctx, p.entity, { ...existing, ...patch });
    return { created: false, conflicts: Object.keys(conflicts) };
  },

  async 'entity.delete'(ctx: WriteContext, p: CommandPayload<'entity.delete'>) {
    const existing = await getRow<Record<string, unknown>>(ctx, p.entity, p.id);
    if (!existing || existing.deleted) return { deleted: false };
    if (PERSONAL.includes(p.entity) && existing.userId !== ctx.userId) throw forbidden();
    if (p.entity === 'locations') {
      const [{ n }] = await ctx.tx
        .select({ n: sql<number>`count(*)::int` })
        .from(s.batches)
        .where(and(eq(s.batches.householdId, ctx.householdId), eq(s.batches.locationId, p.id), gt(s.batches.quantity, 0), eq(s.batches.deleted, false)));
      if (n > 0) throw new AppError('not_empty', `Move or remove the ${n} item${n === 1 ? '' : 's'} stored here first`, 409);
    }
    if (p.entity === 'products') {
      const [{ n }] = await ctx.tx
        .select({ n: sql<number>`count(*)::int` })
        .from(s.batches)
        .where(and(eq(s.batches.householdId, ctx.householdId), eq(s.batches.productId, p.id), gt(s.batches.quantity, 0), eq(s.batches.deleted, false)));
      if (n > 0) throw new AppError('not_empty', 'This product is still in stock. Remove the stock first.', 409);
    }
    if (p.entity === 'lists' && existing.isMain) throw badRequest('The main list cannot be deleted');
    await updateRow(ctx, p.entity, p.id, { deleted: true });
    await audit(ctx, 'delete', p.entity, p.id, `Deleted ${labelOf(p.entity, existing)}`, { row: existing });
    afterWrite(ctx, p.entity, existing);
    return { deleted: true };
  },
};

function labelOf(entity: string, row: Record<string, unknown>): string {
  return String(row.name ?? row.title ?? row.text ?? row.term ?? entity);
}

async function beforeWrite(ctx: WriteContext, entity: EditableEntity, row: Record<string, unknown>, existing: Record<string, unknown> | null) {
  if (entity === 'absences' && String(row.endDate) < String(row.startDate)) throw badRequest('The return date is before the departure date');
  if (entity === 'lists' && row.isMain && !existing?.isMain) {
    // Only one main list.
    const others = await ctx.tx
      .select({ id: s.lists.id })
      .from(s.lists)
      .where(and(eq(s.lists.householdId, ctx.householdId), eq(s.lists.isMain, true), ne(s.lists.id, String(row.id))));
    for (const o of others) await updateRow(ctx, 'lists', o.id, { isMain: false });
  }
  if (entity === 'listItems' && existing?.state === 'purchased') throw badRequest('This item was already bought on a completed trip');
  if (entity === 'meals' && existing && ['made', 'made_other'].includes(String(existing.confirmation)) && row.date !== existing.date) {
    throw badRequest('A meal that was already cooked cannot be moved');
  }
}

function afterWrite(ctx: WriteContext, entity: EditableEntity, row: Record<string, unknown>) {
  if (entity === 'listItems' || entity === 'lists') ctx.haEvents.push({ type: 'shopping_list_changed', data: { item: row.text ?? row.name } });
  if (entity === 'meals' || entity === 'routines') ctx.haEvents.push({ type: 'meal_plan_changed', data: { date: row.date, title: row.title } });
  if (entity === 'products' || entity === 'locations') ctx.haEvents.push({ type: 'inventory_changed', data: { entity } });
}
