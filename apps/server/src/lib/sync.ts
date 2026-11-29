import { and, eq, gt, sql, asc } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { EntityName, ChangeRecord } from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB, Tx } from '../db/index.js';
import { notFound } from './errors.js';

/** Maps synced entity names to tables. "members" is a sanitised view of users. */
export const ENTITY_TABLES = {
  locations: s.locations,
  foods: s.foods,
  products: s.products,
  batches: s.batches,
  movements: s.movements,
  retailers: s.retailers,
  lists: s.lists,
  listItems: s.listItems,
  trips: s.trips,
  prices: s.prices,
  budgets: s.budgets,
  recipes: s.recipes,
  ratings: s.ratings,
  notes: s.notes,
  meals: s.meals,
  routines: s.routines,
  absences: s.absences,
  cookedBatches: s.cookedBatches,
  portions: s.portions,
  exclusions: s.exclusions,
  receipts: s.receipts,
  audit: s.auditEvents,
  members: s.users,
} as const satisfies Record<EntityName, PgTable>;

type AnyTable = (typeof ENTITY_TABLES)[EntityName];

export interface WriteContext {
  tx: Tx;
  householdId: string;
  userId: string | null;
  commandId: string;
  /** Collected HA events, written to the outbox in the same transaction. */
  haEvents: { type: string; data: Record<string, unknown> }[];
  touched: Set<EntityName>;
}

/** Shape a row for the client. Users become members without secrets. */
export function publicRow(entity: EntityName, row: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!row) return null;
  if (entity === 'members') {
    return {
      id: row.id,
      householdId: row.householdId,
      version: row.version,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      deleted: row.deleted,
      displayName: row.displayName,
      role: row.role,
    };
  }
  if (entity === 'receipts') {
    const { externalId: _e, ...rest } = row;
    return rest;
  }
  return row;
}

export async function appendChange(tx: Tx, householdId: string, entity: EntityName, id: string, row: Record<string, unknown> | null) {
  await tx.insert(s.changeFeed).values({ householdId, entity, entityId: id, row: publicRow(entity, row) });
}

export async function getRow<T = Record<string, unknown>>(ctx: Pick<WriteContext, 'tx' | 'householdId'>, entity: EntityName, id: string): Promise<T | null> {
  const t = ENTITY_TABLES[entity] as AnyTable;
  const rows = await ctx.tx
    .select()
    .from(t as typeof s.locations)
    .where(and(eq((t as typeof s.locations).id, id), eq((t as typeof s.locations).householdId, ctx.householdId)))
    .limit(1);
  return (rows[0] as T) ?? null;
}

export async function mustGetRow<T = Record<string, unknown>>(ctx: Pick<WriteContext, 'tx' | 'householdId'>, entity: EntityName, id: string, label: string = entity): Promise<T> {
  const r = await getRow<T>(ctx, entity, id);
  if (!r || (r as { deleted?: boolean }).deleted) throw notFound(label);
  return r;
}

/** Locks a row for update within the transaction. */
export async function lockRow<T = Record<string, unknown>>(ctx: Pick<WriteContext, 'tx' | 'householdId'>, entity: EntityName, id: string, label: string = entity): Promise<T> {
  const t = ENTITY_TABLES[entity] as typeof s.locations;
  const rows = await ctx.tx.select().from(t).where(and(eq(t.id, id), eq(t.householdId, ctx.householdId))).for('update').limit(1);
  const r = rows[0] as T | undefined;
  if (!r || (r as { deleted?: boolean }).deleted) throw notFound(label);
  return r;
}

export async function insertRow<T = Record<string, unknown>>(ctx: WriteContext, entity: EntityName, values: Record<string, unknown>): Promise<T> {
  const t = ENTITY_TABLES[entity] as typeof s.locations;
  const now = new Date();
  const [row] = await ctx.tx
    .insert(t)
    .values({ ...values, householdId: ctx.householdId, version: 1, createdAt: now, updatedAt: now, deleted: false } as typeof s.locations.$inferInsert)
    .returning();
  await appendChange(ctx.tx, ctx.householdId, entity, row.id, row as Record<string, unknown>);
  ctx.touched.add(entity);
  return row as T;
}

export async function updateRow<T = Record<string, unknown>>(ctx: WriteContext, entity: EntityName, id: string, patch: Record<string, unknown>): Promise<T> {
  const t = ENTITY_TABLES[entity] as typeof s.locations;
  const [row] = await ctx.tx
    .update(t)
    .set({ ...patch, version: sql`${t.version} + 1`, updatedAt: new Date() } as never)
    .where(and(eq(t.id, id), eq(t.householdId, ctx.householdId)))
    .returning();
  if (!row) throw notFound(entity);
  await appendChange(ctx.tx, ctx.householdId, entity, row.id, row as Record<string, unknown>);
  ctx.touched.add(entity);
  return row as T;
}

export async function softDelete(ctx: WriteContext, entity: EntityName, id: string): Promise<void> {
  await updateRow(ctx, entity, id, { deleted: true });
}

export async function audit(
  ctx: WriteContext,
  kind: string,
  entity: string,
  entityId: string,
  summary: string,
  data: Record<string, unknown> | null = null,
) {
  await insertRow(ctx, 'audit', { id: crypto.randomUUID(), userId: ctx.userId, kind, entity, entityId, summary, data });
}

export async function readChanges(db: DB, householdId: string, since: number, limit = 1000): Promise<{ changes: ChangeRecord[]; more: boolean; cursor: number }> {
  const rows = await db
    .select()
    .from(s.changeFeed)
    .where(and(eq(s.changeFeed.householdId, householdId), gt(s.changeFeed.seq, since)))
    .orderBy(asc(s.changeFeed.seq))
    .limit(limit + 1);
  const more = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    changes: page.map((r) => ({ seq: r.seq, entity: r.entity as EntityName, id: r.entityId, row: r.row as ChangeRecord['row'] })),
    more,
    cursor: page.length ? page[page.length - 1].seq : since,
  };
}

/** Full snapshot for a fresh client: latest state of every live row. */
export async function snapshot(db: DB, householdId: string): Promise<{ changes: ChangeRecord[]; cursor: number }> {
  const [{ max }] = await db
    .select({ max: sql<number>`coalesce(max(${s.changeFeed.seq}), 0)::bigint` })
    .from(s.changeFeed)
    .where(eq(s.changeFeed.householdId, householdId));
  const changes: ChangeRecord[] = [];
  for (const [entity, table] of Object.entries(ENTITY_TABLES) as [EntityName, typeof s.locations][]) {
    if (entity === 'audit') {
      // Only the last 30 days of audit history are sent to devices.
      const since = new Date(Date.now() - 30 * 86400000);
      const rows = await db
        .select()
        .from(s.auditEvents)
        .where(and(eq(s.auditEvents.householdId, householdId), gt(s.auditEvents.createdAt, since)));
      for (const r of rows) changes.push({ seq: 0, entity, id: r.id, row: publicRow(entity, r as unknown as Record<string, unknown>) as ChangeRecord['row'] });
      continue;
    }
    const rows = await db.select().from(table).where(and(eq(table.householdId, householdId), eq(table.deleted, false)));
    for (const r of rows) changes.push({ seq: 0, entity, id: r.id, row: publicRow(entity, r as unknown as Record<string, unknown>) as ChangeRecord['row'] });
  }
  return { changes, cursor: Number(max) };
}
