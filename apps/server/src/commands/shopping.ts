import { and, eq } from 'drizzle-orm';
import { unitPrice, type CommandPayload, type Product, type ReceiptLine, type TripLine } from '@mise/shared';
import * as s from '../db/schema.js';
import { AppError, badRequest } from '../lib/errors.js';
import { audit, getRow, insertRow, lockRow, mustGetRow, updateRow, type WriteContext } from '../lib/sync.js';
import { addStock } from './stock.js';

interface ApplyLine {
  productId: string | null;
  name: string;
  quantity: number;
  /** Total paid for the line, after discounts, or null when unknown. */
  paid: number | null;
  discount: number | null;
  promotion: string | null;
  confidence: 'confirmed' | 'estimated' | 'unknown';
  retailerId: string | null;
  locationId: string | null;
  printedExpiry: string | null;
  isFood: boolean;
  source: 'trip' | 'receipt';
}

async function ensureProduct(ctx: WriteContext, line: ApplyLine): Promise<Product> {
  if (line.productId) return mustGetRow<Product>(ctx, 'products', line.productId, 'Product');
  // Confirmed new items are saved to the household catalogue.
  return insertRow<Product>(ctx, 'products', {
    id: crypto.randomUUID(),
    name: line.name,
    isFood: line.isFood,
    unit: 'item',
    barcodes: [],
    source: line.source === 'receipt' ? 'receipt' : 'manual',
    preferredRetailerId: line.retailerId,
    defaultLocationId: line.locationId,
  });
}

/** Applies one confirmed purchase: stock, price history, and catalogue learning. */
async function applyPurchase(ctx: WriteContext, line: ApplyLine, purchasedOn: string, tripId: string): Promise<{ productId: string; batchId: string | null }> {
  if (line.quantity <= 0) throw badRequest(`Quantity for ${line.name} must be more than zero`);
  const product = await ensureProduct(ctx, line);
  const locationId = line.locationId ?? product.defaultLocationId;
  let batchId: string | null = null;
  if (locationId) {
    const perUnit = line.paid !== null && line.confidence !== 'unknown' ? Math.round((line.paid / line.quantity) * 100) / 100 : null;
    const b = await addStock(ctx, {
      batchId: crypto.randomUUID(),
      productId: product.id,
      locationId,
      quantity: line.quantity,
      purchasedAt: purchasedOn,
      purchasePrice: perUnit,
      printedExpiry: line.printedExpiry,
      reason: 'purchased',
    });
    batchId = b.id;
  } else if (line.isFood) {
    throw new AppError('needs_location', `Choose where ${line.name} is going`, 400, { name: line.name });
  }

  if (line.paid !== null && line.confidence !== 'unknown' && line.retailerId) {
    const up = unitPrice(line.paid, line.quantity, product.packSize, product.packUnit);
    await insertRow(ctx, 'prices', {
      id: crypto.randomUUID(),
      productId: product.id,
      retailerId: line.retailerId,
      observedOn: purchasedOn,
      packSize: product.packSize,
      packUnit: product.packUnit,
      quantity: line.quantity,
      paid: Math.round(line.paid * 100) / 100,
      originalPrice: line.discount ? Math.round((line.paid + line.discount) * 100) / 100 : null,
      discount: line.discount,
      promotion: line.promotion,
      unitPrice: up?.value ?? null,
      unitPriceUnit: up?.unit ?? null,
      source: line.source,
      confidence: line.confidence,
      isFood: product.isFood,
      tripId,
    });
  }
  const learn: Record<string, unknown> = {};
  if (!product.preferredRetailerId && line.retailerId) learn.preferredRetailerId = line.retailerId;
  if (!product.defaultLocationId && locationId) learn.defaultLocationId = locationId;
  if (Object.keys(learn).length) await updateRow(ctx, 'products', product.id, learn);
  return { productId: product.id, batchId };
}

