import { describe, expect, it } from 'vitest';
import {
  addDays,
  describeExpiry,
  detectRetailer,
  effectiveExpiry,
  expiryStatus,
  extractRecipeFromHtml,
  isoDurationToMinutes,
  notesForMove,
  parseIngredientLine,
  parseReceiptText,
  startOfWeek,
} from '@mise/shared';

describe('dates and expiry', () => {
  it('handles month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(startOfWeek('2026-11-29')).toBe('2026-11-23');
  });
  it('prefers a printed date over an estimate', () => {
    const e = effectiveExpiry({ printedExpiry: '2026-12-02', expiryKind: 'use_by', estimatedExpiry: '2026-12-10', expiryConfidence: 'confirmed' });
    expect(e.date).toBe('2026-12-02');
    expect(e.confidence).toBe('confirmed');
  });
  it('describes dates in words with the date type', () => {
    const ub = { date: '2026-12-04', confidence: 'confirmed' as const, kind: 'use_by' as const, label: 'Use by' };
    expect(describeExpiry(ub, '2026-11-29')).toBe('Use by Fri 4 Dec');
    expect(describeExpiry({ ...ub, date: '2026-11-30' }, '2026-11-29')).toBe('Use by tomorrow');
    expect(describeExpiry({ ...ub, date: '2026-11-27' }, '2026-11-29')).toBe('Use by date passed 2 days ago');
    expect(describeExpiry({ ...ub, confidence: 'estimated', kind: null, label: 'Estimated' }, '2026-11-29')).toBe('Estimated Fri 4 Dec');
  });
  it('flags soon and past dates', () => {
    expect(expiryStatus('2026-11-28', '2026-11-29')).toBe('expired');
    expect(expiryStatus('2026-12-01', '2026-11-29')).toBe('soon');
    expect(expiryStatus(null, '2026-11-29')).toBe('unknown');
  });
});

describe('food safety notes', () => {
  it('needs confirmation to refreeze defrosted raw food', () => {
    const n = notesForMove({ fromKind: 'fridge', toKind: 'freezer', frozenAt: '2026-11-01T00:00:00Z', defrostedAt: '2026-11-28T00:00:00Z', printedExpiry: null, expiryKind: null, today: '2026-11-29' });
    expect(n.some((x) => x.requiresConfirmation)).toBe(true);
  });
  it('blocks freezing after the use-by date', () => {
    const n = notesForMove({ fromKind: 'fridge', toKind: 'freezer', frozenAt: null, defrostedAt: null, printedExpiry: '2026-11-28', expiryKind: 'use_by', today: '2026-11-29' });
    expect(n.some((x) => x.requiresConfirmation)).toBe(true);
  });
  it('allows freezing fresh food without a prompt', () => {
    const n = notesForMove({ fromKind: 'fridge', toKind: 'freezer', frozenAt: null, defrostedAt: null, printedExpiry: '2026-12-05', expiryKind: 'use_by', today: '2026-11-29' });
    expect(n.some((x) => x.requiresConfirmation)).toBe(false);
  });
});

describe('receipt text', () => {
  const text = `ALDI STORES LTD
29/11/2026 14:02
WHOLE MILK 4 PINTS      1.45
BANANAS LOOSE           0.95
2 x 0.89
GREEK YOGHURT           1.78
  PRICE CUT            -0.30
CHEDDAR MATURE          2.49
TOTAL                   6.37
VISA                    6.37`;
  it('reads items, discounts, the store, the date and the total', () => {
    const r = parseReceiptText(text);
    expect(detectRetailer(text)).toBe('Aldi');
    expect(r.purchasedOn).toBe('2026-11-29');
    expect(r.total).toBe(6.37);
    const names = r.lines.map((l) => l.name.toLowerCase());
    expect(names.some((n) => n.includes('milk'))).toBe(true);
    expect(names.some((n) => n.includes('visa'))).toBe(false);
    const yog = r.lines.find((l) => l.name.toLowerCase().includes('yoghurt'))!;
    expect(yog.quantity).toBe(2);
    expect(yog.discount).toBe(0.3);
  });
});

describe('recipes', () => {
  it('reads schema.org recipe data from a page', () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [{ '@type': 'WebPage' }, { '@type': 'Recipe', name: 'Lentil soup', recipeIngredient: ['200g red lentils', '1 onion'], recipeInstructions: [{ '@type': 'HowToStep', text: 'Fry the onion.' }, { '@type': 'HowToStep', text: 'Simmer for 20 minutes.' }], recipeYield: '4 servings', cookTime: 'PT25M' }],
    })}</script></head></html>`;
    const r = extractRecipeFromHtml(html, 'https://example.com/soup')!;
    expect(r.title).toBe('Lentil soup');
    expect(r.ingredients).toHaveLength(2);
    expect(r.steps).toHaveLength(2);
    expect(r.servings).toBe(4);
    expect(r.cookMinutes).toBe(25);
  });
  it('parses durations and ingredient lines', () => {
    expect(isoDurationToMinutes('PT1H30M')).toBe(90);
    expect(parseIngredientLine('200g red lentils')).toEqual({ quantity: 200, unit: 'g', name: 'red lentils' });
    expect(parseIngredientLine('1 onion').name).toBe('onion');
  });
});

describe('Home Assistant shopping summaries', () => {
  it('splits a trailing quantity off', async () => {
    const { splitQuantity } = await import('../src/routes/ha.js');
    expect(splitQuantity('Bread ×2')).toEqual({ text: 'Bread', quantity: 2 });
    expect(splitQuantity('Eggs x 12')).toEqual({ text: 'Eggs', quantity: 12 });
    expect(splitQuantity('Wholemeal bread')).toEqual({ text: 'Wholemeal bread' });
    expect(splitQuantity('Box')).toEqual({ text: 'Box' });
  });
});
