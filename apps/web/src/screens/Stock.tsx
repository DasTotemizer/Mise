import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  comparePrices,
  describeExpiry,
  effectiveExpiry,
  expiryStatus,
  formatMoney,
  formatQty,
  formatUnitPrice,
  notesForBatch,
  notesForMove,
  pluralUnit,
  todayISO,
  type Product,
  type StockBatch,
  type StorageLocation,
  type SafetyNote,
} from '@mise/shared';
import { Icon, locationIcon } from '../components/icons';
import { Empty, Field, Seg, Sheet, Stepper, Thumb, TopBar, useConfirm, useDebounced } from '../components/ui';
import { Scanner } from '../components/Scanner';
import { blankProduct, cleanProductFields, ProductForm, type ProductFields } from '../components/ProductForm';
import { batchLabel, productImage, shortDate, timeAgo, useLocations, useMembers, useRetailers, useStock } from '../lib/derived';
import { addToShoppingList, createProduct } from '../lib/actions';
import { api, errorText } from '../lib/api';
import { uuid } from '../lib/ids';
import { notify, rows, send, useMe, useView } from '../lib/store';

/* ------------------------------------------------------------------ */
/* Stock list                                                           */
/* ------------------------------------------------------------------ */

type Filter = 'all' | 'expiring' | 'low' | 'open' | 'frozen' | 'favourite';

