import type {
  Exclusion,
  ExclusionKind,
  ListItem,
  PriceObservation,
  Product,
  Recipe,
  RecipeIngredient,
  StockBatch,
  StorageLocation,
} from './entities.js';

/* ------------------------------------------------------------------ */
/* Dates                                                                */
/* ------------------------------------------------------------------ */

export function todayISO(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.UTC(+fromIso.slice(0, 4), +fromIso.slice(5, 7) - 1, +fromIso.slice(8, 10));
  const b = Date.UTC(+toIso.slice(0, 4), +toIso.slice(5, 7) - 1, +toIso.slice(8, 10));
  return Math.round((b - a) / 86400000);
}

/** ISO weekday, 1 = Monday ... 7 = Sunday. */
export function isoWeekday(iso: string): number {
  const d = new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10))).getUTCDay();
  return d === 0 ? 7 : d;
}

export function startOfWeek(iso: string): string {
  return addDays(iso, 1 - isoWeekday(iso));
}

/* ------------------------------------------------------------------ */
/* Expiry                                                               */
/* ------------------------------------------------------------------ */

export type ExpiryStatus = 'expired' | 'today' | 'soon' | 'ok' | 'unknown';

export interface EffectiveExpiry {
  date: string | null;
  confidence: 'confirmed' | 'estimated' | 'unknown';
  kind: 'use_by' | 'best_before' | null;
  label: string;
}

/**
 * The date shown for a batch. A printed date always wins. An estimated date
 * is only used when it was calculated from a basis a person entered, and is
 * always labelled "estimated".
 */
export function effectiveExpiry(b: Pick<StockBatch, 'printedExpiry' | 'expiryKind' | 'estimatedExpiry' | 'expiryConfidence'>): EffectiveExpiry {
  if (b.printedExpiry && b.expiryConfidence !== 'estimated') {
    const kind = b.expiryKind ?? null;
    return {
      date: b.printedExpiry,
      confidence: 'confirmed',
      kind,
      label: kind === 'best_before' ? 'Best before' : kind === 'use_by' ? 'Use by' : 'Date on pack',
    };
  }
  if (b.estimatedExpiry) {
    return { date: b.estimatedExpiry, confidence: 'estimated', kind: null, label: 'Estimated' };
  }
  if (b.printedExpiry) {
    return { date: b.printedExpiry, confidence: 'estimated', kind: null, label: 'Estimated' };
  }
  return { date: null, confidence: 'unknown', kind: null, label: 'No date' };
}

export function expiryStatus(dateIso: string | null, today = todayISO(), soonDays = 3): ExpiryStatus {
  if (!dateIso) return 'unknown';
  const diff = daysBetween(today, dateIso);
  if (diff < 0) return 'expired';
  if (diff === 0) return 'today';
  if (diff <= soonDays) return 'soon';
  return 'ok';
}

