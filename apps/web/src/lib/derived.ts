import { useMemo } from 'react';
import {
  effectiveExpiry,
  expiryStatus,
  summariseStock,
  todayISO,
  daysBetween,
  householdAway,
  type Product,
  type StockBatch,
  type ProductStock,
  type StorageLocation,
} from '@mise/shared';
import { rows, useView } from './store';
import type { Tables } from './optimistic';

export function productImage(p: Pick<Product, 'imageFileId' | 'imageUrl'> | undefined | null): string | null {
  if (!p) return null;
  if (p.imageFileId) return `/api/files/${p.imageFileId}`;
  return p.imageUrl;
}

export function sortedLocations(view: Tables): StorageLocation[] {
  return rows(view, 'locations').sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

export function useStock(): ProductStock[] {
  const view = useView();
  return useMemo(() => summariseStock(rows(view, 'products'), rows(view, 'batches'), rows(view, 'locations')), [view.products, view.batches, view.locations]);
}

export function useLocations() {
  const view = useView();
  return useMemo(() => sortedLocations(view), [view.locations]);
}

export function useMembers() {
  const view = useView();
  return useMemo(() => rows(view, 'members'), [view.members]);
}

export function useMainList() {
  const view = useView();
  return useMemo(() => rows(view, 'lists').find((l) => l.isMain) ?? null, [view.lists]);
}

export function useRetailers() {
  const view = useView();
  return useMemo(() => rows(view, 'retailers').sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)), [view.retailers]);
}

export interface AttentionItem {
  key: string;
  tone: 'bad' | 'warn' | 'info';
  title: string;
  detail: string;
  to: string;
}

/** Things worth a look on the home screen. Expiry is shown here, never pushed. */
export function useAttention(): AttentionItem[] {
  const view = useView();
  const stock = useStock();
  return useMemo(() => {
    const today = todayISO();
    const out: AttentionItem[] = [];
    const products = view.products;
    for (const b of rows(view, 'batches')) {
      if (b.quantity <= 0) continue;
      const e = effectiveExpiry(b);
      const st = expiryStatus(e.date, today, 2);
      const p = products.get(b.productId);
      if (!p) continue;
      if (st === 'expired' || st === 'today' || st === 'soon') {
        const est = e.confidence === 'estimated' ? ' (estimated)' : '';
        const when = st === 'expired' ? `${e.kind === 'best_before' ? 'Best before' : 'Use by'} date passed` : st === 'today' ? `${e.kind === 'best_before' ? 'Best before' : 'Use by'} today` : `${e.label} ${shortDate(e.date!)}`;
        out.push({ key: `exp-${b.id}`, tone: st === 'expired' && e.kind !== 'best_before' ? 'bad' : 'warn', title: p.name, detail: when + est, to: `/stock/product/${p.id}` });
      }
      if (b.defrostedAt) {
        const hours = (Date.now() - Date.parse(b.defrostedAt)) / 3600000;
        const loc = view.locations.get(b.locationId);
        if (loc && loc.kind !== 'freezer' && hours < 72) {
          out.push({ key: `def-${b.id}`, tone: hours > 24 ? 'bad' : 'info', title: p.name, detail: hours > 24 ? 'Defrosted over 24 hours ago' : 'Defrosting: use within 24 hours of thawing', to: `/stock/product/${p.id}` });
        }
      }
      if (b.remainingPercent !== null && b.remainingPercent > 0 && b.remainingPercent <= 20) {
        out.push({ key: `rem-${b.id}`, tone: 'info', title: p.name, detail: `About ${b.remainingPercent}% left in the open pack`, to: `/stock/product/${p.id}` });
      }
    }
    for (const s of stock) if (s.lowStock) out.push({ key: `low-${s.product.id}`, tone: 'info', title: s.product.name, detail: `Running low: ${s.total} left`, to: `/stock/product/${s.product.id}` });
    for (const p of rows(view, 'portions')) {
      if (p.state !== 'defrosting' || !p.defrostedAt) continue;
      const cb = view.cookedBatches.get(p.batchId);
      const hours = (Date.now() - Date.parse(p.defrostedAt)) / 3600000;
      out.push({ key: `por-${p.id}`, tone: hours > 24 ? 'bad' : 'info', title: cb?.title ?? 'Portion', detail: hours > 24 ? 'Defrosted over 24 hours ago' : 'Defrosting portion', to: '/stock/portions' });
    }
    for (const p of rows(view, 'portions')) {
      if (p.state !== 'fridge') continue;
      const cb = view.cookedBatches.get(p.batchId);
      if (cb && daysBetween(cb.cookedOn, today) >= 2) out.push({ key: `left-${p.id}`, tone: 'warn', title: cb.title, detail: 'Cooked leftovers: eat within 2 days', to: '/stock/portions' });
    }
    const pendingMeals = rows(view, 'meals').filter((m) => m.confirmation === 'pending' && m.date < today && m.kind !== 'away' && m.kind !== 'eating_out' && !m.routineId);
    if (pendingMeals.length) out.push({ key: 'meals', tone: 'info', title: `${pendingMeals.length} meal${pendingMeals.length === 1 ? '' : 's'} to confirm`, detail: 'Did you make them?', to: '/planner?confirm=1' });
    const receipts = rows(view, 'receipts').filter((r) => r.status === 'needs_review');
    if (receipts.length) out.push({ key: 'rec', tone: 'info', title: `${receipts.length} receipt${receipts.length === 1 ? '' : 's'} to check`, detail: 'Review the items before they go into stock', to: '/shopping/receipts' });
    const failed = rows(view, 'receipts').filter((r) => r.status === 'failed');
    if (failed.length) out.push({ key: 'recf', tone: 'warn', title: 'A receipt could not be read', detail: failed[0].error ?? 'Try again or type it in', to: '/shopping/receipts' });
    const order = { bad: 0, warn: 1, info: 2 };
    return out.sort((a, b) => order[a.tone] - order[b.tone]);
  }, [view, stock]);
}

export function useHolidayToday() {
  const view = useView();
  return useMemo(() => householdAway(todayISO(), rows(view, 'absences')), [view.absences]);
}

export function batchLabel(b: StockBatch): string {
  const bits: string[] = [];
  if (b.frozenAt && !b.defrostedAt) bits.push('Frozen');
  if (b.defrostedAt) bits.push('Defrosted');
  if (b.openedAt) bits.push('Open');
  if (b.remainingPercent !== null && b.openedAt) bits.push(`${b.remainingPercent}% left`);
  return bits.join(' · ');
}

export function shortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
}

export function longDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  const days = Math.floor(s / 86400);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}