export function StockList() {
  const [params, setParams] = useSearchParams();
  const loc = params.get('loc');
  const filter = (params.get('f') as Filter) ?? 'all';
  const [q, setQ] = useState('');
  const dq = useDebounced(q.trim().toLowerCase(), 120);
  const stock = useStock();
  const locations = useLocations();
  const view = useView();
  const today = todayISO();
  const setParam = (k: string, v: string | null) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v);
    else n.delete(k);
    setParams(n, { replace: true });
  };

  const list = useMemo(() => {
    return stock
      .map((s) => {
        const batches = loc ? s.batches.filter((b) => b.locationId === loc) : s.batches;
        const total = batches.reduce((a, b) => a + b.quantity, 0);
        return { ...s, batches, total };
      })
      .filter((s) => {
        if (dq && !`${s.product.name} ${s.product.brand ?? ''}`.toLowerCase().includes(dq)) return false;
        if (filter === 'low') return s.lowStock;
        if (filter === 'favourite' && !s.product.favourite) return false;
        if (s.total <= 0) return filter === 'favourite' && !loc;
        if (filter === 'expiring') return s.batches.some((b) => ['expired', 'today', 'soon'].includes(expiryStatus(effectiveExpiry(b).date, today, 3)));
        if (filter === 'open') return s.batches.some((b) => b.openedAt);
        if (filter === 'frozen') return s.batches.some((b) => b.frozenAt && !b.defrostedAt);
        return true;
      })
      .sort((a, b) => a.product.name.localeCompare(b.product.name));
  }, [stock, loc, dq, filter, today]);

  const recent = useMemo(
    () =>
      rows(view, 'movements')
        .filter((m) => m.reason !== 'undo' && !m.undoneById && m.reason !== 'moved_in')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 6),
    [view.movements],
  );
  const portions = rows(view, 'portions').filter((p) => p.state === 'fridge' || p.state === 'frozen' || p.state === 'defrosting').length;
  const current = locations.find((l) => l.id === loc);

  return (
    <>
      <TopBar
        title={current?.name ?? 'Stock'}
        back={!!current}
        actions={
          <Link className="icon-btn filled" to={`/stock/add${loc ? `?loc=${loc}` : ''}`} aria-label="Add stock">
            <Icon name="plus" />
          </Link>
        }
      />
      <div className="page">
        <div className="search">
          <Icon name="search" size={20} />
          <input className="input" type="search" placeholder="Search your food" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search stock" />
        </div>
        <div className="chips" aria-label="Location">
          <button className={`chip ${!loc ? 'on' : ''}`} onClick={() => setParam('loc', null)}>
            Everywhere
          </button>
          {locations.map((l) => (
            <button key={l.id} className={`chip ${loc === l.id ? 'on' : ''}`} onClick={() => setParam('loc', l.id)}>
              <Icon name={locationIcon(l.kind)} size={16} />
              {l.name}
            </button>
          ))}
        </div>
        <div className="chips" aria-label="Filter">
          {(
            [
              ['all', 'All'],
              ['expiring', 'Use soon'],
              ['low', 'Running low'],
              ['open', 'Open'],
              ['frozen', 'Frozen'],
              ['favourite', 'Favourites'],
            ] as [Filter, string][]
          ).map(([v, l]) => (
            <button key={v} className={`chip ${filter === v ? 'on' : ''}`} onClick={() => setParam('f', v === 'all' ? null : v)}>
              {l}
            </button>
          ))}
        </div>

        {portions > 0 && !loc && (
          <Link to="/stock/portions" className="card tint row" style={{ textDecoration: 'none', color: 'inherit' }}>
            <Icon name="pot" />
            <span className="grow strong">
              {portions} cooked portion{portions === 1 ? '' : 's'}
            </span>
            <Icon name="chevron" size={18} />
          </Link>
        )}

        {list.length === 0 ? (
          <Empty icon="box" title={dq ? 'Nothing matches' : 'Nothing here yet'}>
            {dq ? (
              <button className="btn secondary sm" onClick={() => addToShoppingList(q)}>
                Add “{q}” to the shopping list
              </button>
            ) : (
              <Link className="btn sm" to={`/stock/add${loc ? `?loc=${loc}` : ''}`}>
                Add stock
              </Link>
            )}
          </Empty>
        ) : (
          <div className="list">
            {list.map((s) => (
              <StockRow key={s.product.id} product={s.product} total={s.total} batches={s.batches} locations={locations} showLoc={!loc} />
            ))}
          </div>
        )}

        {!loc && recent.length > 0 && (
          <>
            <div className="section-title">
              <h2>Recently changed</h2>
            </div>
            <div className="list">
              {recent.map((m) => (
                <RecentRow key={m.id} m={m} />
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

function StockRow({ product, total, batches, locations, showLoc }: { product: Product; total: number; batches: StockBatch[]; locations: StorageLocation[]; showLoc: boolean }) {
  const soon = batches.map((b) => effectiveExpiry(b)).filter((e) => e.date).sort((a, b) => a.date!.localeCompare(b.date!))[0];
  const st = soon ? expiryStatus(soon.date, todayISO(), 3) : 'unknown';
  const locNames = [...new Set(batches.map((b) => locations.find((l) => l.id === b.locationId)?.name).filter(Boolean))];
  const open = batches.find((b) => b.openedAt && b.remainingPercent !== null);
  return (
    <Link className="item" to={`/stock/product/${product.id}`}>
      <Thumb src={productImage(product)} name={product.name} />
      <div className="grow">
        <div className="strong ellipsis">{product.name}</div>
        <div className="small soft ellipsis">
          {total > 0 ? `${formatQty(total)} ${pluralUnit(product.unit, total)}` : 'None in stock'}
          {open ? ` · open, ${open.remainingPercent}% left` : ''}
          {showLoc && locNames.length ? ` · ${locNames.join(', ')}` : ''}
        </div>
      </div>
      {soon && (st === 'expired' || st === 'today' || st === 'soon') && (
        <span className={`badge ${st === 'expired' && soon.kind !== 'best_before' ? 'bad' : 'warn'} ${soon.confidence === 'estimated' ? 'outline' : ''}`}>{st === 'expired' ? 'Past date' : shortDate(soon.date!).replace(/^\w+ /, '')}</span>
      )}
    </Link>
  );
}

function RecentRow({ m }: { m: { id: string; productId: string; delta: number; reason: string; userId: string; createdAt: string; pending?: boolean } }) {
  const view = useView();
  const members = useMembers();
  const p = view.products.get(m.productId);
  const who = members.find((x) => x.id === m.userId)?.displayName;
  const verbs: Record<string, string> = { added: 'Added', purchased: 'Bought', used: 'Used', cooked: 'Cooked with', discarded: 'Threw away', spoiled: 'Spoiled', moved_out: 'Moved', opened_split: 'Opened', count_correction: 'Counted' };
  const undo = async () => {
    const r = await send('stock.undo', { movementId: m.id });
    if (r && !r.ok) notify(r.error ?? 'Could not undo', 'error');
    else notify('Undone');
  };
  return (
    <div className="item">
      <div className="grow">
        <div className="ellipsis">
          <span className="strong">{verbs[m.reason] ?? m.reason}</span> {m.reason !== 'moved_out' && m.reason !== 'opened_split' ? `${formatQty(Math.abs(m.delta))} ` : ''}
          {p?.name ?? 'item'}
        </div>
        <div className="tiny soft">
          {who ? `${who}, ` : ''}
          {m.pending ? 'waiting to sync' : timeAgo(m.createdAt)}
        </div>
      </div>
      {!m.pending && (
        <button className="btn ghost sm" onClick={undo}>
          <Icon name="undo" size={18} /> Undo
        </button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Product detail                                                       */
/* ------------------------------------------------------------------ */

export function ProductDetail() {
  const { id } = useParams();
  const view = useView();
  const nav = useNavigate();
  const locations = useLocations();
  const retailers = useRetailers();
  const product = view.products.get(id!);
  const [editing, setEditing] = useState(false);
  const [ask, confirmNode] = useConfirm();
  const batches = useMemo(
    () =>
      rows(view, 'batches')
        .filter((b) => b.productId === id && b.quantity > 0)
        .sort((a, b) => (effectiveExpiry(a).date ?? '9999').localeCompare(effectiveExpiry(b).date ?? '9999')),
    [view.batches, id],
  );
  const prices = useMemo(() => comparePrices(rows(view, 'prices').filter((p) => p.productId === id)), [view.prices, id]);
  const history = useMemo(
    () =>
      rows(view, 'movements')
        .filter((m) => m.productId === id && m.reason !== 'moved_in')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 12),
    [view.movements, id],
  );
  if (!product || product.deleted) return <><TopBar title="Not found" back /><div className="page"><Empty icon="box" title="This item has been removed" /></div></>;
  const total = batches.reduce((a, b) => a + b.quantity, 0);
  const food = product.foodId ? view.foods.get(product.foodId) : null;

  const save = async (f: ProductFields) => {
    await send('entity.upsert', { entity: 'products', id: product.id, fields: cleanProductFields(f), base: { name: product.name } }, 0);
    setEditing(false);
  };
  const remove = async () => {
    if (total > 0) return notify('Use up or remove the stock first', 'error');
    if (!(await ask(`Delete ${product.name}?`, { body: <p>It disappears from your catalogue. Past prices stay in the budget history.</p>, ok: 'Delete', danger: true }))) return;
    const r = await send('entity.delete', { entity: 'products', id: product.id });
    if (r && !r.ok) return notify(r.error ?? 'Could not delete', 'error');
    nav('/stock', { replace: true });
  };

  return (
    <>
      <TopBar
        title={product.name}
        back
        actions={
          <button className="icon-btn" aria-label="Edit item" onClick={() => setEditing(true)}>
            <Icon name="edit" />
          </button>
        }
      />
      <div className="page">
        <div className="row">
          <Thumb src={productImage(product)} name={product.name} />
          <div className="grow">
            <div className="soft small">{[product.brand, product.packSize ? `${product.packSize}${product.packUnit ?? ''}` : null, food?.name].filter(Boolean).join(' · ') || ' '}</div>
            <div className="strong">{total > 0 ? `${formatQty(total)} ${pluralUnit(product.unit, total)} in stock` : 'None in stock'}</div>
          </div>
          <button className="btn secondary sm" onClick={() => addToShoppingList(product.name, { product })}>
            <Icon name="cart" size={18} /> Add to list
          </button>
        </div>
        {product.source === 'openfoodfacts' && <p className="tiny soft">Product details from Open Food Facts (ODbL). Images CC BY-SA.</p>}

        {batches.length === 0 ? (
          <div className="card tint stack">
            <p>None left.</p>
            <Link className="btn sm" to={`/stock/add?product=${product.id}`}>
              Add some
            </Link>
          </div>
        ) : (
          <div className="stack">
            {batches.map((b) => (
              <BatchCard key={b.id} batch={b} product={product} locations={locations} />
            ))}
            <Link className="btn secondary" to={`/stock/add?product=${product.id}`}>
              <Icon name="plus" size={18} /> Add more
            </Link>
          </div>
        )}

        {prices.length > 0 && (
          <>
            <div className="section-title">
              <h2>Prices you've paid</h2>
            </div>
            <div className="list">
              {prices.map((p) => (
                <div className="item" key={p.retailerId}>
                  <div className="grow">
                    <div className="strong">{retailers.find((r) => r.id === p.retailerId)?.name ?? 'Shop'}</div>
                    <div className="tiny soft">
                      {shortDate(p.latest.observedOn)} · {p.count} time{p.count === 1 ? '' : 's'}
                      {p.ageDays > 60 ? ' · may be out of date' : ''}
                      {p.latest.confidence === 'estimated' ? ' · estimated' : ''}
                    </div>
                  </div>
                  <div className="center">
                    <div className="strong">{formatMoney(p.latest.paid / Math.max(1, p.latest.quantity))}</div>
                    {p.latest.unitPrice && <div className="tiny soft">{formatUnitPrice({ value: p.latest.unitPrice, unit: p.latest.unitPriceUnit ?? '' })}</div>}
                  </div>
                </div>
              ))}
            </div>
          </>
        )}

        {history.length > 0 && (
          <>
            <div className="section-title">
              <h2>History</h2>
            </div>
            <div className="list">
              {history.map((m) => (
                <RecentRow key={m.id} m={m} />
              ))}
            </div>
          </>
        )}

        <button className="btn ghost" onClick={remove}>
          <Icon name="trash" size={18} /> Delete this item
        </button>
      </div>
      <Sheet open={editing} onClose={() => setEditing(false)} title="Edit item">
        <ProductForm initial={product} onSubmit={save} />
      </Sheet>
      {confirmNode}
    </>
  );
}

function BatchCard({ batch, product, locations }: { batch: StockBatch; product: Product; locations: StorageLocation[] }) {
  const [sheet, setSheet] = useState<null | 'use' | 'move' | 'count' | 'edit' | 'left' | 'bin'>(null);
  const view = useView();
  const loc = locations.find((l) => l.id === batch.locationId);
  const exp = effectiveExpiry(batch);
  const st = expiryStatus(exp.date, todayISO(), 3);
  const notes = notesForBatch({ ...batch, unit: product.unit });
  const food = product.foodId ? view.foods.get(product.foodId) : null;
  const staple = !!food?.isStaple;
  const label = batchLabel(batch);
  const close = () => setSheet(null);
  const use = async (n: number) => {
    const r = await send('stock.adjust', { batchId: batch.id, delta: -Math.min(n, batch.quantity), reason: 'used' });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
  };
  const open = async () => {
    const r = await send('stock.open', { batchId: batch.id, newBatchId: uuid() });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
  };

  return (
    <div className="card stack">
      <div className="row between">
        <div className="row">
          <Icon name={locationIcon(loc?.kind ?? 'other')} size={20} />
          <span className="strong">{loc?.name ?? 'Unknown place'}</span>
        </div>
        <span className="strong kbd-num">
          {formatQty(batch.quantity)} {pluralUnit(product.unit, batch.quantity)}
        </span>
      </div>
      <div className="row wrap">
        <span className={`badge ${st === 'expired' ? (exp.kind === 'best_before' ? 'warn' : 'bad') : st === 'today' || st === 'soon' ? 'warn' : ''} ${exp.confidence === 'estimated' ? 'outline' : ''}`}>{describeExpiry(exp)}</span>
        {label && <span className="badge">{label}</span>}
        {batch.purchasedAt && <span className="tiny soft">Bought {shortDate(batch.purchasedAt)}</span>}
      </div>
      {exp.confidence === 'estimated' && batch.estimateBasis && <p className="tiny soft">Estimated: {batch.estimateBasis}. Check the label.</p>}
      {(staple || (batch.openedAt && batch.remainingPercent !== null)) && batch.openedAt && (
        <div className="stack">
          <div className="row between small">
            <span>What's left</span>
            <span className="strong">{batch.remainingPercent ?? 100}%</span>
          </div>
          <div className="progress">
            <div style={{ width: `${batch.remainingPercent ?? 100}%` }} />
          </div>
        </div>
      )}
      {notes.map((n) => (
        <SafetyLine key={n.id} note={n} />
      ))}
      <div className="row wrap">
        <button className="btn sm" onClick={() => use(1)}>
          Use 1
        </button>
        {batch.quantity > 1 && (
          <button className="btn secondary sm" onClick={() => setSheet('use')}>
            Use some
          </button>
        )}
        {batch.openedAt && (staple || batch.remainingPercent !== null) ? (
          <button className="btn secondary sm" onClick={() => setSheet('left')}>
            Update what's left
          </button>
        ) : (
          !batch.openedAt && (
            <button className="btn secondary sm" onClick={open}>
              Open one
            </button>
          )
        )}
        <button className="btn secondary sm" onClick={() => setSheet('move')}>
          Move
        </button>
        <button className="btn ghost sm" onClick={() => setSheet('count')}>
          Count
        </button>
        <button className="btn ghost sm" onClick={() => setSheet('edit')}>
          Dates
        </button>
        <button className="btn ghost sm" onClick={() => setSheet('bin')}>
          Throw away
        </button>
      </div>

      <Sheet open={sheet === 'use'} onClose={close} title={`Use ${product.name}`}>
        <QtyPicker max={batch.quantity} unit={product.unit} confirm="Use" onDone={(n) => (void use(n), close())} />
      </Sheet>
      <Sheet open={sheet === 'bin'} onClose={close} title={`Throw away ${product.name}`}>
        <BinPicker batch={batch} unit={product.unit} onDone={close} />
      </Sheet>
      <Sheet open={sheet === 'count'} onClose={close} title="Count what's there">
        <CountPicker batch={batch} unit={product.unit} onDone={close} />
      </Sheet>
      <Sheet open={sheet === 'left'} onClose={close} title="How much is left?">
        <RemainingPicker batch={batch} onDone={close} />
      </Sheet>
      <Sheet open={sheet === 'move'} onClose={close} title={`Move ${product.name}`}>
        <MovePicker batch={batch} unit={product.unit} locations={locations} onDone={close} />
      </Sheet>
      <Sheet open={sheet === 'edit'} onClose={close} title="Dates">
        <DatesEditor batch={batch} onDone={close} />
      </Sheet>
    </div>
  );
}

export function SafetyLine({ note }: { note: SafetyNote }) {
  return (
    <p className={`small ${note.level === 'warning' ? 'card warn' : 'soft'}`} style={{ padding: note.level === 'warning' ? '10px 12px' : 0 }}>
      {note.text}{' '}
      <a href={note.source} target="_blank" rel="noreferrer">
        FSA guidance
      </a>
    </p>
  );
}

function QtyPicker({ max, unit, confirm, onDone }: { max: number; unit: string; confirm: string; onDone: (n: number) => void }) {
  const [n, setN] = useState(1);
  return (
    <>
      <div className="row between">
        <span>
          How many {pluralUnit(unit, 2)}? <span className="soft">({formatQty(max)} here)</span>
        </span>
        <Stepper value={n} onChange={(v) => setN(Math.min(max, Math.max(0.5, v)))} step={max % 1 ? 0.5 : 1} label="Quantity" />
      </div>
      <div className="grid2">
        <button className="btn secondary" onClick={() => onDone(max)}>
          All of it
        </button>
        <button className="btn" onClick={() => onDone(n)}>
          {confirm} {n}
        </button>
      </div>
    </>
  );
}

function BinPicker({ batch, unit, onDone }: { batch: StockBatch; unit: string; onDone: () => void }) {
  const [n, setN] = useState(batch.quantity);
  const [reason, setReason] = useState<'discarded' | 'spoiled'>('discarded');
  const go = async () => {
    const r = await send('stock.adjust', { batchId: batch.id, delta: -n, reason });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
    onDone();
  };
  return (
    <>
      <Seg
        value={reason}
        onChange={setReason}
        options={[
          ['discarded', 'Not needed'],
          ['spoiled', 'Went off'],
        ]}
        label="Reason"
      />
      <div className="row between">
        <span>How many {pluralUnit(unit, 2)}?</span>
        <Stepper value={n} onChange={(v) => setN(Math.min(batch.quantity, Math.max(0.5, v)))} label="Quantity" />
      </div>
      <button className="btn danger block" onClick={go}>
        Throw away {formatQty(n)}
      </button>
    </>
  );
}

function CountPicker({ batch, unit, onDone }: { batch: StockBatch; unit: string; onDone: () => void }) {
  const [n, setN] = useState(batch.quantity);
  const go = async () => {
    const r = await send('stock.count', { batchId: batch.id, quantity: n, seenQuantity: batch.quantity });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
    onDone();
  };
  return (
    <>
      <p className="soft small">Set the number you can actually see. Mise records the difference as a correction.</p>
      <div className="row between">
        <span>{pluralUnit(unit, 2)}</span>
        <Stepper value={n} onChange={setN} label="Counted quantity" />
      </div>
      <button className="btn block" onClick={go}>
        Save count
      </button>
    </>
  );
}

function RemainingPicker({ batch, onDone }: { batch: StockBatch; onDone: () => void }) {
  const [v, setV] = useState(batch.remainingPercent ?? 100);
  const go = async (pct: number) => {
    const r = await send('stock.setRemaining', { batchId: batch.id, remainingPercent: pct });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
    onDone();
  };
  return (
    <>
      <div className="row wrap">
        {[100, 75, 50, 25, 10].map((p) => (
          <button key={p} className={`chip ${v === p ? 'on' : ''}`} onClick={() => setV(p)}>
            {p === 100 ? 'Full' : p === 10 ? 'Nearly empty' : `${p}%`}
          </button>
        ))}
      </div>
      <input type="range" min={0} max={100} step={5} value={v} onChange={(e) => setV(Number(e.target.value))} aria-label="Percent left" style={{ width: '100%', accentColor: 'var(--sage)' }} />
      <div className="grid2">
        <button className="btn secondary" onClick={() => go(0)}>
          It's finished
        </button>
        <button className="btn" onClick={() => go(v)}>
          Save {v}%
        </button>
      </div>
    </>
  );
}

function MovePicker({ batch, unit, locations, onDone }: { batch: StockBatch; unit: string; locations: StorageLocation[]; onDone: () => void }) {
  const others = locations.filter((l) => l.id !== batch.locationId);
  const [to, setTo] = useState(others[0]?.id ?? '');
  const [n, setN] = useState(batch.quantity);
  const [ack, setAck] = useState(false);
  const from = locations.find((l) => l.id === batch.locationId);
  const dest = locations.find((l) => l.id === to);
  const notes = dest && from ? notesForMove({ fromKind: from.kind, toKind: dest.kind, frozenAt: batch.frozenAt, defrostedAt: batch.defrostedAt, printedExpiry: batch.printedExpiry, expiryKind: batch.expiryKind, today: todayISO() }) : [];
  const blocking = notes.some((x) => x.requiresConfirmation);
  const go = async () => {
    const r = await send('stock.move', { batchId: batch.id, toLocationId: to, quantity: n, newBatchId: uuid(), acknowledgedWarning: ack || undefined });
    if (r && !r.ok) notify(r.error ?? 'Could not move', 'error');
    else notify(`Moved to ${dest?.name}`);
    onDone();
  };
  return (
    <>
      <div className="stack">
        {others.map((l) => (
          <label key={l.id} className="check card flat" style={{ padding: '4px 14px' }}>
            <input type="radio" name="to" checked={to === l.id} onChange={() => setTo(l.id)} />
            <Icon name={locationIcon(l.kind)} size={20} />
            <span>{l.name}</span>
          </label>
        ))}
      </div>
      {batch.quantity > 1 && (
        <div className="row between">
          <span>How many {pluralUnit(unit, 2)}?</span>
          <Stepper value={n} onChange={(v) => setN(Math.min(batch.quantity, Math.max(1, v)))} label="Quantity to move" />
        </div>
      )}
      {notes.map((x) => (
        <SafetyLine key={x.id} note={x} />
      ))}
      {blocking && (
        <label className="check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I've read this and want to move it anyway</span>
        </label>
      )}
      <button className="btn block" disabled={!to || (blocking && !ack)} onClick={go}>
        Move {formatQty(n)} to {dest?.name ?? '…'}
      </button>
    </>
  );
}

function DatesEditor({ batch, onDone }: { batch: StockBatch; onDone: () => void }) {
  const [date, setDate] = useState(batch.printedExpiry ?? '');
  const [kind, setKind] = useState<'use_by' | 'best_before'>(batch.expiryKind ?? 'use_by');
  const [notes, setNotes] = useState(batch.notes ?? '');
  const go = async () => {
    const r = await send('stock.editBatch', { batchId: batch.id, printedExpiry: date || null, expiryKind: date ? kind : null, notes: notes || null });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
    onDone();
  };
  return (
    <>
      <Seg
        value={kind}
        onChange={setKind}
        options={[
          ['use_by', 'Use by'],
          ['best_before', 'Best before'],
        ]}
        label="Date type"
      />
      <Field label="Date printed on the pack" hint="Use by is about safety. Best before is about quality.">
        <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Notes">
        <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      <button className="btn block" onClick={go}>
        Save
      </button>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Add stock                                                            */
/* ------------------------------------------------------------------ */

interface Lookup {
  found: boolean;
  name?: string;
  brand?: string | null;
  imageUrl?: string | null;
  packSize?: number | null;
  packUnit?: string | null;
  category?: string | null;
  confidence: number;
  attribution: string;
  error?: string;
}

export function AddStock() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const view = useView();
  const [productId, setProductId] = useState<string | null>(params.get('product'));
  const [draft, setDraft] = useState<{ fields: ProductFields; lookup?: Lookup } | null>(null);
  const [scanning, setScanning] = useState(params.get('scan') === '1');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const products = useMemo(() => rows(view, 'products'), [view.products]);
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return products.filter((p) => p.favourite).slice(0, 8);
    return products.filter((p) => `${p.name} ${p.brand ?? ''}`.toLowerCase().includes(s)).slice(0, 8);
  }, [products, q]);
  const product = productId ? view.products.get(productId) : null;

  const onCode = useCallback(
    async (code: string) => {
      setScanning(false);
      const local = products.find((p) => p.barcodes.includes(code));
      if (local) return setProductId(local.id);
      setBusy(true);
      try {
        const r = await api<{ source: string; productId?: string; lookup?: Lookup }>(`/api/barcode/${code}`);
        if (r.productId) return setProductId(r.productId);
        const l = r.lookup;
        const fields = blankProduct(l?.found ? [l.name].filter(Boolean).join(' ') : '');
        fields.barcodes = [code];
        if (l?.found) {
          Object.assign(fields, { brand: l.brand ?? null, packSize: l.packSize ?? null, packUnit: l.packUnit ?? null, category: l.category ?? null, imageUrl: l.imageUrl ?? null, source: 'openfoodfacts' });
        }
        setDraft({ fields, lookup: l });
      } catch (e) {
        const fields = blankProduct('');
        fields.barcodes = [code];
        setDraft({ fields, lookup: { found: false, confidence: 0, attribution: '', error: errorText(e) } });
      } finally {
        setBusy(false);
      }
    },
    [products],
  );

  if (product) return <AddBatch product={product} defaultLoc={params.get('loc')} onDone={(again) => (again ? (setProductId(null), setQ('')) : nav(`/stock/product/${product.id}`, { replace: true }))} />;

  if (draft) {
    const l = draft.lookup;
    return (
      <>
        <TopBar title="New item" back />
        <div className="page">
          {l?.found && (
            <div className={`card ${l.confidence < 0.6 ? 'warn' : 'tint'} stack`}>
              <div className="row">
                {l.imageUrl && <img src={l.imageUrl} alt="" style={{ width: 56, height: 56, objectFit: 'contain', borderRadius: 8, background: '#fff' }} />}
                <p className="small grow">{l.confidence < 0.6 ? "Found this product, but some details are missing. Please check them." : 'Found this product. Check the details and save.'}</p>
              </div>
              <p className="tiny soft">{l.attribution}</p>
            </div>
          )}
          {l && !l.found && <p className="card tint small">{l.error ?? "This barcode isn't in Open Food Facts yet."} Fill in the name and Mise will remember the barcode next time.</p>}
          <ProductForm
            initial={draft.fields}
            submitLabel="Save and continue"
            onSubmit={async (f) => {
              const id = await createProduct(cleanProductFields(f));
              setDraft(null);
              setProductId(id);
            }}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <TopBar title="Add stock" back />
      <div className="page">
        {scanning ? (
          <>
            <Scanner onCode={onCode} />
            <button className="btn secondary" onClick={() => setScanning(false)}>
              Search by name instead
            </button>
          </>
        ) : (
          <>
            <button className="btn block accent" onClick={() => setScanning(true)} disabled={busy}>
              <Icon name="scan" /> {busy ? 'Looking up…' : 'Scan a barcode'}
            </button>
            <div className="search">
              <Icon name="search" size={20} />
              <input className="input" autoFocus placeholder="Or type what it is" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Item name" />
            </div>
            {(matches.length > 0 || q.trim()) && <div className="list">
              {matches.map((p) => (
                <button key={p.id} className="item" onClick={() => setProductId(p.id)}>
                  <Thumb src={productImage(p)} name={p.name} />
                  <div className="grow">
                    <div className="strong">{p.name}</div>
                    {p.brand && <div className="small soft">{p.brand}</div>}
                  </div>
                  <Icon name="chevron" size={18} />
                </button>
              ))}
              {q.trim() && (
                <button className="item" onClick={() => setDraft({ fields: blankProduct(q.trim()) })}>
                  <div className="thumb">
                    <Icon name="plus" />
                  </div>
                  <div className="grow strong">New item: “{q.trim()}”</div>
                </button>
              )}
            </div>}
            {!q && matches.length === 0 && <p className="soft small center">Favourite items show here for quick adding.</p>}
          </>
        )}
      </div>
    </>
  );
}

function AddBatch({ product, defaultLoc, onDone }: { product: Product; defaultLoc: string | null; onDone: (again: boolean) => void }) {
  const locations = useLocations();
  const view = useView();
  const [loc, setLoc] = useState(defaultLoc ?? product.defaultLocationId ?? locations[0]?.id ?? '');
  const [qty, setQty] = useState(1);
  const [date, setDate] = useState('');
  const [kind, setKind] = useState<'use_by' | 'best_before'>('use_by');
  const [opened, setOpened] = useState(false);
  const [price, setPrice] = useState('');
  const location = locations.find((l) => l.id === loc);
  const staple = !!(product.foodId && view.foods.get(product.foodId)?.isStaple);

  const save = async (again: boolean) => {
    if (!loc) return notify('Choose where it is going', 'error');
    const r = await send('stock.add', {
      batchId: uuid(),
      productId: product.id,
      locationId: loc,
      quantity: qty,
      printedExpiry: date || null,
      expiryKind: date ? kind : null,
      opened,
      frozen: location?.kind === 'freezer',
      purchasePrice: price ? Number(price) : null,
    });
    if (r && !r.ok) return notify(r.error ?? 'Could not add', 'error');
    if (!product.defaultLocationId) void send('entity.upsert', { entity: 'products', id: product.id, fields: { defaultLocationId: loc } }, 0);
    notify(`Added ${formatQty(qty)} ${product.name}`);
    onDone(again);
  };

  return (
    <>
      <TopBar title={`Add ${product.name}`} back />
      <div className="page">
        <div className="card stack lg">
          <div className="row between">
            <span className="strong">How many {pluralUnit(product.unit, 2)}?</span>
            <Stepper value={qty} onChange={(v) => setQty(Math.max(0.5, v))} label="Quantity" />
          </div>
          <div className="stack">
            <span className="strong small">Where is it going?</span>
            <div className="row wrap">
              {locations.map((l) => (
                <button key={l.id} type="button" className={`chip ${loc === l.id ? 'on' : ''}`} onClick={() => setLoc(l.id)}>
                  <Icon name={locationIcon(l.kind)} size={16} /> {l.name}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="card stack lg">
          <Seg
            value={kind}
            onChange={setKind}
            options={[
              ['use_by', 'Use by'],
              ['best_before', 'Best before'],
            ]}
            label="Date type"
          />
          <Field label="Date on the pack (optional)" hint={product.shelfLifeDays && !date ? `No date? Mise will estimate ${product.shelfLifeDays} days and label it as estimated.` : 'Leave blank if there is no date.'}>
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <div className="grid2">
            <Field label="Price paid (optional)">
              <input className="input" inputMode="decimal" placeholder="£" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ''))} />
            </Field>
            <label className="check" style={{ alignSelf: 'end' }}>
              <input type="checkbox" checked={opened} onChange={(e) => setOpened(e.target.checked)} />
              <span>{staple ? 'Already open' : 'Opened'}</span>
            </label>
          </div>
          {location?.kind === 'freezer' && <p className="small soft">Marked as frozen today.</p>}
        </div>
        <div className="grid2">
          <button className="btn secondary" onClick={() => save(true)}>
            Save, add another
          </button>
          <button className="btn" onClick={() => save(false)}>
            Save
          </button>
        </div>
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Cooked portions                                                      */
/* ------------------------------------------------------------------ */

export function Portions() {
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const locations = useLocations();
  const [ask, confirmNode] = useConfirm();
  const portions = useMemo(() => rows(view, 'portions').filter((p) => ['fridge', 'frozen', 'defrosting'].includes(p.state)), [view.portions]);
  const groups = useMemo(() => {
    const m = new Map<string, typeof portions>();
    for (const p of portions) m.set(p.batchId, [...(m.get(p.batchId) ?? []), p]);
    return [...m.entries()].map(([id, ps]) => ({ batch: view.cookedBatches.get(id), portions: ps }));
  }, [portions, view.cookedBatches]);

  const setState = async (id: string, state: 'fridge' | 'frozen' | 'defrosting' | 'eaten' | 'discarded', p: (typeof portions)[0]) => {
    let acknowledgedWarning: boolean | undefined;
    if (state === 'frozen' && p.defrostedAt) {
      if (!(await ask('Refreeze this portion?', { body: <p className="small">UK guidance: cooked food can be refrozen once. Only refreeze if it was defrosted in the fridge and hasn't been refrozen before.</p>, ok: 'Refreeze' }))) return;
      acknowledgedWarning = true;
    }
    const loc = state === 'frozen' ? locations.find((l) => l.kind === 'freezer')?.id : state === 'defrosting' ? locations.find((l) => l.kind === 'fridge')?.id : undefined;
    const r = await send('portion.setState', { portionId: id, state, locationId: loc, acknowledgedWarning });
    if (r && !r.ok) notify(r.error ?? 'Could not save', 'error');
  };

  return (
    <>
      <TopBar title="Cooked portions" back />
      <div className="page">
        {groups.length === 0 && <Empty icon="pot" title="No cooked portions">Batch cook from a recipe or the planner, and the portions show here.</Empty>}
        {groups.map(({ batch, portions: ps }) => (
          <div key={batch?.id ?? ps[0].batchId} className="card stack">
            <div className="row between">
              <h3>{batch?.title ?? 'Cooked food'}</h3>
              {batch && <span className="tiny soft">Cooked {shortDate(batch.cookedOn)}</span>}
            </div>
            {batch?.reheatInstructions && <p className="small soft">Reheat: {batch.reheatInstructions}</p>}
            <div className="list">
              {ps.map((p) => {
                const who = p.forUserId ? (p.forUserId === me.id ? 'You' : members.find((m) => m.id === p.forUserId)?.displayName) : 'Anyone';
                const hours = p.defrostedAt ? (Date.now() - Date.parse(p.defrostedAt)) / 3600000 : 0;
                return (
                  <div key={p.id} className="item" style={{ flexWrap: 'wrap' }}>
                    <div className="grow">
                      <div className="strong">{p.state === 'frozen' ? 'Frozen' : p.state === 'defrosting' ? 'Defrosting' : 'In the fridge'}</div>
                      <div className="tiny soft">
                        For {who}
                        {p.state === 'defrosting' && hours > 24 ? ' · defrosted over 24 hours ago' : ''}
                      </div>
                    </div>
                    <div className="row">
                      {p.state === 'frozen' && (
                        <button className="btn secondary sm" onClick={() => setState(p.id, 'defrosting', p)}>
                          Defrost
                        </button>
                      )}
                      {p.state !== 'frozen' && (
                        <button className="btn ghost sm" onClick={() => setState(p.id, 'frozen', p)}>
                          Freeze
                        </button>
                      )}
                      <button className="btn sm" onClick={() => setState(p.id, 'eaten', p)}>
                        Eaten
                      </button>
                      <button className="icon-btn" aria-label="Throw away" onClick={() => setState(p.id, 'discarded', p)}>
                        <Icon name="trash" size={20} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
        <p className="tiny soft">
          Eat cooked leftovers within 2 days. Defrosted food should be eaten within 24 hours.{' '}
          <a href="https://www.gov.uk/government/publications/how-to-chill-freeze-and-defrost-food-safely/how-to-chill-freeze-and-defrost-food-safely" target="_blank" rel="noreferrer">
            FSA guidance
          </a>
        </p>
      </div>
      {confirmNode}
    </>
  );
}
