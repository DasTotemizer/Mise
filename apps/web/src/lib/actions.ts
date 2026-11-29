import type { Product } from '@mise/shared';
import { uuid } from './ids';
import { getState, notify, rows, send } from './store';

export function mainListId(): string | null {
  return rows(getState().view, 'lists').find((l) => l.isMain)?.id ?? null;
}

/** Adds an item to the main list, or bumps the quantity if it's already there. */
export async function addToShoppingList(text: string, opts: { product?: Product | null; quantity?: number; recipeId?: string | null; listId?: string | null } = {}) {
  const listId = opts.listId ?? mainListId();
  if (!listId) return notify('No shopping list yet', 'error');
  const view = getState().view;
  const existing = rows(view, 'listItems').find(
    (i) => i.listId === listId && (i.state === 'needed' || i.state === 'in_trolley') && ((opts.product && i.productId === opts.product.id) || i.text.toLowerCase() === text.trim().toLowerCase()),
  );
  if (existing) {
    await send('entity.upsert', { entity: 'listItems', id: existing.id, fields: { quantity: existing.quantity + (opts.quantity ?? 1) }, base: { quantity: existing.quantity } }, 0);
    notify(`${existing.text}: now ${existing.quantity + (opts.quantity ?? 1)} on the list`);
    return;
  }
  const p = opts.product;
  await send(
    'entity.upsert',
    {
      entity: 'listItems',
      id: uuid(),
      fields: {
        listId,
        text: text.trim(),
        quantity: opts.quantity ?? 1,
        productId: p?.id ?? null,
        retailerId: p?.preferredRetailerId ?? null,
        aisle: p?.aisle ?? null,
        sourceRecipeId: opts.recipeId ?? null,
      },
    },
    0,
  );
  notify(`Added ${text.trim()} to the list`);
}

export async function createProduct(fields: Record<string, unknown>): Promise<string> {
  const id = uuid();
  await send('entity.upsert', { entity: 'products', id, fields }, 0);
  return id;
}
