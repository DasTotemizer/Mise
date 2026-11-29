import type { CommandType, CommandPayload, EntityMap, EntityName, SyncedRow } from '@mise/shared';
import { ENTITY_NAMES } from '@mise/shared';

export type Tables = { [K in EntityName]: Map<string, EntityMap[K]> };

export interface PendingCommand {
  id: string;
  seq: number;
  type: CommandType;
  payload: unknown;
  createdAt: string;
  /** The server has applied it; kept until the next pull lands. */
  acked?: boolean;
}

export function emptyTables(): Tables {
  const t = {} as Record<EntityName, Map<string, SyncedRow>>;
  for (const e of ENTITY_NAMES) t[e] = new Map();
  return t as unknown as Tables;
}

const DEFAULTS: Partial<Record<EntityName, Record<string, unknown>>> = {
  locations: { kind: 'other', photoFileId: null, sortOrder: 99 },
  foods: { category: null, isStaple: false },
  products: {
    brand: null, foodId: null, category: null, isFood: true, packSize: null, packUnit: null, unit: 'item', imageFileId: null, imageUrl: null,
    defaultLocationId: null, preferredRetailerId: null, aisle: null, shelfLifeDays: null, minStock: null, favourite: false, barcodes: [], source: 'manual', notes: null,
  },
  retailers: { sortOrder: 99, isCustom: true, travelCost: null },
  lists: { isMain: false, archived: false },
  listItems: { productId: null, quantity: 1, unit: null, retailerId: null, aisle: null, state: 'needed', estimatedPrice: null, sourceRecipeId: null, tripId: null, notes: null },
  recipes: {
    description: null, ingredients: [], steps: [], prepMinutes: null, cookMinutes: null, servings: null, cuisine: null, categories: [], sourceUrl: null, sourceName: null,
    imageUrl: null, imageFileId: null, aiGenerated: false, adaptedFromId: null, adaptationNote: null, favourite: false, batchFriendly: false, lastCookedAt: null,
  },
  notes: { shared: false },
  meals: { recipeId: null, forUserId: null, servings: null, confirmation: 'pending', confirmationNote: null, routineId: null, cookedBatchId: null, reminderSentAt: null },
  routines: { recipeId: null, forUserId: null, active: true },
  absences: { userId: null, note: null, preHolidayReviewedAt: null, postHolidayCheckDoneAt: null },
  exclusions: { userId: null, note: null },
};

/** Copy-on-write helper: clones a table the first time it is touched in one replay. */
class Draft {
  private touched = new Set<EntityName>();
  constructor(public t: Tables, private userId: string | null, private householdId: string) {}
  table<K extends EntityName>(e: K): Map<string, EntityMap[K]> {
    if (!this.touched.has(e)) {
      (this.t as Record<string, unknown>)[e] = new Map(this.t[e]);
      this.touched.add(e);
    }
    return this.t[e];
  }
  get<K extends EntityName>(e: K, id: string): EntityMap[K] | undefined {
    return this.t[e].get(id);
  }
  patch<K extends EntityName>(e: K, id: string, fields: Partial<EntityMap[K]>) {
    const cur = this.get(e, id);
    if (!cur) return;
    this.table(e).set(id, { ...cur, ...fields, updatedAt: new Date().toISOString() });
  }
  create<K extends EntityName>(e: K, id: string, fields: Record<string, unknown>) {
    const now = new Date().toISOString();
    const row = { ...(DEFAULTS[e] ?? {}), ...fields, id, householdId: this.householdId, version: 0, createdAt: now, updatedAt: now, deleted: false } as unknown as EntityMap[K];
    if (e === 'ratings' || e === 'notes') (row as unknown as { userId: string | null }).userId = this.userId;
    if (e === 'listItems') (row as unknown as { addedById: string | null }).addedById = this.userId;
    this.table(e).set(id, row);
  }
  movement(batchId: string, delta: number, reason: string, cmdId: string, i = 0) {
    const b = this.get('batches', batchId);
    if (!b) return;
    this.create('movements', `${cmdId.slice(0, 33)}${String(i).padStart(3, '0')}`, {
      batchId, productId: b.productId, delta, reason, source: 'app', commandId: cmdId, userId: this.userId, undoneById: null, note: null, pending: true,
    });
  }
}

/**
 * Applies one queued command to the local view, so the screen reflects it at
 * once, even offline. The server is still the authority: when its result
 * arrives through sync, the server's rows replace these.
 */
