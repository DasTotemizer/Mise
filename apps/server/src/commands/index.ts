import { and, eq, sql } from 'drizzle-orm';
import { commandSchemas, type CommandEnvelope, type CommandResult, type CommandType, type EntityName } from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { AppError } from '../lib/errors.js';
import type { WriteContext } from '../lib/sync.js';
import { entityHandlers } from './entity.js';
import { stockHandlers } from './stock.js';
import { shoppingHandlers } from './shopping.js';
import { mealHandlers } from './meals.js';

type Handler = (ctx: WriteContext, payload: never) => Promise<unknown>;

const handlers: Record<CommandType, Handler> = {
  ...entityHandlers,
  ...stockHandlers,
  ...shoppingHandlers,
  ...mealHandlers,
} as unknown as Record<CommandType, Handler>;

export interface Actor {
  householdId: string;
  userId: string | null;
  /** "app" for people, "ha" for Home Assistant, "ai" never writes. */
  via: 'app' | 'ha' | 'system';
}

export const CHANGES_CHANNEL = 'mise_changes';

/**
 * Runs one command exactly once. The command ID is the idempotency key: a
 * retry of the same ID returns the first result without applying it again.
 */
export async function runCommand(db: DB, actor: Actor, cmd: CommandEnvelope): Promise<CommandResult> {
  const prior = await db.select().from(s.commandLog).where(eq(s.commandLog.id, cmd.id)).limit(1);
  if (prior[0]) {
    if (prior[0].householdId !== actor.householdId) return { id: cmd.id, ok: false, code: 'conflict', error: 'Command ID already used' };
    const r = prior[0].result as CommandResult | null;
    return { ...(r ?? { id: cmd.id, ok: prior[0].ok }), duplicate: true };
  }

  const schema = commandSchemas[cmd.type as CommandType];
  if (!schema) return record(db, actor, cmd, { id: cmd.id, ok: false, code: 'unknown_command', error: `Unknown command ${cmd.type}` });
  const parsed = schema.safeParse(cmd.payload);
  if (!parsed.success) {
    return record(db, actor, cmd, { id: cmd.id, ok: false, code: 'invalid', error: summariseZod(parsed.error.issues) });
  }

  try {
    return await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(s.commandLog)
        .values({ id: cmd.id, householdId: actor.householdId, userId: actor.userId, type: cmd.type, payload: cmd.payload as object, ok: true })
        .onConflictDoNothing()
        .returning({ id: s.commandLog.id });
      if (!inserted.length) {
        // A concurrent request with the same ID won the race.
        throw new DuplicateRace();
      }
      const ctx: WriteContext = { tx, householdId: actor.householdId, userId: actor.userId, commandId: cmd.id, haEvents: [], touched: new Set<EntityName>() };
      const result = await handlers[cmd.type as CommandType](ctx, parsed.data as never);
      const out: CommandResult = { id: cmd.id, ok: true, result };
      await tx.update(s.commandLog).set({ result: out }).where(eq(s.commandLog.id, cmd.id));
      for (const e of dedupeEvents(ctx.haEvents)) {
        await tx.insert(s.haEvents).values({ householdId: actor.householdId, type: e.type, data: { ...e.data, via: actor.via } });
      }
      await tx.execute(sql`select pg_notify(${CHANGES_CHANNEL}, ${actor.householdId})`);
      return out;
    });
  } catch (e) {
    if (e instanceof DuplicateRace) {
      const again = await db.select().from(s.commandLog).where(and(eq(s.commandLog.id, cmd.id))).limit(1);
      return { ...((again[0]?.result as CommandResult) ?? { id: cmd.id, ok: true }), duplicate: true };
    }
    if (e instanceof AppError) {
      return record(db, actor, cmd, { id: cmd.id, ok: false, code: e.code, error: e.message, result: e.details });
    }
    throw e;
  }
}

class DuplicateRace extends Error {}

function dedupeEvents(events: { type: string; data: Record<string, unknown> }[]) {
  // Many stock changes in one command become one event per type, with details.
  const byType = new Map<string, Record<string, unknown>[]>();
  for (const e of events) byType.set(e.type, [...(byType.get(e.type) ?? []), e.data]);
  return [...byType.entries()].map(([type, data]) => ({ type, data: data.length === 1 ? data[0] : { changes: data.slice(0, 20), count: data.length } }));
}

async function record(db: DB, actor: Actor, cmd: CommandEnvelope, res: CommandResult): Promise<CommandResult> {
  // Failures that cannot succeed on retry (validation, business rules) are recorded so a retry
  // returns the same answer. "needs_confirmation" is not recorded: the user may confirm with a new ID.
  if (res.code !== 'needs_confirmation') {
    await db
      .insert(s.commandLog)
      .values({ id: cmd.id, householdId: actor.householdId, userId: actor.userId, type: cmd.type, payload: (cmd.payload ?? {}) as object, ok: false, result: res })
      .onConflictDoNothing();
  }
  return res;
}

function summariseZod(issues: { path: (string | number)[]; message: string }[]): string {
  return issues
    .slice(0, 3)
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ');
}

/** Writes made by the server itself (jobs, setup), with the same change-feed and notify path. */
export async function systemWrite<T>(db: DB, householdId: string, userId: string | null, fn: (ctx: WriteContext) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    const ctx: WriteContext = { tx, householdId, userId, commandId: crypto.randomUUID(), haEvents: [], touched: new Set<EntityName>() };
    const out = await fn(ctx);
    for (const e of dedupeEvents(ctx.haEvents)) await tx.insert(s.haEvents).values({ householdId, type: e.type, data: { ...e.data, via: 'system' } });
    await tx.execute(sql`select pg_notify(${CHANGES_CHANNEL}, ${householdId})`);
    return out;
  });
}
