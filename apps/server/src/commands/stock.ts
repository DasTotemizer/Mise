import { and, eq } from 'drizzle-orm';
import { addDays, notesForMove, todayISO, type CommandPayload, type StockBatch, type Product, type StorageLocation, type Food } from '@mise/shared';
import * as s from '../db/schema.js';
import { AppError, badRequest } from '../lib/errors.js';
import { audit, getRow, insertRow, lockRow, mustGetRow, updateRow, type WriteContext } from '../lib/sync.js';

type Batch = StockBatch & { openedAt: Date | string | null; frozenAt: Date | string | null; defrostedAt: Date | string | null };

const round = (n: number) => Math.round(n * 1000) / 1000;

async function movement(ctx: WriteContext, batch: Pick<Batch, 'id' | 'productId'>, delta: number, reason: string, note: string | null = null) {
  return insertRow(ctx, 'movements', {
    id: crypto.randomUUID(),
    batchId: batch.id,
    productId: batch.productId,
    delta,
    reason,
    source: 'app',
    commandId: ctx.commandId,
    userId: ctx.userId ?? '00000000-0000-0000-0000-000000000000',
    note,
  });
}

export interface AddStockArgs {
  batchId: string;
  productId: string;
  locationId: string;
  quantity: number;
  purchasedAt?: string | null;
  purchasePrice?: number | null;
  printedExpiry?: string | null;
  expiryKind?: 'use_by' | 'best_before' | null;
  expiryConfidence?: 'confirmed' | 'estimated' | 'unknown';
  opened?: boolean;
  frozen?: boolean;
  notes?: string | null;
  reason?: 'added' | 'purchased';
}

/** Creates a batch and its first movement. Used by manual adds, trips and receipts. */
export async function addStock(ctx: WriteContext, a: AddStockArgs): Promise<Batch> {
  const product = await mustGetRow<Product>(ctx, 'products', a.productId, 'Product');
  const location = await mustGetRow<StorageLocation>(ctx, 'locations', a.locationId, 'Storage location');
  const purchasedAt = a.purchasedAt ?? todayISO();

  let estimatedExpiry: string | null = null;
  let estimateBasis: string | null = null;
  let confidence = a.expiryConfidence ?? (a.printedExpiry ? 'confirmed' : 'unknown');
  if (!a.printedExpiry && product.shelfLifeDays && location.kind !== 'freezer') {
    // Only estimate from a shelf life a person entered for this product.
    estimatedExpiry = addDays(purchasedAt, product.shelfLifeDays);
    estimateBasis = `Typical shelf life you set: ${product.shelfLifeDays} days from purchase`;
    confidence = 'estimated';
  }
  if (a.printedExpiry && confidence === 'unknown') confidence = 'confirmed';

  const food = product.foodId ? await getRow<Food>(ctx, 'foods', product.foodId) : null;
  const now = new Date();
  const batch = await insertRow<Batch>(ctx, 'batches', {
    id: a.batchId,
    productId: a.productId,
    locationId: a.locationId,
    quantity: a.quantity,
    purchasedAt,
    purchasePrice: a.purchasePrice ?? null,
    printedExpiry: a.printedExpiry ?? null,
    expiryKind: a.expiryKind ?? (a.printedExpiry ? 'use_by' : null),
    estimatedExpiry,
    estimateBasis,
    expiryConfidence: confidence,
    openedAt: a.opened ? now : null,
    frozenAt: a.frozen || location.kind === 'freezer' ? now : null,
    remainingPercent: a.opened && food?.isStaple ? 100 : null,
    notes: a.notes ?? null,
  });
  await movement(ctx, batch, a.quantity, a.reason ?? 'added');

  // Remember the location choice as a suggestion for next time.
  if (!product.defaultLocationId) await updateRow(ctx, 'products', product.id, { defaultLocationId: a.locationId });
  ctx.haEvents.push({ type: 'inventory_changed', data: { product_id: product.id, product: product.name, change: a.quantity, location: location.name } });
  return batch;
}

async function setQuantity(ctx: WriteContext, batch: Batch, newQty: number) {
  if (newQty < -1e-9) throw new AppError('insufficient_stock', `Only ${batch.quantity} left in this batch`, 409);
  return updateRow<Batch>(ctx, 'batches', batch.id, { quantity: round(Math.max(0, newQty)) });
}

export async function adjustStock(ctx: WriteContext, batchId: string, delta: number, reason: string, note: string | null = null) {
  const batch = await lockRow<Batch>(ctx, 'batches', batchId, 'Stock batch');
  const updated = await setQuantity(ctx, batch, batch.quantity + delta);
  await movement(ctx, batch, delta, reason, note);
  const product = await getRow<Product>(ctx, 'products', batch.productId);
  ctx.haEvents.push({ type: 'inventory_changed', data: { product_id: batch.productId, product: product?.name, change: delta, reason } });
  return updated;
}