export const shoppingHandlers = {
  async 'trip.start'(ctx: WriteContext, p: CommandPayload<'trip.start'>) {
    const existing = await getRow(ctx, 'trips', p.tripId);
    if (existing) return { tripId: p.tripId };
    await insertRow(ctx, 'trips', { id: p.tripId, retailerId: p.retailerId, listId: p.listId, state: 'open', startedAt: new Date(), lines: [] });
    return { tripId: p.tripId };
  },

  async 'trip.cancel'(ctx: WriteContext, p: CommandPayload<'trip.cancel'>) {
    const trip = await lockRow<{ state: string }>(ctx, 'trips', p.tripId, 'Shopping trip');
    if (trip.state !== 'open') throw badRequest('This trip is already finished');
    await updateRow(ctx, 'trips', p.tripId, { state: 'cancelled' });
    // Items ticked during a cancelled trip go back to "needed".
    const items = await ctx.tx
      .select()
      .from(s.listItems)
      .where(and(eq(s.listItems.householdId, ctx.householdId), eq(s.listItems.state, 'in_trolley'), eq(s.listItems.deleted, false)));
    for (const it of items) await updateRow(ctx, 'listItems', it.id, { state: 'needed' });
    return {};
  },

  async 'trip.complete'(ctx: WriteContext, p: CommandPayload<'trip.complete'>) {
    let trip = await getRow<{ state: string }>(ctx, 'trips', p.tripId);
    if (!trip) {
      await insertRow(ctx, 'trips', { id: p.tripId, retailerId: p.retailerId, listId: null, state: 'open', startedAt: new Date(), lines: [] });
      trip = { state: 'open' };
    } else {
      trip = await lockRow<{ state: string }>(ctx, 'trips', p.tripId);
    }
    if (trip.state === 'completed') throw new AppError('already_completed', 'This trip was already confirmed', 409);

    const applied: TripLine[] = [];
    for (const line of p.lines) {
      const retailerId = line.retailerId ?? p.retailerId;
      if (line.outcome === 'not_bought') {
        if (line.listItemId) {
          const it = await getRow<{ state: string; deleted: boolean }>(ctx, 'listItems', line.listItemId);
          if (it && !it.deleted && it.state !== 'purchased') await updateRow(ctx, 'listItems', line.listItemId, { state: 'needed', tripId: null });
        }
        applied.push(line);
        continue;
      }
      const res = await applyPurchase(
        ctx,
        {
          productId: line.productId,
          name: line.name,
          quantity: line.quantity,
          paid: line.price,
          discount: line.discount,
          promotion: null,
          confidence: line.priceConfidence,
          retailerId,
          locationId: line.locationId,
          printedExpiry: line.printedExpiry,
          isFood: line.isFood,
          source: 'trip',
        },
        p.purchasedOn,
        p.tripId,
      );
      if (line.listItemId) {
        const it = await getRow<{ deleted: boolean }>(ctx, 'listItems', line.listItemId);
        if (it && !it.deleted) await updateRow(ctx, 'listItems', line.listItemId, { state: 'purchased', tripId: p.tripId, productId: res.productId });
      }
      applied.push({ ...line, productId: res.productId, retailerId });
    }
    await updateRow(ctx, 'trips', p.tripId, {
      state: 'completed',
      completedAt: new Date(),
      retailerId: p.retailerId,
      lines: applied,
      totalPaid: p.totalPaid ?? null,
      receiptId: p.receiptId ?? null,
    });
    const bought = applied.filter((l) => l.outcome !== 'not_bought').length;
    await audit(ctx, 'trip', 'trips', p.tripId, `Shopping trip confirmed: ${bought} item${bought === 1 ? '' : 's'} put away`);
    ctx.haEvents.push({ type: 'shopping_list_changed', data: { trip_completed: true, items: bought } });
    return { applied: bought };
  },

  async 'receipt.update'(ctx: WriteContext, p: CommandPayload<'receipt.update'>) {
    const r = await lockRow<{ status: string }>(ctx, 'receipts', p.receiptId, 'Receipt');
    if (r.status === 'confirmed') throw badRequest('This receipt was already confirmed');
    const patch: Record<string, unknown> = {};
    if (p.retailerId !== undefined) patch.retailerId = p.retailerId;
    if (p.purchasedOn !== undefined) patch.purchasedOn = p.purchasedOn;
    if (p.lines) patch.lines = p.lines;
    await updateRow(ctx, 'receipts', p.receiptId, patch);
    return {};
  },

  async 'receipt.discard'(ctx: WriteContext, p: CommandPayload<'receipt.discard'>) {
    const r = await lockRow<{ status: string }>(ctx, 'receipts', p.receiptId, 'Receipt');
    if (r.status === 'confirmed') throw badRequest('This receipt was already confirmed');
    await updateRow(ctx, 'receipts', p.receiptId, { status: 'discarded' });
    return {};
  },

  async 'receipt.confirm'(ctx: WriteContext, p: CommandPayload<'receipt.confirm'>) {
    const r = await lockRow<{ status: string }>(ctx, 'receipts', p.receiptId, 'Receipt');
    if (r.status === 'confirmed') throw new AppError('already_completed', 'This receipt was already confirmed', 409);
    await mustGetRow(ctx, 'retailers', p.retailerId, 'Shop');
    await insertRow(ctx, 'trips', { id: p.tripId, retailerId: p.retailerId, listId: null, state: 'open', startedAt: new Date(), lines: [], receiptId: p.receiptId });

    const tripLines: TripLine[] = [];
    let applied = 0;
    for (const line of p.lines as ReceiptLine[]) {
      if (!line.include) continue;
      const paid = line.price === null ? null : Math.max(0, line.price - (line.discount ?? 0));
      const res = await applyPurchase(
        ctx,
        {
          productId: line.productId,
          name: line.name,
          quantity: line.quantity,
          paid,
          discount: line.discount,
          promotion: line.promotion,
          confidence: paid === null ? 'unknown' : 'confirmed',
          retailerId: p.retailerId,
          locationId: line.locationId,
          printedExpiry: null,
          isFood: line.isFood,
          source: 'receipt',
        },
        p.purchasedOn,
        p.tripId,
      );
      applied++;
      // Learn this shop's abbreviation for next time.
      const alias = line.raw.replace(/\s*-?£?\d+[.,]\d{2}.*$/, '').trim().toLowerCase();
      if (alias) {
        await ctx.tx
          .insert(s.receiptAliases)
          .values({ householdId: ctx.householdId, retailerId: p.retailerId, alias, productId: res.productId })
          .onConflictDoUpdate({
            target: [s.receiptAliases.householdId, s.receiptAliases.retailerId, s.receiptAliases.alias],
            set: { productId: res.productId, updatedAt: new Date() },
          });
      }
      // Tick off matching items on the shopping lists.
      const items = await ctx.tx
        .select()
        .from(s.listItems)
        .where(and(eq(s.listItems.householdId, ctx.householdId), eq(s.listItems.productId, res.productId), eq(s.listItems.deleted, false)));
      for (const it of items) if (it.state === 'needed' || it.state === 'in_trolley') await updateRow(ctx, 'listItems', it.id, { state: 'purchased', tripId: p.tripId });
      tripLines.push({
        id: line.id,
        listItemId: null,
        productId: res.productId,
        name: line.name,
        outcome: 'purchased',
        retailerId: p.retailerId,
        quantity: line.quantity,
        price: paid,
        priceConfidence: paid === null ? 'unknown' : 'confirmed',
        discount: line.discount,
        locationId: line.locationId,
        printedExpiry: null,
        isFood: line.isFood,
      });
    }
    await updateRow(ctx, 'trips', p.tripId, { state: 'completed', completedAt: new Date(), lines: tripLines, totalPaid: p.total ?? null });
    await updateRow(ctx, 'receipts', p.receiptId, { status: 'confirmed', tripId: p.tripId, retailerId: p.retailerId, purchasedOn: p.purchasedOn, lines: p.lines, total: p.total ?? null });
    await audit(ctx, 'receipt', 'receipts', p.receiptId, `Receipt confirmed: ${applied} item${applied === 1 ? '' : 's'} added`);
    return { applied, tripId: p.tripId };
  },
};
