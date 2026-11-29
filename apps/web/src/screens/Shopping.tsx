import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  budgetSummary,
  comparePrices,
  formatMoney,
  formatUnitPrice,
  groupListItems,
  todayISO,
  type ListItem,
  type ReceiptLine,
  type TripLine,
} from '@mise/shared';
import { Icon } from '../components/icons';
import { Empty, Field, Sheet, Stepper, TopBar, useConfirm } from '../components/ui';
import { shortDate, useLocations, useRetailers, useStock } from '../lib/derived';
import { addToShoppingList } from '../lib/actions';
import { api, errorText } from '../lib/api';
import { uuid } from '../lib/ids';
import { notify, requestSync, rows, send, useView } from '../lib/store';

/* ------------------------------------------------------------------ */
/* List                                                                 */
/* ------------------------------------------------------------------ */

export function ShoppingList() {
  const view = useView();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const retailers = useRetailers();
  const stock = useStock();
  const lists = useMemo(() => rows(view, 'lists').filter((l) => !l.archived).sort((a, b) => Number(b.isMain) - Number(a.isMain) || a.name.localeCompare(b.name)), [view.lists]);
  const [listId, setListId] = useState<string | null>(null);
  const list = lists.find((l) => l.id === listId) ?? lists[0];
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<ListItem | null>(null);
  const [startOpen, setStartOpen] = useState(false);
  const [newList, setNewList] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (params.get('add')) input.current?.focus();
  }, [params]);

  const items = useMemo(() => rows(view, 'listItems').filter((i) => i.listId === list?.id), [view.listItems, list?.id]);
  const active = items.filter((i) => i.state === 'needed' || i.state === 'in_trolley');
  const sections = groupListItems(active, retailers.map((r) => r.id));
  const openTrip = rows(view, 'trips').find((t) => t.state === 'open');
  const onList = new Set(active.map((i) => i.productId).filter(Boolean));
  const suggestions = stock.filter((s) => s.lowStock && !onList.has(s.product.id)).slice(0, 6);
  const products = useMemo(() => rows(view, 'products'), [view.products]);
  const typeahead = text.trim().length >= 2 ? products.filter((p) => p.name.toLowerCase().includes(text.trim().toLowerCase())).slice(0, 5) : [];

  const add = async (t = text, product = products.find((p) => p.name.toLowerCase() === t.trim().toLowerCase()) ?? null) => {
    if (!t.trim()) return;
    await addToShoppingList(t, { product, listId: list?.id });
    setText('');
    input.current?.focus();
  };
  const toggle = (i: ListItem) => send('entity.upsert', { entity: 'listItems', id: i.id, fields: { state: i.state === 'in_trolley' ? 'needed' : 'in_trolley' } }, 0);
  const startTrip = async (retailerId: string | null) => {
    const id = uuid();
    await send('trip.start', { tripId: id, retailerId, listId: list?.id ?? null }, 0);
    nav(`/shopping/trip/${id}`);
  };

  return (
    <>
      <TopBar
        title="Shopping"
        actions={
          <>
            <Link className="icon-btn" to="/shopping/receipts" aria-label="Receipts">
              <Icon name="receipt" />
            </Link>
            <Link className="icon-btn" to="/shopping/budget" aria-label="Budget">
              <Icon name="chart" />
            </Link>
          </>
        }
      />
      <div className="page">
        {lists.length > 1 || newList !== null ? (
          <div className="chips">
            {lists.map((l) => (
              <button key={l.id} className={`chip ${list?.id === l.id ? 'on' : ''}`} onClick={() => setListId(l.id)}>
                {l.name}
              </button>
            ))}
            <button className="chip" onClick={() => setNewList('')}>
              + List
            </button>
          </div>
        ) : null}
        {openTrip ? (
          <Link className="btn accent block" to={`/shopping/trip/${openTrip.id}`}>
            <Icon name="cart" /> Back to your shopping trip
          </Link>
        ) : (
          active.length > 0 && (
            <button className="btn accent block" onClick={() => setStartOpen(true)}>
              <Icon name="cart" /> I'm at the shop
            </button>
          )
        )}
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void add();
          }}
        >
          <div className="row">
            <input ref={input} className="input grow" placeholder="Add an item" value={text} onChange={(e) => setText(e.target.value)} aria-label="Add an item" enterKeyHint="done" />
            <button className="icon-btn filled" aria-label="Add" disabled={!text.trim()}>
              <Icon name="plus" />
            </button>
          </div>
          {typeahead.length > 0 && (
            <div className="chips">
              {typeahead.map((p) => (
                <button key={p.id} type="button" className="chip" onClick={() => add(p.name, p)}>
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </form>

        {active.length === 0 ? (
          <Empty icon="cart" title="Nothing to buy">
            Add items above, from a recipe, or by asking Home Assistant.
          </Empty>
        ) : (
          sections.map((sec) => (
            <section key={sec.retailerId ?? 'any'} className="stack">
              <div className="section-title">
                <h2>{sec.retailerId ? retailers.find((r) => r.id === sec.retailerId)?.name ?? 'Shop' : 'Any shop'}</h2>
                <span className="badge">{sec.count}</span>
              </div>
              <div className="list">
                {sec.aisles.flatMap((a) => [
                  sec.aisles.length > 1 ? (
                    <div key={`h-${a.aisle}`} className="tiny soft strong" style={{ padding: '8px 16px 4px', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      {a.aisle}
                    </div>
                  ) : null,
                  ...a.items.map((i) => (
                    <div key={i.id} className="item">
                      <button className={`tickbox ${i.state === 'in_trolley' ? 'on' : ''}`} aria-label={i.state === 'in_trolley' ? `Untick ${i.text}` : `Tick ${i.text}`} aria-pressed={i.state === 'in_trolley'} onClick={() => toggle(i)}>
                        {i.state === 'in_trolley' && <Icon name="check" size={16} />}
                      </button>
                      <button className="grow" style={{ background: 'none', border: 'none', textAlign: 'left', padding: 0, cursor: 'pointer', textDecoration: i.state === 'in_trolley' ? 'line-through' : undefined, opacity: i.state === 'in_trolley' ? 0.6 : 1 }} onClick={() => setEditing(i)}>
                        <div className="strong">
                          {i.quantity !== 1 ? `${i.quantity} × ` : ''}
                          {i.text}
                        </div>
                        {(i.notes || i.sourceRecipeId) && <div className="tiny soft">{i.notes ?? `For ${view.recipes.get(i.sourceRecipeId!)?.title ?? 'a recipe'}`}</div>}
                      </button>
                    </div>
                  )),
                ])}
              </div>
            </section>
          ))
        )}

        {suggestions.length > 0 && (
          <section className="stack">
            <div className="section-title">
              <h2>Running low</h2>
            </div>
            <div className="chips">
              {suggestions.map((s) => (
                <button key={s.product.id} className="chip" onClick={() => addToShoppingList(s.product.name, { product: s.product, listId: list?.id })}>
                  + {s.product.name}
                </button>
              ))}
            </div>
          </section>
        )}
        <div className="row wrap">
          <Link className="btn secondary sm" to="/shopping/prices">
            <Icon name="tag" size={18} /> Prices
          </Link>
          {lists.length <= 1 && newList === null && (
            <button className="btn ghost sm" onClick={() => setNewList('')}>
              + Another list
            </button>
          )}
        </div>
      </div>
      <ItemSheet item={editing} onClose={() => setEditing(null)} />
      <Sheet open={startOpen} onClose={() => setStartOpen(false)} title="Which shop?">
        <div className="list">
          {retailers.map((r) => (
            <button key={r.id} className="item" onClick={() => (setStartOpen(false), void startTrip(r.id))}>
              <span className="grow strong">{r.name}</span>
              <span className="small soft">{active.filter((i) => i.retailerId === r.id).length || ''}</span>
            </button>
          ))}
          <button className="item" onClick={() => (setStartOpen(false), void startTrip(null))}>
            <span className="grow">Somewhere else</span>
          </button>
        </div>
      </Sheet>
      <Sheet open={newList !== null} onClose={() => setNewList(null)} title="New list">
        <Field label="Name">
          <input className="input" value={newList ?? ''} onChange={(e) => setNewList(e.target.value)} placeholder="e.g. Christmas" />
        </Field>
        <button
          className="btn block"
          disabled={!newList?.trim()}
          onClick={async () => {
            const id = uuid();
            await send('entity.upsert', { entity: 'lists', id, fields: { name: newList!.trim() } }, 0);
            setListId(id);
            setNewList(null);
          }}
        >
          Create
        </button>
      </Sheet>
    </>
  );
}

function ItemSheet({ item, onClose }: { item: ListItem | null; onClose: () => void }) {
  const retailers = useRetailers();
  const [f, setF] = useState<ListItem | null>(item);
  useEffect(() => {
    setF(item);
  }, [item]);
  if (!item || !f) return null;
  const save = async () => {
    await send('entity.upsert', { entity: 'listItems', id: item.id, fields: { text: f.text, quantity: f.quantity, retailerId: f.retailerId, aisle: f.aisle || null, notes: f.notes || null }, base: { text: item.text, quantity: item.quantity } }, 0);
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title="Edit item">
      <Field label="Item">
        <input className="input" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} />
      </Field>
      <div className="row between">
        <span>Quantity</span>
        <Stepper value={f.quantity} onChange={(v) => setF({ ...f, quantity: Math.max(1, v) })} min={1} label="Quantity" />
      </div>
      <div className="grid2">
        <Field label="Shop">
          <select className="input" value={f.retailerId ?? ''} onChange={(e) => setF({ ...f, retailerId: e.target.value || null })}>
            <option value="">Any</option>
            {retailers.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Aisle">
          <input className="input" value={f.aisle ?? ''} onChange={(e) => setF({ ...f, aisle: e.target.value })} />
        </Field>
      </div>
      <Field label="Note">
        <input className="input" value={f.notes ?? ''} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="e.g. the big bag" />
      </Field>
      <div className="grid2">
        <button className="btn secondary" onClick={() => (void send('entity.delete', { entity: 'listItems', id: item.id }), onClose())}>
          Remove
        </button>
        <button className="btn" onClick={save}>
          Save
        </button>
      </div>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Trip: at the shop, then put away                                     */
/* ------------------------------------------------------------------ */

interface ReviewLine extends TripLine {
  ticked: boolean;
  unitPrice: string;
}

export function Trip() {
  const { id } = useParams();
  const view = useView();
  const nav = useNavigate();
  const retailers = useRetailers();
  const locations = useLocations();
  const [ask, node] = useConfirm();
  const trip = view.trips.get(id!);
  const [extra, setExtra] = useState('');
  const [review, setReview] = useState<ReviewLine[] | null>(null);
  const [total, setTotal] = useState('');
  const [busy, setBusy] = useState(false);
  const items = useMemo(() => rows(view, 'listItems').filter((i) => (!trip?.listId || i.listId === trip.listId) && (i.state === 'needed' || i.state === 'in_trolley')), [view.listItems, trip?.listId]);
  if (!trip) return <><TopBar title="Shopping trip" back="/shopping" /><div className="page"><Empty icon="cart" title="Trip not found" /></div></>;
  if (trip.state !== 'open') {
    return (
      <>
        <TopBar title="Shopping trip" back="/shopping" />
        <div className="page">
          <Empty icon="check" title={trip.state === 'completed' ? 'All put away' : 'Trip cancelled'}>
            <Link className="btn sm" to="/shopping">
              Back to the list
            </Link>
          </Empty>
        </div>
      </>
    );
  }
  const shop = retailers.find((r) => r.id === trip.retailerId);
  const here = items.filter((i) => !i.retailerId || i.retailerId === trip.retailerId);
  const elsewhere = items.filter((i) => i.retailerId && i.retailerId !== trip.retailerId);
  const inTrolley = items.filter((i) => i.state === 'in_trolley').length;
  const toggle = (i: ListItem) => send('entity.upsert', { entity: 'listItems', id: i.id, fields: { state: i.state === 'in_trolley' ? 'needed' : 'in_trolley' } }, 0);

  const startReview = () => {
    const lines: ReviewLine[] = items.map((i) => {
      const p = i.productId ? view.products.get(i.productId) : null;
      return {
        id: uuid(),
        listItemId: i.id,
        productId: i.productId,
        name: i.text,
        outcome: i.state === 'in_trolley' ? 'purchased' : 'not_bought',
        retailerId: trip.retailerId,
        quantity: i.quantity,
        price: null,
        priceConfidence: 'unknown',
        discount: null,
        locationId: p?.defaultLocationId ?? null,
        printedExpiry: null,
        isFood: p?.isFood ?? true,
        ticked: i.state === 'in_trolley',
        unitPrice: '',
      };
    });
    setReview(lines);
  };

  if (review) {
    const bought = review.filter((l) => l.outcome === 'purchased');
    const missingLoc = bought.filter((l) => l.isFood && !l.locationId);
    const upd = (lid: string, patch: Partial<ReviewLine>) => setReview(review.map((l) => (l.id === lid ? { ...l, ...patch } : l)));
    const finish = async () => {
      if (missingLoc.length) return notify(`Choose where ${missingLoc[0].name} is going`, 'error');
      setBusy(true);
      const lines: TripLine[] = review.map(({ ticked: _t, unitPrice, ...l }) => {
        const price = unitPrice.trim() ? Math.round(Number(unitPrice) * l.quantity * 100) / 100 : null;
        return { ...l, price, priceConfidence: price === null ? 'unknown' : 'confirmed' };
      });
      const r = await send('trip.complete', { tripId: trip.id, retailerId: trip.retailerId, purchasedOn: todayISO(), lines, totalPaid: total.trim() ? Number(total) : null }, 8000);
      setBusy(false);
      if (r && !r.ok) return notify(r.error ?? 'Could not finish', 'error');
      notify(r ? 'All put away' : "Saved. It'll sync when you're back online.");
      nav('/shopping', { replace: true });
    };
    return (
      <>
        <TopBar title="Put it away" back={false} actions={<button className="btn ghost sm" onClick={() => setReview(null)}>Back</button>} />
        <div className="page">
          <p className="small soft">Check what you bought and where it's going. Prices are optional, but they feed the budget and price comparisons.</p>
          {review.map((l) => (
            <div key={l.id} className={`card stack ${l.outcome === 'not_bought' ? 'flat' : ''}`} style={l.outcome === 'not_bought' ? { opacity: 0.7 } : undefined}>
              <div className="row">
                <button className={`tickbox ${l.outcome === 'purchased' ? 'on' : ''}`} aria-label={l.outcome === 'purchased' ? `Mark ${l.name} as not bought` : `Mark ${l.name} as bought`} onClick={() => upd(l.id, { outcome: l.outcome === 'purchased' ? 'not_bought' : 'purchased' })}>
                  {l.outcome === 'purchased' && <Icon name="check" size={16} />}
                </button>
                <span className="grow strong">{l.name}</span>
                {l.outcome === 'purchased' && <Stepper value={l.quantity} onChange={(v) => upd(l.id, { quantity: Math.max(1, v) })} min={1} label={`${l.name} quantity`} />}
              </div>
              {l.outcome === 'not_bought' ? (
                <p className="tiny soft">Stays on the list.</p>
              ) : (
                <>
                  <div className="row wrap">
                    {locations.map((loc) => (
                      <button key={loc.id} className={`chip ${l.locationId === loc.id ? 'on' : ''}`} onClick={() => upd(l.id, { locationId: loc.id })}>
                        {loc.name}
                      </button>
                    ))}
                  </div>
                  <div className="grid2">
                    <input className="input" inputMode="decimal" placeholder="£ each (optional)" aria-label={`${l.name} price each`} value={l.unitPrice} onChange={(e) => upd(l.id, { unitPrice: e.target.value.replace(/[^\d.]/g, '') })} />
                    <label className="check small">
                      <input type="checkbox" checked={l.isFood} onChange={(e) => upd(l.id, { isFood: e.target.checked })} />
                      Food
                    </label>
                  </div>
                </>
              )}
            </div>
          ))}
          <AdHocLine onAdd={(name) => setReview([...review, { id: uuid(), listItemId: null, productId: rows(view, 'products').find((p) => p.name.toLowerCase() === name.toLowerCase())?.id ?? null, name, outcome: 'purchased', retailerId: trip.retailerId, quantity: 1, price: null, priceConfidence: 'unknown', discount: null, locationId: null, printedExpiry: null, isFood: true, ticked: true, unitPrice: '' }])} />
          <Field label="Total paid (optional)">
            <input className="input" inputMode="decimal" placeholder="£" value={total} onChange={(e) => setTotal(e.target.value.replace(/[^\d.]/g, ''))} />
          </Field>
          <button className="btn block" disabled={busy || bought.length + review.length === 0} onClick={finish}>
            {busy ? 'Saving…' : `Put away ${bought.length} item${bought.length === 1 ? '' : 's'}`}
          </button>
          <p className="tiny soft center">Got a receipt? You can add it afterwards from Receipts to fill in prices.</p>
        </div>
      </>
    );
  }

  return (
    <>
      <TopBar title={shop ? `At ${shop.name}` : 'Shopping'} back="/shopping" />
      <div className="page">
        <div className="list">
          {here.map((i) => (
            <button key={i.id} className="item" onClick={() => toggle(i)} aria-pressed={i.state === 'in_trolley'}>
              <span className={`tickbox ${i.state === 'in_trolley' ? 'on' : ''}`}>{i.state === 'in_trolley' && <Icon name="check" size={16} />}</span>
              <span className="grow strong" style={{ textDecoration: i.state === 'in_trolley' ? 'line-through' : undefined, opacity: i.state === 'in_trolley' ? 0.6 : 1 }}>
                {i.quantity !== 1 ? `${i.quantity} × ` : ''}
                {i.text}
              </span>
              {i.aisle && <span className="tiny soft">{i.aisle}</span>}
            </button>
          ))}
          {here.length === 0 && <p className="soft small" style={{ padding: 16 }}>Nothing on the list for this shop.</p>}
        </div>
        {elsewhere.length > 0 && (
          <>
            <div className="section-title">
              <h2>Usually bought elsewhere</h2>
            </div>
            <div className="list">
              {elsewhere.map((i) => (
                <button key={i.id} className="item" onClick={() => toggle(i)} aria-pressed={i.state === 'in_trolley'}>
                  <span className={`tickbox ${i.state === 'in_trolley' ? 'on' : ''}`}>{i.state === 'in_trolley' && <Icon name="check" size={16} />}</span>
                  <span className="grow">{i.text}</span>
                  <span className="tiny soft">{retailers.find((r) => r.id === i.retailerId)?.name}</span>
                </button>
              ))}
            </div>
          </>
        )}
        <AdHocLine
          label="Picked up something else?"
          onAdd={(name) => {
            void addToShoppingList(name, { listId: trip.listId }).then(() => {
              const it = rows(view, 'listItems').find((x) => x.text === name && x.state === 'needed');
              if (it) void send('entity.upsert', { entity: 'listItems', id: it.id, fields: { state: 'in_trolley' } }, 0);
            });
            setExtra('');
          }}
          value={extra}
        />
        <button className="btn block" onClick={startReview}>
          Done shopping ({inTrolley} in the trolley)
        </button>
        <button
          className="btn ghost"
          onClick={async () => {
            if (await ask('Cancel this trip?', { body: <p>Items stay on the list as they are.</p>, ok: 'Cancel trip' })) {
              await send('trip.cancel', { tripId: trip.id }, 0);
              nav('/shopping', { replace: true });
            }
          }}
        >
          Cancel trip
        </button>
      </div>
      {node}
    </>
  );
}

function AdHocLine({ onAdd, label = 'Add something else you bought', value }: { onAdd: (name: string) => void; label?: string; value?: string }) {
  const [t, setT] = useState(value ?? '');
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        if (t.trim()) onAdd(t.trim());
        setT('');
      }}
    >
      <input className="input grow" placeholder={label} aria-label={label} value={t} onChange={(e) => setT(e.target.value)} />
      <button className="icon-btn filled" aria-label="Add" disabled={!t.trim()}>
        <Icon name="plus" />
      </button>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Receipts                                                             */
/* ------------------------------------------------------------------ */

const STATUS: Record<string, [string, string]> = {
  uploaded: ['Waiting', ''],
  processing: ['Reading…', ''],
  needs_review: ['Check items', 'warn'],
  confirmed: ['Done', 'ok'],
  failed: ["Couldn't read", 'bad'],
  discarded: ['Discarded', ''],
};

export function Receipts() {
  const view = useView();
  const nav = useNavigate();
  const retailers = useRetailers();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState(false);
  const [paste, setPaste] = useState(false);
  const [text, setText] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const receipts = useMemo(() => rows(view, 'receipts').filter((r) => r.status !== 'discarded').sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [view.receipts]);

  const upload = async (f: File) => {
    setBusy(true);
    try {
      const form = new FormData();
      form.append('file', f);
      const r = await api<{ receiptId: string }>('/api/receipts', { form });
      await requestSync();
      nav(`/shopping/receipts/${r.receiptId}`);
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const submitText = async () => {
    setBusy(true);
    try {
      const r = await api<{ receiptId: string }>('/api/receipts/text', { body: { text } });
      await requestSync();
      nav(`/shopping/receipts/${r.receiptId}`);
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <TopBar title="Receipts" back="/shopping" />
      <div className="page">
        <input ref={file} type="file" accept="image/*,application/pdf" capture="environment" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
        <button className={`btn block ${params.get('upload') ? 'accent' : ''}`} disabled={busy} onClick={() => file.current?.click()}>
          <Icon name="camera" /> {busy ? 'Uploading…' : 'Photograph a receipt'}
        </button>
        <button className="btn secondary block" onClick={() => setPaste(true)}>
          Paste receipt text
        </button>
        <p className="tiny soft">Photos are read by your Paperless-ngx server. Nothing goes into stock until you check it.</p>
        {receipts.length === 0 ? (
          <Empty icon="receipt" title="No receipts yet" />
        ) : (
          <div className="list">
            {receipts.map((r) => {
              const [label, tone] = STATUS[r.status] ?? [r.status, ''];
              return (
                <Link key={r.id} to={`/shopping/receipts/${r.id}`} className="item">
                  <div className="thumb">
                    <Icon name="receipt" />
                  </div>
                  <div className="grow">
                    <div className="strong">{retailers.find((x) => x.id === r.retailerId)?.name ?? 'Receipt'}</div>
                    <div className="tiny soft">
                      {r.purchasedOn ? shortDate(r.purchasedOn) : shortDate(r.createdAt.slice(0, 10))}
                      {r.total !== null ? ` · ${formatMoney(Number(r.total))}` : ''}
                    </div>
                  </div>
                  <span className={`badge ${tone}`}>{label}</span>
                </Link>
              );
            })}
          </div>
        )}
      </div>
      <Sheet open={paste} onClose={() => setPaste(false)} title="Paste receipt text">
        <textarea className="input" style={{ minHeight: 240 }} value={text} onChange={(e) => setText(e.target.value)} placeholder={'ALDI\nMILK 4 PINTS 1.45\n...'} aria-label="Receipt text" />
        <button className="btn block" disabled={busy || text.trim().length < 5} onClick={submitText}>
          Read it
        </button>
      </Sheet>
    </>
  );
}

export function ReceiptReview() {
  const { id } = useParams();
  const view = useView();
  const nav = useNavigate();
  const retailers = useRetailers();
  const locations = useLocations();
  const receipt = view.receipts.get(id!);
  const [lines, setLines] = useState<ReceiptLine[] | null>(null);
  const [retailerId, setRetailerId] = useState('');
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [ask, node] = useConfirm();
  const products = useMemo(() => rows(view, 'products').sort((a, b) => a.name.localeCompare(b.name)), [view.products]);

  useEffect(() => {
    if (receipt && lines === null && receipt.status === 'needs_review') {
      setLines(receipt.lines);
      setRetailerId(receipt.retailerId ?? '');
      setDate(receipt.purchasedOn ?? todayISO());
    }
  }, [receipt, lines]);
  useEffect(() => {
    if (receipt && (receipt.status === 'uploaded' || receipt.status === 'processing')) {
      const t = setInterval(() => void requestSync(), 4000);
      return () => clearInterval(t);
    }
  }, [receipt?.status]);

  if (!receipt) return <><TopBar title="Receipt" back="/shopping/receipts" /><div className="page"><Empty icon="receipt" title="Receipt not found" /></div></>;
  const retry = async () => {
    try {
      await api(`/api/receipts/${receipt.id}/retry`, { method: 'POST' });
      await requestSync();
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };

  if (receipt.status === 'uploaded' || receipt.status === 'processing') {
    return (
      <>
        <TopBar title="Reading receipt" back="/shopping/receipts" />
        <div className="page">
          <Empty icon="receipt" title="Reading your receipt…">
            Paperless is working on it. This usually takes under a minute. You can leave this screen.
          </Empty>
        </div>
      </>
    );
  }
  if (receipt.status === 'failed') {
    return (
      <>
        <TopBar title="Receipt" back="/shopping/receipts" />
        <div className="page">
          <div className="card bad stack">
            <p className="strong">Couldn't read this receipt</p>
            <p className="small">{receipt.error}</p>
          </div>
          <button className="btn" onClick={retry}>
            Try again
          </button>
          <button className="btn ghost" onClick={() => (void send('receipt.discard', { receiptId: receipt.id }), nav('/shopping/receipts'))}>
            Discard
          </button>
        </div>
      </>
    );
  }
  if (receipt.status === 'confirmed' || receipt.status === 'discarded') {
    return (
      <>
        <TopBar title="Receipt" back="/shopping/receipts" />
        <div className="page">
          <p className="card ok">{receipt.status === 'confirmed' ? 'This receipt has been put away.' : 'Discarded.'}</p>
          <div className="list">
            {receipt.lines.filter((l) => l.include).map((l) => (
              <div key={l.id} className="item">
                <span className="grow">{l.name}</span>
                <span>{l.price !== null ? formatMoney(l.price - (l.discount ?? 0)) : '—'}</span>
              </div>
            ))}
          </div>
        </div>
      </>
    );
  }
  if (!lines) return null;
  const upd = (lid: string, patch: Partial<ReceiptLine>) => setLines(lines.map((l) => (l.id === lid ? { ...l, ...patch } : l)));
  const included = lines.filter((l) => l.include);
  const sum = included.reduce((a, l) => a + (l.price ?? 0) - (l.discount ?? 0), 0);
  const mismatch = receipt.total !== null && Math.abs(Number(receipt.total) - sum) > 0.02;
  const missingLoc = included.filter((l) => l.isFood && !l.locationId && !(l.productId && view.products.get(l.productId)?.defaultLocationId));

  const confirm = async () => {
    if (!retailerId) return notify('Choose the shop', 'error');
    if (missingLoc.length) return notify(`Choose where ${missingLoc[0].name} is going`, 'error');
    if (mismatch && !(await ask('The items don’t add up to the total', { body: <p className="small">Items add up to {formatMoney(sum)} but the receipt total is {formatMoney(Number(receipt.total))}. Save anyway?</p>, ok: 'Save anyway' }))) return;
    setBusy(true);
    const r = await send('receipt.confirm', { receiptId: receipt.id, tripId: uuid(), retailerId, purchasedOn: date, lines, total: receipt.total === null ? null : Number(receipt.total) }, 8000);
    setBusy(false);
    if (r && !r.ok) return notify(r.error ?? 'Could not save', 'error');
    notify('Receipt put away');
    nav('/shopping/receipts', { replace: true });
  };

  return (
    <>
      <TopBar title="Check receipt" back="/shopping/receipts" />
      <div className="page">
        <div className="grid2">
          <Field label="Shop">
            <select className="input" value={retailerId} onChange={(e) => setRetailerId(e.target.value)}>
              <option value="">Choose…</option>
              {retailers.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Date">
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <div className={`card ${mismatch ? 'warn' : 'tint'} row between small`}>
          <span>
            {included.length} items · {formatMoney(sum)}
          </span>
          {receipt.total !== null && <span>Receipt total {formatMoney(Number(receipt.total))}</span>}
        </div>
        {lines.map((l) => (
          <div key={l.id} className="card stack" style={!l.include ? { opacity: 0.55 } : undefined}>
            <div className="row">
              <input type="checkbox" checked={l.include} onChange={(e) => upd(l.id, { include: e.target.checked })} aria-label={`Include ${l.name}`} style={{ width: 22, height: 22, accentColor: 'var(--primary)' }} />
              <input className="input grow" value={l.name} onChange={(e) => upd(l.id, { name: e.target.value })} aria-label="Item name" />
            </div>
            <p className="tiny soft">
              On receipt: “{l.raw}”{l.ocrUncertain ? ' · hard to read, please check' : ''}
              {l.promotion ? ` · ${l.promotion}` : ''}
            </p>
            {l.include && (
              <>
                <div className="grid2">
                  <Field label="Qty">
                    <input className="input" inputMode="decimal" value={l.quantity} onChange={(e) => upd(l.id, { quantity: Number(e.target.value) || 1 })} />
                  </Field>
                  <Field label="Price £">
                    <input className="input" inputMode="decimal" value={l.price ?? ''} onChange={(e) => upd(l.id, { price: e.target.value ? Number(e.target.value) : null })} />
                  </Field>
                </div>
                {l.discount ? <p className="small">Discount −{formatMoney(l.discount)}</p> : null}
                <Field label={l.productId ? `Matched${l.matchConfidence < 0.8 ? ' (check)' : ''}` : 'Match to an item you have'}>
                  <select className="input" value={l.productId ?? ''} onChange={(e) => upd(l.id, { productId: e.target.value || null, matchConfidence: 1 })}>
                    <option value="">New item: {l.name}</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="row wrap">
                  {locations.map((loc) => (
                    <button key={loc.id} className={`chip ${l.locationId === loc.id ? 'on' : ''}`} onClick={() => upd(l.id, { locationId: loc.id })}>
                      {loc.name}
                    </button>
                  ))}
                  <label className="check small">
                    <input type="checkbox" checked={l.isFood} onChange={(e) => upd(l.id, { isFood: e.target.checked })} /> Food
                  </label>
                </div>
              </>
            )}
          </div>
        ))}
        <button className="btn block" disabled={busy} onClick={confirm}>
          {busy ? 'Saving…' : `Put away ${included.length} items`}
        </button>
        <div className="grid2">
          <button className="btn ghost" onClick={() => send('receipt.update', { receiptId: receipt.id, retailerId: retailerId || null, purchasedOn: date || null, lines }, 0).then(() => notify('Saved for later'))}>
            Save for later
          </button>
          <button className="btn ghost" onClick={async () => (await ask('Discard this receipt?', { ok: 'Discard', danger: true })) && (void send('receipt.discard', { receiptId: receipt.id }), nav('/shopping/receipts'))}>
            Discard
          </button>
        </div>
      </div>
      {node}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Prices and budget                                                    */
/* ------------------------------------------------------------------ */

export function Prices() {
  const view = useView();
  const retailers = useRetailers();
  const [q, setQ] = useState('');
  const data = useMemo(() => {
    const byProduct = new Map<string, ReturnType<typeof rows<'prices'>>>();
    for (const p of rows(view, 'prices')) byProduct.set(p.productId, [...(byProduct.get(p.productId) ?? []), p]);
    return [...byProduct.entries()]
      .map(([pid, obs]) => ({ product: view.products.get(pid), cmp: comparePrices(obs) }))
      .filter((x) => x.product && (!q || x.product.name.toLowerCase().includes(q.toLowerCase())))
      .sort((a, b) => a.product!.name.localeCompare(b.product!.name));
  }, [view.prices, view.products, q]);
  const name = (id: string) => retailers.find((r) => r.id === id)?.name ?? 'Shop';
  return (
    <>
      <TopBar title="Prices" back="/shopping" />
      <div className="page">
        <p className="small soft">From your own receipts and trips. Mise doesn't fetch live supermarket prices.</p>
        <div className="search">
          <Icon name="search" size={20} />
          <input className="input" type="search" placeholder="Search items" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search prices" />
        </div>
        {data.length === 0 && <Empty icon="tag" title="No prices yet">Add prices when you put shopping away, or confirm a receipt.</Empty>}
        {data.map(({ product, cmp }) => (
          <div key={product!.id} className="card stack">
            <Link to={`/stock/product/${product!.id}`} className="strong" style={{ color: 'inherit' }}>
              {product!.name}
            </Link>
            {cmp.map((c, i) => (
              <div key={c.retailerId} className="row between small">
                <span>
                  {i === 0 && cmp.length > 1 && <span className="badge ok" style={{ marginRight: 6 }}>Cheapest</span>}
                  {name(c.retailerId)}
                  <span className="soft"> · {shortDate(c.latest.observedOn)}{c.ageDays > 60 ? ', old' : ''}</span>
                </span>
                <span className="strong">
                  {formatMoney(c.latest.paid / Math.max(1, c.latest.quantity))}
                  {c.latest.unitPrice ? <span className="tiny soft"> ({formatUnitPrice({ value: c.latest.unitPrice, unit: c.latest.unitPriceUnit ?? '' })})</span> : null}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}

export function Budget() {
  const view = useView();
  const retailers = useRetailers();
  const [month, setMonth] = useState(todayISO().slice(0, 7));
  const budgetRow = rows(view, 'budgets').find((b) => b.month === month);
  const [amount, setAmount] = useState<string | null>(null);
  const s = useMemo(() => budgetSummary(month, rows(view, 'prices'), budgetRow ? Number(budgetRow.amount) : null), [view.prices, budgetRow, month]);
  const shift = (n: number) => {
    const [y, m] = month.split('-').map(Number);
    const d = new Date(y, m - 1 + n, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
    setAmount(null);
  };
  const save = async () => {
    const v = Number(amount);
    if (!Number.isFinite(v) || v < 0) return;
    await send('entity.upsert', { entity: 'budgets', id: budgetRow?.id ?? uuid(), fields: { month, amount: v } }, 0);
    setAmount(null);
  };
  const pct = s.budget ? Math.min(100, (s.spent / s.budget) * 100) : 0;
  const maxWeek = Math.max(1, ...s.byWeek.map((w) => w.amount));
  return (
    <>
      <TopBar title="Food budget" back="/shopping" />
      <div className="page">
        <div className="row between">
          <button className="icon-btn" aria-label="Previous month" onClick={() => shift(-1)}>
            <Icon name="back" />
          </button>
          <h2>{new Date(`${month}-01T12:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h2>
          <button className="icon-btn" aria-label="Next month" onClick={() => shift(1)}>
            <Icon name="chevron" />
          </button>
        </div>
        <div className="card stack lg">
          <div className="row between">
            <div>
              <div className="small soft">Spent on food</div>
              <div style={{ fontSize: 30, fontFamily: 'var(--font-head)', fontWeight: 700 }}>{formatMoney(s.spent)}</div>
            </div>
            {s.budget !== null && (
              <div style={{ textAlign: 'right' }}>
                <div className="small soft">{(s.remaining ?? 0) < 0 ? 'Over by' : 'Left'}</div>
                <div className="strong" style={{ fontSize: 20, color: (s.remaining ?? 0) < 0 ? 'var(--bad)' : undefined }}>
                  {formatMoney(Math.abs(s.remaining ?? 0))}
                </div>
              </div>
            )}
          </div>
          {s.budget !== null && (
            <div className={`progress ${pct >= 100 ? 'over' : ''}`} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
              <div style={{ width: `${pct}%` }} />
            </div>
          )}
          {s.estimated > 0 && <p className="tiny soft">Includes {formatMoney(s.estimated)} of estimated prices.</p>}
          {s.forecast !== null && <p className="small">At this rate you'll spend about {formatMoney(s.forecast)} this month.</p>}
          {amount === null ? (
            <button className="btn secondary sm" onClick={() => setAmount(s.budget !== null ? String(s.budget) : '')}>
              {s.budget !== null ? `Budget ${formatMoney(s.budget)} · change` : 'Set a monthly budget'}
            </button>
          ) : (
            <div className="row">
              <input className="input grow" inputMode="decimal" placeholder="£" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Monthly budget" autoFocus />
              <button className="btn" onClick={save}>
                Save
              </button>
            </div>
          )}
        </div>
        {s.byWeek.length > 0 && (
          <section className="stack">
            <h2>By week</h2>
            <div className="card stack">
              {s.byWeek.map((w) => (
                <div key={w.weekStart} className="row small">
                  <span style={{ width: 70 }} className="soft">
                    {shortDate(w.weekStart).replace(/^\w+ /, '')}
                  </span>
                  <div className="grow progress" style={{ height: 14 }}>
                    <div style={{ width: `${(w.amount / maxWeek) * 100}%` }} />
                  </div>
                  <span style={{ width: 64, textAlign: 'right' }} className="strong">
                    {formatMoney(w.amount)}
                  </span>
                </div>
              ))}
            </div>
          </section>
        )}
        {s.byRetailer.length > 0 && (
          <section className="stack">
            <h2>By shop</h2>
            <div className="list">
              {s.byRetailer.map((r) => (
                <div key={r.retailerId} className="item">
                  <span className="grow">{retailers.find((x) => x.id === r.retailerId)?.name ?? 'Shop'}</span>
                  <span className="strong">{formatMoney(r.amount)}</span>
                </div>
              ))}
            </div>
          </section>
        )}
        <p className="tiny soft">Only food and drink count. Things like toilet roll and cleaning products are left out.</p>
      </div>
    </>
  );
}