function apply(d: Draft, cmd: PendingCommand) {
  const now = new Date().toISOString();
  switch (cmd.type) {
    case 'entity.upsert': {
      const p = cmd.payload as CommandPayload<'entity.upsert'>;
      if (d.get(p.entity, p.id)) d.patch(p.entity, p.id, p.fields as never);
      else d.create(p.entity, p.id, p.fields);
      return;
    }
    case 'entity.delete': {
      const p = cmd.payload as CommandPayload<'entity.delete'>;
      d.patch(p.entity, p.id, { deleted: true } as never);
      return;
    }
    case 'stock.add': {
      const p = cmd.payload as CommandPayload<'stock.add'>;
      d.create('batches', p.batchId, {
        productId: p.productId, locationId: p.locationId, quantity: p.quantity, purchasedAt: p.purchasedAt ?? now.slice(0, 10), purchasePrice: p.purchasePrice ?? null,
        printedExpiry: p.printedExpiry ?? null, expiryKind: p.expiryKind ?? null, estimatedExpiry: null, estimateBasis: null,
        expiryConfidence: p.printedExpiry ? 'confirmed' : 'unknown', openedAt: p.opened ? now : null, frozenAt: p.frozen ? now : null, defrostedAt: null,
        remainingPercent: null, parentBatchId: null, notes: p.notes ?? null,
      });
      d.movement(p.batchId, p.quantity, p.reason ?? 'added', cmd.id);
      return;
    }
    case 'stock.adjust': {
      const p = cmd.payload as CommandPayload<'stock.adjust'>;
      const b = d.get('batches', p.batchId);
      if (!b) return;
      d.patch('batches', p.batchId, { quantity: Math.max(0, round(b.quantity + p.delta)) });
      d.movement(p.batchId, p.delta, p.reason, cmd.id);
      return;
    }
    case 'stock.count': {
      const p = cmd.payload as CommandPayload<'stock.count'>;
      const b = d.get('batches', p.batchId);
      if (!b) return;
      d.patch('batches', p.batchId, { quantity: p.quantity });
      d.movement(p.batchId, round(p.quantity - b.quantity), 'count_correction', cmd.id);
      return;
    }
    case 'stock.setRemaining': {
      const p = cmd.payload as CommandPayload<'stock.setRemaining'>;
      const b = d.get('batches', p.batchId);
      if (!b) return;
      d.patch('batches', p.batchId, { remainingPercent: p.remainingPercent, openedAt: b.openedAt ?? now, ...(p.remainingPercent === 0 ? { quantity: 0 } : {}) });
      return;
    }
    case 'stock.move': {
      const p = cmd.payload as CommandPayload<'stock.move'>;
      const b = d.get('batches', p.batchId);
      const to = d.get('locations', p.toLocationId);
      const from = b && d.get('locations', b.locationId);
      if (!b || !to) return;
      const freezing = to.kind === 'freezer' && from?.kind !== 'freezer';
      const defrosting = from?.kind === 'freezer' && to.kind !== 'freezer';
      d.patch('batches', b.id, { quantity: Math.max(0, round(b.quantity - p.quantity)) });
      d.create('batches', p.newBatchId, {
        ...b, quantity: p.quantity, locationId: to.id, parentBatchId: b.id,
        frozenAt: freezing ? now : b.frozenAt, defrostedAt: defrosting ? now : freezing ? null : b.defrostedAt,
      });
      d.movement(b.id, -p.quantity, 'moved_out', cmd.id, 0);
      d.movement(p.newBatchId, p.quantity, 'moved_in', cmd.id, 1);
      return;
    }
    case 'stock.open': {
      const p = cmd.payload as CommandPayload<'stock.open'>;
      const b = d.get('batches', p.batchId);
      if (!b) return;
      const product = d.get('products', b.productId);
      const staple = !!(product?.foodId && d.get('foods', product.foodId)?.isStaple);
      if (b.quantity <= 1) {
        d.patch('batches', b.id, { openedAt: now, remainingPercent: staple ? 100 : b.remainingPercent });
        return;
      }
      d.patch('batches', b.id, { quantity: round(b.quantity - 1) });
      d.create('batches', p.newBatchId, { ...b, quantity: 1, openedAt: now, remainingPercent: staple ? 100 : null, parentBatchId: b.id });
      return;
    }
    case 'stock.editBatch': {
      const { batchId, ...rest } = cmd.payload as CommandPayload<'stock.editBatch'>;
      d.patch('batches', batchId, rest as never);
      return;
    }
    case 'trip.start': {
      const p = cmd.payload as CommandPayload<'trip.start'>;
      d.create('trips', p.tripId, { retailerId: p.retailerId, listId: p.listId, state: 'open', startedAt: now, completedAt: null, receiptId: null, totalPaid: null, lines: [] });
      return;
    }
    case 'trip.cancel': {
      const p = cmd.payload as CommandPayload<'trip.cancel'>;
      d.patch('trips', p.tripId, { state: 'cancelled' });
      return;
    }
    case 'trip.complete': {
      const p = cmd.payload as CommandPayload<'trip.complete'>;
      d.patch('trips', p.tripId, { state: 'completed', completedAt: now, lines: p.lines, totalPaid: p.totalPaid ?? null });
      for (const l of p.lines) {
        if (!l.listItemId) continue;
        if (l.outcome === 'purchased') d.patch('listItems', l.listItemId, { state: 'purchased', tripId: p.tripId });
        else d.patch('listItems', l.listItemId, { state: 'needed' });
      }
      return;
    }
    case 'meal.confirm': {
      const p = cmd.payload as CommandPayload<'meal.confirm'>;
      d.patch('meals', p.mealId, { confirmation: p.outcome, confirmationNote: p.note ?? null, ...(p.outcome === 'postponed' && p.rescheduleTo ? { date: p.rescheduleTo, confirmation: 'pending' } : {}) } as never);
      for (const x of p.deductions ?? []) {
        const b = d.get('batches', x.batchId);
        if (b) d.patch('batches', x.batchId, { quantity: Math.max(0, round(b.quantity + x.delta)) });
      }
      for (const r of p.remaining ?? []) d.patch('batches', r.batchId, { remainingPercent: r.remainingPercent });
      return;
    }
    case 'cook.batch': {
      const p = cmd.payload as CommandPayload<'cook.batch'>;
      d.create('cookedBatches', p.cookedBatchId, { recipeId: p.recipeId, title: p.title, cookedOn: p.cookedOn, totalPortions: p.portions.length, reheatInstructions: p.reheatInstructions ?? null, notes: p.notes ?? null });
      for (const x of p.portions) {
        d.create('portions', x.id, { batchId: p.cookedBatchId, forUserId: x.forUserId, locationId: x.locationId, state: x.state, frozenAt: x.state === 'frozen' ? now : null, defrostedAt: null, eatenAt: null });
      }
      for (const x of p.deductions ?? []) {
        const b = d.get('batches', x.batchId);
        if (b) d.patch('batches', x.batchId, { quantity: Math.max(0, round(b.quantity + x.delta)) });
      }
      return;
    }
    case 'portion.setState': {
      const p = cmd.payload as CommandPayload<'portion.setState'>;
      const cur = d.get('portions', p.portionId);
      if (!cur) return;
      d.patch('portions', p.portionId, {
        state: p.state,
        ...(p.locationId !== undefined ? { locationId: p.locationId } : {}),
        ...(p.state === 'frozen' ? { frozenAt: now } : {}),
        ...(p.state === 'defrosting' ? { defrostedAt: now } : {}),
        ...(p.state === 'eaten' ? { eatenAt: now } : {}),
      });
      return;
    }
    case 'receipt.update': {
      const { receiptId, ...rest } = cmd.payload as CommandPayload<'receipt.update'>;
      d.patch('receipts', receiptId, rest as never);
      return;
    }
    case 'receipt.confirm': {
      const p = cmd.payload as CommandPayload<'receipt.confirm'>;
      d.patch('receipts', p.receiptId, { status: 'confirmed', lines: p.lines, retailerId: p.retailerId, purchasedOn: p.purchasedOn });
      return;
    }
    case 'receipt.discard': {
      const p = cmd.payload as CommandPayload<'receipt.discard'>;
      d.patch('receipts', p.receiptId, { status: 'discarded' });
      return;
    }
    default:
      return;
  }
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export function replay(server: Tables, outbox: PendingCommand[], userId: string | null, householdId: string): Tables {
  const view = { ...server } as Tables;
  const d = new Draft(view, userId, householdId);
  for (const c of outbox) {
    try {
      apply(d, c);
    } catch {
      /* a bad local preview must never break the app; the server decides */
    }
  }
  return d.t;
}