export const stockHandlers = {
  async 'stock.add'(ctx: WriteContext, p: CommandPayload<'stock.add'>) {
    const b = await addStock(ctx, p);
    return { batchId: b.id };
  },

  async 'stock.adjust'(ctx: WriteContext, p: CommandPayload<'stock.adjust'>) {
    const b = await adjustStock(ctx, p.batchId, p.delta, p.reason, p.note ?? null);
    return { quantity: b.quantity };
  },

  async 'stock.count'(ctx: WriteContext, p: CommandPayload<'stock.count'>) {
    const batch = await lockRow<Batch>(ctx, 'batches', p.batchId, 'Stock batch');
    const delta = round(p.quantity - batch.quantity);
    if (p.seenQuantity !== undefined && p.seenQuantity !== batch.quantity) {
      await audit(ctx, 'conflict', 'batches', batch.id, `Count set to ${p.quantity}, but the quantity had changed from ${p.seenQuantity} to ${batch.quantity} since you looked`, {
        seen: p.seenQuantity,
        actual: batch.quantity,
        counted: p.quantity,
      });
    }
    if (delta === 0) return { quantity: batch.quantity };
    await setQuantity(ctx, batch, p.quantity);
    await movement(ctx, batch, delta, 'count_correction');
    return { quantity: p.quantity };
  },

  async 'stock.move'(ctx: WriteContext, p: CommandPayload<'stock.move'>) {
    const batch = await lockRow<Batch>(ctx, 'batches', p.batchId, 'Stock batch');
    if (p.quantity > batch.quantity + 1e-9) throw badRequest(`Only ${batch.quantity} available to move`);
    if (batch.locationId === p.toLocationId) throw badRequest('Already in that location');
    const from = await mustGetRow<StorageLocation>(ctx, 'locations', batch.locationId);
    const to = await mustGetRow<StorageLocation>(ctx, 'locations', p.toLocationId, 'Storage location');
    const today = todayISO();
    const notes = notesForMove({
      fromKind: from.kind,
      toKind: to.kind,
      frozenAt: batch.frozenAt ? String(batch.frozenAt) : null,
      defrostedAt: batch.defrostedAt ? String(batch.defrostedAt) : null,
      printedExpiry: batch.printedExpiry,
      expiryKind: batch.expiryKind,
      today,
    });
    const blocking = notes.filter((n) => n.requiresConfirmation);
    if (blocking.length && !p.acknowledgedWarning) {
      throw new AppError('needs_confirmation', blocking.map((n) => n.text).join(' '), 409, { notes: blocking });
    }
    const now = new Date();
    const freezing = to.kind === 'freezer' && from.kind !== 'freezer';
    const defrosting = from.kind === 'freezer' && to.kind !== 'freezer';

    // Moving always creates a child batch, so the original batch keeps its history.
    const child = await insertRow<Batch>(ctx, 'batches', {
      id: p.newBatchId,
      productId: batch.productId,
      locationId: to.id,
      quantity: p.quantity,
      purchasedAt: batch.purchasedAt,
      purchasePrice: batch.purchasePrice,
      printedExpiry: batch.printedExpiry,
      expiryKind: batch.expiryKind,
      estimatedExpiry: freezing ? null : batch.estimatedExpiry,
      estimateBasis: freezing ? null : batch.estimateBasis,
      expiryConfidence: batch.expiryConfidence,
      openedAt: batch.openedAt,
      frozenAt: freezing ? now : batch.frozenAt,
      defrostedAt: defrosting ? now : freezing ? null : batch.defrostedAt,
      remainingPercent: batch.remainingPercent,
      parentBatchId: batch.id,
      notes: batch.notes,
    });
    await setQuantity(ctx, batch, batch.quantity - p.quantity);
    await movement(ctx, batch, -p.quantity, 'moved_out', `to ${to.name}`);
    await movement(ctx, child, p.quantity, 'moved_in', `from ${from.name}`);
    if (blocking.length) {
      await audit(ctx, 'safety_override', 'batches', child.id, `Moved to ${to.name} after a food-safety warning`, { notes: blocking.map((n) => n.id) });
    }
    ctx.haEvents.push({ type: 'inventory_changed', data: { product_id: batch.productId, moved_to: to.name, change: 0 } });
    return { batchId: child.id, notes };
  },

  async 'stock.open'(ctx: WriteContext, p: CommandPayload<'stock.open'>) {
    const batch = await lockRow<Batch>(ctx, 'batches', p.batchId, 'Stock batch');
    if (batch.openedAt) throw badRequest('Already open');
    if (batch.quantity <= 0) throw badRequest('Nothing left in this batch');
    const product = await mustGetRow<Product>(ctx, 'products', batch.productId);
    const food = product.foodId ? await getRow<Food>(ctx, 'foods', product.foodId) : null;
    const now = new Date();
    if (batch.quantity <= 1) {
      await updateRow(ctx, 'batches', batch.id, { openedAt: now, remainingPercent: food?.isStaple ? 100 : batch.remainingPercent });
      return { batchId: batch.id };
    }
    // Three jars become two unopened and one opened.
    const opened = await insertRow<Batch>(ctx, 'batches', {
      id: p.newBatchId,
      productId: batch.productId,
      locationId: batch.locationId,
      quantity: 1,
      purchasedAt: batch.purchasedAt,
      purchasePrice: batch.purchasePrice,
      printedExpiry: batch.printedExpiry,
      expiryKind: batch.expiryKind,
      estimatedExpiry: batch.estimatedExpiry,
      estimateBasis: batch.estimateBasis,
      expiryConfidence: batch.expiryConfidence,
      openedAt: now,
      frozenAt: batch.frozenAt,
      defrostedAt: batch.defrostedAt,
      remainingPercent: food?.isStaple ? 100 : null,
      parentBatchId: batch.id,
      notes: batch.notes,
    });
    await setQuantity(ctx, batch, batch.quantity - 1);
    await movement(ctx, batch, -1, 'opened_split');
    await movement(ctx, opened, 1, 'opened_split');
    return { batchId: opened.id };
  },

  async 'stock.setRemaining'(ctx: WriteContext, p: CommandPayload<'stock.setRemaining'>) {
    const batch = await lockRow<Batch>(ctx, 'batches', p.batchId, 'Stock batch');
    if (p.remainingPercent === 0) {
      await updateRow(ctx, 'batches', batch.id, { remainingPercent: 0 });
      if (batch.quantity > 0) await adjustStock(ctx, batch.id, -batch.quantity, 'used', 'Finished');
      return { finished: true };
    }
    await updateRow(ctx, 'batches', batch.id, { remainingPercent: p.remainingPercent, openedAt: batch.openedAt ?? new Date() });
    await audit(ctx, 'remaining', 'batches', batch.id, `Set what's left to ${p.remainingPercent}%`, { remainingPercent: p.remainingPercent, previous: batch.remainingPercent });
    return { finished: false };
  },

  async 'stock.editBatch'(ctx: WriteContext, p: CommandPayload<'stock.editBatch'>) {
    const batch = await lockRow<Batch>(ctx, 'batches', p.batchId, 'Stock batch');
    const { batchId: _b, openedAt, ...rest } = p;
    const patch: Record<string, unknown> = { ...rest };
    if (openedAt !== undefined) patch.openedAt = openedAt ? new Date(openedAt) : null;
    if (p.printedExpiry && !p.expiryConfidence) patch.expiryConfidence = 'confirmed';
    if (p.printedExpiry === null && p.estimatedExpiry === undefined && !batch.estimatedExpiry) patch.expiryConfidence = 'unknown';
    await updateRow(ctx, 'batches', batch.id, patch);
    await audit(ctx, 'edit', 'batches', batch.id, 'Edited batch details', { before: pick(batch, Object.keys(patch)), after: patch });
    return {};
  },

  async 'stock.undo'(ctx: WriteContext, p: CommandPayload<'stock.undo'>) {
    const m = await lockRow<{ id: string; commandId: string; undoneById: string | null }>(ctx, 'movements', p.movementId, 'Change');
    if (m.undoneById) throw new AppError('already_undone', 'That change was already undone', 409);
    // Undo every movement made by the same command (e.g. both halves of a move).
    const siblings = await ctx.tx
      .select()
      .from(s.movements)
      .where(and(eq(s.movements.householdId, ctx.householdId), eq(s.movements.commandId, m.commandId)));
    if (siblings.some((x) => x.reason === 'undo')) throw badRequest('An undo cannot itself be undone; add or remove stock instead');
    // Apply negative reversals first so a split move fails cleanly if the moved stock was used.
    const ordered = siblings.filter((x) => !x.undoneById).sort((a, b) => b.delta - a.delta);
    for (const sib of ordered) {
      const batch = await lockRow<Batch>(ctx, 'batches', sib.batchId, 'Stock batch');
      await setQuantity(ctx, batch, batch.quantity - sib.delta);
      const rev = await movement(ctx, batch, -sib.delta, 'undo', `Undo of ${sib.reason}`);
      await updateRow(ctx, 'movements', sib.id, { undoneById: (rev as { id: string }).id });
    }
    ctx.haEvents.push({ type: 'inventory_changed', data: { undo: true } });
    return { undone: ordered.length };
  },
};

function pick(o: Record<string, unknown> | object, keys: string[]) {
  const r: Record<string, unknown> = {};
  for (const k of keys) r[k] = (o as Record<string, unknown>)[k];
  return r;
}

export async function locationKind(ctx: WriteContext, id: string): Promise<string | null> {
  const l = await getRow<StorageLocation>(ctx, 'locations', id);
  return l?.kind ?? null;
}

export { s as schema };
