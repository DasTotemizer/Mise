import { useMemo, useState } from 'react';
import type { Product } from '@mise/shared';
import { Field } from './ui';
import { rows, useView } from '../lib/store';
import { useLocations, useRetailers } from '../lib/derived';

export type ProductFields = Pick<
  Product,
  'name' | 'brand' | 'category' | 'isFood' | 'unit' | 'packSize' | 'packUnit' | 'aisle' | 'minStock' | 'shelfLifeDays' | 'defaultLocationId' | 'preferredRetailerId' | 'foodId' | 'favourite' | 'barcodes' | 'imageUrl' | 'source' | 'notes'
>;

export function blankProduct(name = ''): ProductFields {
  return {
    name, brand: null, category: null, isFood: true, unit: 'item', packSize: null, packUnit: null, aisle: null, minStock: null, shelfLifeDays: null,
    defaultLocationId: null, preferredRetailerId: null, foodId: null, favourite: false, barcodes: [], imageUrl: null, source: 'manual', notes: null,
  };
}

const UNITS = ['item', 'pack', 'tin', 'jar', 'bottle', 'bag', 'box', 'carton', 'loaf', 'tub', 'pouch', 'portion', 'kg', 'g', 'l', 'ml'];

/** Fields for creating or editing a product. Calls onSubmit with the cleaned fields. */
export function ProductForm({ initial, onSubmit, submitLabel = 'Save', extra }: { initial: ProductFields; onSubmit: (f: ProductFields) => void; submitLabel?: string; extra?: React.ReactNode }) {
  const [f, setF] = useState<ProductFields>(initial);
  const [more, setMore] = useState(false);
  const view = useView();
  const locations = useLocations();
  const retailers = useRetailers();
  const foods = useMemo(() => rows(view, 'foods').sort((a, b) => a.name.localeCompare(b.name)), [view.foods]);
  const set = <K extends keyof ProductFields>(k: K, v: ProductFields[K]) => setF((x) => ({ ...x, [k]: v }));
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const str = (v: string) => (v.trim() === '' ? null : v);

  return (
    <form
      className="stack lg"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ ...f, name: f.name.trim() });
      }}
    >
      <Field label="Name">
        <input className="input" required maxLength={120} value={f.name} onChange={(e) => set('name', e.target.value)} />
      </Field>
      <div className="grid2">
        <Field label="Brand">
          <input className="input" value={f.brand ?? ''} onChange={(e) => set('brand', str(e.target.value))} />
        </Field>
        <Field label="Counted in">
          <select className="input" value={f.unit} onChange={(e) => set('unit', e.target.value)}>
            {[...new Set([f.unit, ...UNITS])].map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </Field>
      </div>
      <label className="check">
        <input type="checkbox" checked={f.isFood} onChange={(e) => set('isFood', e.target.checked)} />
        <span>
          Food or drink <span className="soft small">(counts towards the food budget)</span>
        </span>
      </label>
      <Field label="Usually kept in">
        <select className="input" value={f.defaultLocationId ?? ''} onChange={(e) => set('defaultLocationId', e.target.value || null)}>
          <option value="">Not set</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
      </Field>
      {extra}
      {!more ? (
        <button type="button" className="btn ghost" onClick={() => setMore(true)}>
          More details
        </button>
      ) : (
        <>
          <Field label="Generic food" hint="Links this product to recipes, e.g. “Chopped tomatoes”. Staples like pasta are tracked as open packs with what's left.">
            <select className="input" value={f.foodId ?? ''} onChange={(e) => set('foodId', e.target.value || null)}>
              <option value="">None</option>
              {foods.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                  {x.isStaple ? ' (staple)' : ''}
                </option>
              ))}
            </select>
          </Field>
          <div className="grid2">
            <Field label="Pack size">
              <input className="input" inputMode="decimal" value={f.packSize ?? ''} onChange={(e) => set('packSize', num(e.target.value))} />
            </Field>
            <Field label="Pack unit">
              <select className="input" value={f.packUnit ?? ''} onChange={(e) => set('packUnit', e.target.value || null)}>
                <option value="">—</option>
                {['g', 'kg', 'ml', 'l', 'each'].map((u) => (
                  <option key={u}>{u}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="grid2">
            <Field label="Keep at least" hint="Shows as running low below this.">
              <input className="input" inputMode="decimal" value={f.minStock ?? ''} onChange={(e) => set('minStock', num(e.target.value))} />
            </Field>
            <Field label="Keeps for (days)" hint="Used for an estimated date when there's no printed one.">
              <input className="input" inputMode="numeric" value={f.shelfLifeDays ?? ''} onChange={(e) => set('shelfLifeDays', num(e.target.value))} />
            </Field>
          </div>
          <div className="grid2">
            <Field label="Aisle">
              <input className="input" value={f.aisle ?? ''} onChange={(e) => set('aisle', str(e.target.value))} placeholder="e.g. Dairy" />
            </Field>
            <Field label="Usual shop">
              <select className="input" value={f.preferredRetailerId ?? ''} onChange={(e) => set('preferredRetailerId', e.target.value || null)}>
                <option value="">Any</option>
                {retailers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Category">
            <input className="input" value={f.category ?? ''} onChange={(e) => set('category', str(e.target.value))} />
          </Field>
          <Field label="Barcodes" hint="Separate with commas.">
            <input className="input" inputMode="numeric" value={f.barcodes.join(', ')} onChange={(e) => set('barcodes', e.target.value.split(/[,\s]+/).filter((x) => /^\d{6,14}$/.test(x)))} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={f.favourite} onChange={(e) => set('favourite', e.target.checked)} />
            <span>Favourite</span>
          </label>
          <Field label="Notes">
            <textarea className="input" value={f.notes ?? ''} onChange={(e) => set('notes', str(e.target.value))} />
          </Field>
        </>
      )}
      <button className="btn block">{submitLabel}</button>
    </form>
  );
}

export function cleanProductFields(f: ProductFields): Record<string, unknown> {
  // Only send fields the server's schema knows; drop empty image URLs.
  const { imageUrl, ...rest } = f;
  return { ...rest, ...(imageUrl ? { imageUrl } : {}) };
}