function friendlyDate(iso: string, today: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const opts: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (iso.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
  return d.toLocaleDateString('en-GB', opts);
}

/** e.g. "Use by tomorrow", "Best before Fri 4 Dec", "Estimated: use within 2 days". */
export function describeExpiry(e: EffectiveExpiry, today = todayISO()): string {
  if (!e.date) return 'No date';
  const diff = daysBetween(today, e.date);
  const label = e.confidence === 'estimated' ? 'Estimated' : e.label;
  if (diff < 0) {
    const ago = -diff === 1 ? 'yesterday' : `${-diff} days ago`;
    return e.kind === 'best_before' ? `Best before passed ${ago}` : `${label} date passed ${ago}`;
  }
  if (diff === 0) return `${label} today`;
  if (diff === 1) return `${label} tomorrow`;
  return `${label} ${friendlyDate(e.date, today)}`;
}

/* ------------------------------------------------------------------ */
/* Quantities and prices                                                */
/* ------------------------------------------------------------------ */

export function formatQty(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(2).replace(/\.?0+$/, '');
}

export function pluralUnit(unit: string, n: number): string {
  if (n === 1) return unit;
  if (/(s|x|ch|sh)$/.test(unit)) return unit + 'es';
  if (/[^aeiou]y$/.test(unit)) return unit.slice(0, -1) + 'ies';
  return unit + 's';
}

export function formatMoney(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '–';
  return '£' + n.toFixed(2);
}

const UNIT_FACTORS: Record<string, { base: 'kg' | 'l' | 'each'; factor: number }> = {
  g: { base: 'kg', factor: 0.001 },
  kg: { base: 'kg', factor: 1 },
  ml: { base: 'l', factor: 0.001 },
  cl: { base: 'l', factor: 0.01 },
  l: { base: 'l', factor: 1 },
  ltr: { base: 'l', factor: 1 },
  each: { base: 'each', factor: 1 },
  pk: { base: 'each', factor: 1 },
  pack: { base: 'each', factor: 1 },
  x: { base: 'each', factor: 1 },
};

/** Price per kg, per litre or per item, when the pack size is known. */
export function unitPrice(
  paid: number,
  quantity: number,
  packSize: number | null,
  packUnit: string | null,
): { value: number; unit: 'kg' | 'l' | 'each' } | null {
  if (!packSize || !packUnit || quantity <= 0) return null;
  const f = UNIT_FACTORS[packUnit.toLowerCase()];
  if (!f) return null;
  const total = packSize * f.factor * quantity;
  if (total <= 0) return null;
  return { value: Math.round((paid / total) * 1000) / 1000, unit: f.base };
}

export function formatUnitPrice(v: { value: number; unit: string } | null): string {
  if (!v) return '';
  if (v.unit === 'each') return `£${v.value.toFixed(2)} each`;
  return `£${v.value.toFixed(2)}/${v.unit}`;
}

/* ------------------------------------------------------------------ */
/* Stock summaries                                                      */
/* ------------------------------------------------------------------ */

export interface ProductStock {
  product: Product;
  total: number;
  byLocation: { location: StorageLocation | undefined; quantity: number }[];
  batches: StockBatch[];
  soonest: EffectiveExpiry | null;
  lowStock: boolean;
}

export function summariseStock(
  products: Product[],
  batches: StockBatch[],
  locations: StorageLocation[],
): ProductStock[] {
  const locById = new Map(locations.map((l) => [l.id, l]));
  const byProduct = new Map<string, StockBatch[]>();
  for (const b of batches) {
    if (b.deleted || b.quantity <= 0) continue;
    const arr = byProduct.get(b.productId) ?? [];
    arr.push(b);
    byProduct.set(b.productId, arr);
  }
  return products
    .filter((p) => !p.deleted)
    .map((p) => {
      const bs = byProduct.get(p.id) ?? [];
      const total = bs.reduce((s, b) => s + b.quantity, 0);
      const locTotals = new Map<string, number>();
      for (const b of bs) locTotals.set(b.locationId, (locTotals.get(b.locationId) ?? 0) + b.quantity);
      let soonest: EffectiveExpiry | null = null;
      for (const b of bs) {
        const e = effectiveExpiry(b);
        if (e.date && (!soonest || !soonest.date || e.date < soonest.date)) soonest = e;
      }
      return {
        product: p,
        total,
        byLocation: [...locTotals.entries()].map(([id, quantity]) => ({ location: locById.get(id), quantity })),
        batches: bs.sort((a, b) => (effectiveExpiry(a).date ?? '9999').localeCompare(effectiveExpiry(b).date ?? '9999')),
        soonest,
        lowStock: p.minStock !== null && p.minStock !== undefined && p.minStock > 0 && total < p.minStock,
      };
    });
}

/* ------------------------------------------------------------------ */
/* Recipes: availability and exclusions                                 */
/* ------------------------------------------------------------------ */

export function normaliseName(s: string): string {
  return s
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\b(fresh|large|small|medium|chopped|diced|sliced|tinned|canned|dried|ground|finely|roughly|of|the|a|an)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(ies)$/, 'y')
    .replace(/(oes)$/, 'o')
    .replace(/([^s])s$/, '$1');
}

export type Availability = 'all' | 'some_missing' | 'many_missing';

export interface IngredientMatch {
  ingredient: RecipeIngredient;
  available: boolean;
  products: Product[];
}

/**
 * Presence-based availability (decision 5): an ingredient counts as
 * available when any product for the same food, or with a matching name,
 * has stock. Quantities are not compared, because stock is counted in packs.
 */
export function ingredientAvailability(
  recipe: Pick<Recipe, 'ingredients'>,
  stock: ProductStock[],
): { status: Availability; matches: IngredientMatch[]; missing: RecipeIngredient[] } {
  const inStock = stock.filter((s) => s.total > 0);
  const matches = recipe.ingredients.map((ing) => {
    const key = normaliseName(ing.name || ing.text);
    const products = inStock
      .filter((s) => {
        if (ing.foodId && s.product.foodId === ing.foodId) return true;
        const pn = normaliseName(s.product.name);
        return key.length > 2 && (pn.includes(key) || key.includes(pn));
      })
      .map((s) => s.product);
    return { ingredient: ing, available: products.length > 0, products };
  });
  const required = matches.filter((m) => !m.ingredient.optional);
  const missing = required.filter((m) => !m.available).map((m) => m.ingredient);
  let status: Availability = 'all';
  if (missing.length > 0) status = missing.length <= Math.max(2, Math.floor(required.length / 4)) ? 'some_missing' : 'many_missing';
  return { status, matches, missing };
}

