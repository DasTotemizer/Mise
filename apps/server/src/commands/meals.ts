import { notesForMove, todayISO, type CommandPayload, type StorageLocation } from '@mise/shared';
import { AppError, badRequest } from '../lib/errors.js';
import { audit, getRow, insertRow, lockRow, updateRow, type WriteContext } from '../lib/sync.js';
import { adjustStock } from './stock.js';

async function applyDeductions(
  ctx: WriteContext,
  deductions: { batchId: string; delta: number }[] | undefined,
  remaining: { batchId: string; remainingPercent: number }[] | undefined,
) {
  for (const d of deductions ?? []) await adjustStock(ctx, d.batchId, d.delta, 'cooked');
  for (const r of remaining ?? []) {
    const b = await lockRow<{ quantity: number; openedAt: unknown }>(ctx, 'batches', r.batchId, 'Stock batch');
    if (r.remainingPercent === 0) {
      await updateRow(ctx, 'batches', r.batchId, { remainingPercent: 0 });
      if (b.quantity > 0) await adjustStock(ctx, r.batchId, -b.quantity, 'cooked', 'Finished');
    } else {
      await updateRow(ctx, 'batches', r.batchId, { remainingPercent: r.remainingPercent, openedAt: b.openedAt ?? new Date() });
    }
  }
}

export const mealHandlers = {
  async 'meal.confirm'(ctx: WriteContext, p: CommandPayload<'meal.confirm'>) {
    const meal = await lockRow<{ confirmation: string; recipeId: string | null; title: string; date: string }>(ctx, 'meals', p.mealId, 'Planned meal');
    if (meal.confirmation === 'made') throw new AppError('already_completed', 'Already confirmed as made', 409);
    if (p.outcome === 'made') {
      await applyDeductions(ctx, p.deductions, p.remaining);
      await updateRow(ctx, 'meals', p.mealId, { confirmation: 'made', confirmationNote: p.note ?? null });
      if (meal.recipeId) {
        const r = await getRow(ctx, 'recipes', meal.recipeId);
        if (r) await updateRow(ctx, 'recipes', meal.recipeId, { lastCookedAt: new Date() });
      }
      await audit(ctx, 'cooked', 'meals', p.mealId, `Cooked ${meal.title}${p.deductions?.length ? `, ${p.deductions.length} stock change${p.deductions.length === 1 ? '' : 's'}` : ''}`);
    } else if (p.outcome === 'made_other') {
      // Something else was made: stock stays as it is.
      await updateRow(ctx, 'meals', p.mealId, { confirmation: 'made_other', confirmationNote: p.note ?? null });
    } else if (p.outcome === 'postponed') {
      if (p.deductions?.length) throw badRequest('A postponed meal cannot change stock');
      await updateRow(ctx, 'meals', p.mealId, p.rescheduleTo ? { date: p.rescheduleTo, confirmation: 'pending', reminderSentAt: null } : { confirmation: 'postponed' });
    } else {
      await updateRow(ctx, 'meals', p.mealId, { confirmation: 'skipped', confirmationNote: p.note ?? null });
    }
    ctx.haEvents.push({ type: 'meal_plan_changed', data: { meal: meal.title, outcome: p.outcome } });
    return {};
  },

  async 'cook.batch'(ctx: WriteContext, p: CommandPayload<'cook.batch'>) {
    if (await getRow(ctx, 'cookedBatches', p.cookedBatchId)) throw new AppError('already_completed', 'This batch was already recorded', 409);
    await insertRow(ctx, 'cookedBatches', {
      id: p.cookedBatchId,
      recipeId: p.recipeId,
      title: p.title,
      cookedOn: p.cookedOn,
      totalPortions: p.portions.length,
      reheatInstructions: p.reheatInstructions ?? null,
      notes: p.notes ?? null,
    });
    const now = new Date();
    for (const portion of p.portions) {
      await insertRow(ctx, 'portions', {
        id: portion.id,
        batchId: p.cookedBatchId,
        forUserId: portion.forUserId,
        locationId: portion.locationId,
        state: portion.state,
        frozenAt: portion.state === 'frozen' ? now : null,
      });
    }
    await applyDeductions(ctx, p.deductions, p.remaining);
    if (p.recipeId && (await getRow(ctx, 'recipes', p.recipeId))) await updateRow(ctx, 'recipes', p.recipeId, { lastCookedAt: now });
    await audit(ctx, 'batch_cook', 'cookedBatches', p.cookedBatchId, `Batch cooked ${p.title}: ${p.portions.length} portions`);
    ctx.haEvents.push({ type: 'inventory_changed', data: { batch_cooked: p.title, portions: p.portions.length } });
    return {};
  },

  async 'portion.setState'(ctx: WriteContext, p: CommandPayload<'portion.setState'>) {
    const portion = await lockRow<{ state: string; frozenAt: unknown; defrostedAt: unknown; locationId: string | null }>(ctx, 'portions', p.portionId, 'Portion');
    if (['eaten', 'discarded'].includes(portion.state)) throw badRequest('This portion is already gone');
    const patch: Record<string, unknown> = { state: p.state };
    const now = new Date();
    if (p.locationId !== undefined) patch.locationId = p.locationId;
    if (p.state === 'defrosting') patch.defrostedAt = now;
    if (p.state === 'eaten') patch.eatenAt = now;
    if (p.state === 'frozen' && portion.state !== 'frozen') {
      const to = p.locationId ? await getRow<StorageLocation>(ctx, 'locations', p.locationId) : null;
      const notes = notesForMove({
        fromKind: 'fridge',
        toKind: to?.kind ?? 'freezer',
        frozenAt: portion.frozenAt ? String(portion.frozenAt) : null,
        defrostedAt: portion.defrostedAt ? String(portion.defrostedAt) : null,
        printedExpiry: null,
        expiryKind: null,
        today: todayISO(),
        cooked: true,
      });
      const blocking = notes.filter((n) => n.requiresConfirmation);
      if (blocking.length && !p.acknowledgedWarning) throw new AppError('needs_confirmation', blocking.map((n) => n.text).join(' '), 409, { notes: blocking });
      patch.frozenAt = now;
    }
    await updateRow(ctx, 'portions', p.portionId, patch);
    return {};
  },
};
