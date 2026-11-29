import type { WriteContext } from '../lib/sync.js';
import { insertRow } from '../lib/sync.js';

export const DEFAULT_LOCATIONS: { name: string; kind: 'fridge' | 'freezer' | 'cupboard' }[] = [
  { name: 'Kitchen fridge', kind: 'fridge' },
  { name: 'Kitchen freezer', kind: 'freezer' },
  { name: 'Garage freezer', kind: 'freezer' },
  { name: 'Main cupboard', kind: 'cupboard' },
  { name: 'Spice cupboard', kind: 'cupboard' },
  { name: 'Baking cupboard', kind: 'cupboard' },
];

export const DEFAULT_RETAILERS = ['Aldi', 'Tesco', 'Lidl', 'Asda', 'Morrisons', "Sainsbury's", 'Waitrose'];

/** Initial household data, written through the change feed so devices receive it. */
export async function seedHousehold(ctx: WriteContext) {
  let i = 0;
  for (const l of DEFAULT_LOCATIONS) {
    await insertRow(ctx, 'locations', { id: crypto.randomUUID(), name: l.name, kind: l.kind, sortOrder: i++ });
  }
  i = 0;
  for (const r of DEFAULT_RETAILERS) {
    await insertRow(ctx, 'retailers', { id: crypto.randomUUID(), name: r, sortOrder: i++, isCustom: false });
  }
  await insertRow(ctx, 'lists', { id: crypto.randomUUID(), name: 'Shopping', isMain: true, archived: false });
  // Confirmed in the spec: turmeric is a shared household exclusion. No reason is assumed.
  await insertRow(ctx, 'exclusions', { id: crypto.randomUUID(), userId: null, term: 'turmeric', kind: 'exclusion', note: null });
  for (const f of ['Pasta', 'Rice', 'Flour', 'Sugar', 'Oats']) {
    await insertRow(ctx, 'foods', { id: crypto.randomUUID(), name: f, category: 'Dry goods', isStaple: true });
  }
  await insertRow(ctx, 'routines', {
    id: crypto.randomUUID(),
    name: 'Weekday breakfast',
    slot: 'breakfast',
    weekdays: [1, 2, 3, 4, 5],
    title: 'Breakfast',
    recipeId: null,
    forUserId: null,
    active: true,
  });
}