export interface ExclusionHit {
  exclusion: Exclusion;
  ingredient: RecipeIngredient;
  hard: boolean;
}

export const HARD_EXCLUSION_KINDS: ExclusionKind[] = ['allergy', 'intolerance', 'exclusion'];

export function checkExclusions(recipe: Pick<Recipe, 'ingredients'>, exclusions: Exclusion[]): ExclusionHit[] {
  const hits: ExclusionHit[] = [];
  for (const ex of exclusions) {
    if (ex.deleted) continue;
    const term = ex.term.toLowerCase().trim();
    if (!term) continue;
    const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i');
    for (const ing of recipe.ingredients) {
      if (re.test(ing.text) || re.test(ing.name)) {
        hits.push({ exclusion: ex, ingredient: ing, hard: HARD_EXCLUSION_KINDS.includes(ex.kind) });
      }
    }
  }
  return hits;
}

/** Conservative, well-known swaps offered as suggestions only; never applied silently. */
export const SUBSTITUTION_SUGGESTIONS: Record<string, string[]> = {
  turmeric: ['leave it out', 'a pinch of smoked paprika (for colour)', 'a pinch of ground cumin'],
  coriander: ['flat-leaf parsley', 'leave it out'],
  mushroom: ['courgette', 'aubergine', 'leave it out'],
  chilli: ['sweet paprika', 'leave it out'],
};

export function suggestionsFor(term: string): string[] {
  return SUBSTITUTION_SUGGESTIONS[term.toLowerCase()] ?? ['leave it out'];
}

/* ------------------------------------------------------------------ */
/* Ingredient parsing (for imports and pasted text)                     */
/* ------------------------------------------------------------------ */

const FRACTIONS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 1 / 3, '⅔': 2 / 3, '⅛': 0.125 };
const UNITS = [
  'kg', 'g', 'grams', 'gram', 'mg', 'ml', 'l', 'litre', 'litres', 'liter', 'cl',
  'tbsp', 'tablespoon', 'tablespoons', 'tsp', 'teaspoon', 'teaspoons', 'cup', 'cups',
  'oz', 'lb', 'lbs', 'pinch', 'clove', 'cloves', 'tin', 'tins', 'can', 'cans', 'pack', 'packs',
  'bunch', 'handful', 'slice', 'slices', 'sprig', 'sprigs', 'stick', 'sticks', 'jar', 'jars',
];

export function parseIngredientLine(line: string): { quantity: number | null; unit: string | null; name: string } {
  let s = line.trim().replace(/^[-•*]\s*/, '');
  for (const [f, v] of Object.entries(FRACTIONS)) s = s.replace(new RegExp(`(\\d)\\s*${f}`), (_m, d) => String(Number(d) + v)).replace(f, String(v));
  const m = s.match(/^(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)(?:\s*-\s*\d+(?:[.,]\d+)?)?\s*(.*)$/);
  let quantity: number | null = null;
  let rest = s;
  if (m) {
    const q = m[1].replace(',', '.');
    if (q.includes('/')) {
      const [a, b] = q.split('/').map((x) => Number(x.trim()));
      quantity = b ? a / b : null;
    } else quantity = Number(q);
    rest = m[2];
  }
  let unit: string | null = null;
  const um = rest.match(/^([a-zA-Z]+)\.?\s+(.*)$/);
  const glued = rest.match(/^(kg|g|ml|l|cl|oz|lb)\b\s*(.*)$/i);
  if (glued && quantity !== null) {
    unit = glued[1].toLowerCase();
    rest = glued[2];
  } else if (um && UNITS.includes(um[1].toLowerCase())) {
    unit = um[1].toLowerCase();
    rest = um[2];
  }
  const name = rest.replace(/^of\s+/i, '').split(',')[0].trim();
  return { quantity: Number.isFinite(quantity as number) ? quantity : null, unit, name: name || line.trim() };
}

/* ------------------------------------------------------------------ */
/* Shopping                                                             */
/* ------------------------------------------------------------------ */

export interface ShopSection<T = ListItem> {
  retailerId: string | null;
  aisles: { aisle: string; items: T[] }[];
  count: number;
}

export function groupListItems(items: ListItem[], retailerOrder: string[]): ShopSection[] {
  const byShop = new Map<string | null, ListItem[]>();
  for (const it of items) {
    const key = it.retailerId ?? null;
    const arr = byShop.get(key) ?? [];
    arr.push(it);
    byShop.set(key, arr);
  }
  const keys = [...byShop.keys()].sort((a, b) => {
    if (a === null) return 1;
    if (b === null) return -1;
    return retailerOrder.indexOf(a) - retailerOrder.indexOf(b);
  });
  return keys.map((k) => {
    const its = byShop.get(k)!;
    const byAisle = new Map<string, ListItem[]>();
    for (const it of its) {
      const a = it.aisle || 'Other';
      byAisle.set(a, [...(byAisle.get(a) ?? []), it]);
    }
    return {
      retailerId: k,
      count: its.length,
      aisles: [...byAisle.entries()]
        .sort(([a], [b]) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b)))
        .map(([aisle, items]) => ({ aisle, items: items.sort((x, y) => x.text.localeCompare(y.text)) })),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Prices                                                               */
/* ------------------------------------------------------------------ */

export interface PriceComparisonRow {
  retailerId: string;
  latest: PriceObservation;
  count: number;
  ageDays: number;
}

export function comparePrices(obs: PriceObservation[], today = todayISO()): PriceComparisonRow[] {
  const byRetailer = new Map<string, PriceObservation[]>();
  for (const o of obs) {
    if (o.deleted) continue;
    byRetailer.set(o.retailerId, [...(byRetailer.get(o.retailerId) ?? []), o]);
  }
  return [...byRetailer.entries()]
    .map(([retailerId, list]) => {
      const sorted = list.sort((a, b) => b.observedOn.localeCompare(a.observedOn));
      return { retailerId, latest: sorted[0], count: list.length, ageDays: daysBetween(sorted[0].observedOn, today) };
    })
    .sort((a, b) => (a.latest.unitPrice ?? a.latest.paid / Math.max(1, a.latest.quantity)) - (b.latest.unitPrice ?? b.latest.paid / Math.max(1, b.latest.quantity)));
}

/* ------------------------------------------------------------------ */
/* Budget                                                               */
/* ------------------------------------------------------------------ */

export interface BudgetSummary {
  month: string;
  budget: number | null;
  confirmed: number;
  estimated: number;
  spent: number;
  remaining: number | null;
  forecast: number | null;
  byRetailer: { retailerId: string; amount: number }[];
  byWeek: { weekStart: string; amount: number }[];
}

export function budgetSummary(month: string, prices: PriceObservation[], budget: number | null, today = todayISO()): BudgetSummary {
  const inMonth = prices.filter((p) => !p.deleted && p.isFood && p.observedOn.startsWith(month) && p.source !== 'estimate');
  const confirmed = sum(inMonth.filter((p) => p.confidence === 'confirmed').map((p) => p.paid));
  const estimated = sum(inMonth.filter((p) => p.confidence === 'estimated').map((p) => p.paid));
  const spent = confirmed + estimated;
  const byR = new Map<string, number>();
  for (const p of inMonth) byR.set(p.retailerId, (byR.get(p.retailerId) ?? 0) + p.paid);
  const byW = new Map<string, number>();
  for (const p of inMonth) {
    const w = startOfWeek(p.observedOn);
    byW.set(w, (byW.get(w) ?? 0) + p.paid);
  }
  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let forecast: number | null = null;
  if (today.startsWith(month)) {
    const day = Number(today.slice(8, 10));
    // Only forecast once a week of data exists, to avoid wild early numbers.
    forecast = day >= 7 ? Math.round((spent / day) * daysInMonth * 100) / 100 : null;
  } else if (today > month) {
    forecast = spent;
  }
  return {
    month,
    budget,
    confirmed: round2(confirmed),
    estimated: round2(estimated),
    spent: round2(spent),
    remaining: budget === null ? null : round2(budget - spent),
    forecast,
    byRetailer: [...byR.entries()].map(([retailerId, amount]) => ({ retailerId, amount: round2(amount) })).sort((a, b) => b.amount - a.amount),
    byWeek: [...byW.entries()].map(([weekStart, amount]) => ({ weekStart, amount: round2(amount) })).sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
  };
}

function sum(ns: number[]): number {
  return ns.reduce((a, b) => a + b, 0);
}
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/* ------------------------------------------------------------------ */
/* Planner                                                              */
/* ------------------------------------------------------------------ */

export function isAway(date: string, userId: string | null, absences: { userId: string | null; startDate: string; endDate: string; deleted: boolean }[]): boolean {
  return absences.some((a) => !a.deleted && a.startDate <= date && date <= a.endDate && (a.userId === null || a.userId === userId));
}

export function householdAway(date: string, absences: { userId: string | null; startDate: string; endDate: string; deleted: boolean }[]): boolean {
  return absences.some((a) => !a.deleted && a.userId === null && a.startDate <= date && date <= a.endDate);
}
