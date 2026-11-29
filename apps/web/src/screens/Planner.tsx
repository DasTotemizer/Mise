import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  addDays,
  effectiveExpiry,
  isAway,
  isoWeekday,
  startOfWeek,
  todayISO,
  type Absence,
  type MealSlot,
  type PlannedMeal,
  type PlannedMealKind,
  type Routine,
} from '@mise/shared';
import { Icon } from '../components/icons';
import { Empty, Field, Seg, Sheet, Stepper, TopBar, useConfirm } from '../components/ui';
import { longDate, shortDate, useLocations, useMembers } from '../lib/derived';
import { uuid } from '../lib/ids';
import { notify, refreshMe, rows, send, useMe, useView } from '../lib/store';
import { api } from '../lib/api';
import { UseIngredients } from './Recipes';

const SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner'];
const SLOT_LABEL: Record<MealSlot, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const KIND_LABEL: Record<PlannedMealKind, string> = { recipe: 'Recipe', simple: 'Something simple', eating_out: 'Eating out', takeaway: 'Takeaway', away: 'Away', portion: 'Cooked portion' };

function weekLabel(start: string) {
  const a = new Date(`${start}T12:00`);
  const b = new Date(`${addDays(start, 6)}T12:00`);
  const m = (d: Date) => d.toLocaleDateString('en-GB', { month: 'short' });
  return m(a) === m(b) ? `${a.getDate()}–${b.getDate()} ${m(b)}` : `${a.getDate()} ${m(a)} – ${b.getDate()} ${m(b)}`;
}

function usePlannerData() {
  const view = useView();
  return useMemo(
    () => ({
      meals: rows(view, 'meals'),
      routines: rows(view, 'routines').filter((r) => r.active),
      absences: rows(view, 'absences'),
    }),
    [view.meals, view.routines, view.absences],
  );
}

export function Planner() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const [mode, setMode] = useState<'week' | 'list'>(me.prefs.plannerView ?? 'week');
  const [weekStart, setWeekStart] = useState(startOfWeek(todayISO()));
  const [whose, setWhose] = useState<'all' | 'me'>('all');
  const [adding, setAdding] = useState<{ date: string; slot: MealSlot } | null>(params.get('add') ? { date: todayISO(), slot: 'dinner' } : null);
  const [open, setOpen] = useState<PlannedMeal | null>(null);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const { meals, routines, absences } = usePlannerData();
  const members = useMembers();
  const today = todayISO();
  const confirmParam = params.get('confirm');
  const pendingPast = meals.filter((m) => m.confirmation === 'pending' && m.date < today && m.kind !== 'away' && m.kind !== 'eating_out' && !m.routineId);
  const [confirming, setConfirming] = useState<PlannedMeal | null>(null);

  useEffect(() => {
    if (!confirmParam) return;
    const m = confirmParam === '1' ? pendingPast[0] : meals.find((x) => x.id === confirmParam);
    if (m) setConfirming(m);
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [confirmParam]);

  const days = mode === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)) : Array.from({ length: 14 }, (_, i) => addDays(today, i));
  const visible = (m: PlannedMeal) => whose === 'all' || m.forUserId === null || m.forUserId === me.id;
  const setView = (v: 'week' | 'list') => {
    setMode(v);
    void api('/api/me', { method: 'PATCH', body: { prefs: { plannerView: v } } }).then(refreshMe, () => undefined);
  };
  const whoName = (id: string | null) => (id === null ? null : id === me.id ? 'You' : members.find((x) => x.id === id)?.displayName ?? 'Someone');

  return (
    <>
      <TopBar
        title="Planner"
        actions={
          <>
            <Link className="icon-btn" to="/planner/away" aria-label="Holidays and time away">
              <Icon name="plane" />
            </Link>
            <button className="icon-btn" aria-label="Routines" onClick={() => setRoutinesOpen(true)}>
              <Icon name="refresh" />
            </button>
          </>
        }
      />
      <div className="page">
        <Seg
          value={mode}
          onChange={setView}
          options={[
            ['week', 'Week'],
            ['list', 'Next 2 weeks'],
          ]}
        />
        {pendingPast.length > 0 && (
          <button className="card tint row" style={{ textAlign: 'left', border: 'none', cursor: 'pointer' }} onClick={() => setConfirming(pendingPast[0])}>
            <Icon name="check" />
            <span className="grow">
              <span className="strong">Did you make it?</span>{' '}
              <span className="small soft">
                {pendingPast.length} past meal{pendingPast.length === 1 ? '' : 's'} to confirm
              </span>
            </span>
          </button>
        )}
        {mode === 'week' && (
          <div className="row between">
            <button className="icon-btn" aria-label="Previous week" onClick={() => setWeekStart(addDays(weekStart, -7))}>
              <Icon name="back" />
            </button>
            <span className="strong">{weekLabel(weekStart)}</span>
            <button className="icon-btn" aria-label="Next week" onClick={() => setWeekStart(addDays(weekStart, 7))}>
              <Icon name="chevron" />
            </button>
          </div>
        )}
        <div className="row">
          <button className={`chip ${whose === 'all' ? 'on' : ''}`} onClick={() => setWhose('all')}>
            Everyone
          </button>
          <button className={`chip ${whose === 'me' ? 'on' : ''}`} onClick={() => setWhose('me')}>
            Just me
          </button>
          {mode === 'week' && weekStart !== startOfWeek(today) && (
            <button className="chip" onClick={() => setWeekStart(startOfWeek(today))}>
              This week
            </button>
          )}
        </div>

        <div className="stack lg">
          {days.map((d) => {
            const dayMeals = meals.filter((m) => m.date === d && visible(m));
            const dayRoutines = routines.filter((r) => r.weekdays.includes(isoWeekday(d)) && (whose === 'all' || r.forUserId === null || r.forUserId === me.id));
            const away = absences.filter((a) => !a.deleted && a.startDate <= d && a.endDate >= d);
            const holiday = away.some((a) => a.userId === null);
            return (
              <div key={d} className={`day ${d === today ? 'today' : ''}`}>
                <div className="date">
                  <div className="dow">{new Date(`${d}T12:00`).toLocaleDateString('en-GB', { weekday: 'short' })}</div>
                  <div className="num">{Number(d.slice(8))}</div>
                </div>
                <div className="stack">
                  {away.length > 0 && (
                    <span className="badge warn" style={{ alignSelf: 'flex-start' }}>
                      <Icon name="plane" size={14} /> {holiday ? 'Holiday' : `${away.map((a) => whoName(a.userId)).join(', ')} away`}
                    </span>
                  )}
                  {SLOTS.map((slot) => {
                    const ms = dayMeals.filter((m) => m.slot === slot);
                    const rs = ms.length ? [] : dayRoutines.filter((r) => r.slot === slot);
                    return (
                      <div key={slot} className="stack" style={{ gap: 6 }}>
                        {ms.map((m) => (
                          <button key={m.id} className="meal" onClick={() => setOpen(m)}>
                            <span className="slot">{SLOT_LABEL[slot]}</span>
                            <span className="grow">
                              <span className="strong">{m.title}</span>
                              <span className="tiny soft" style={{ display: 'block' }}>
                                {[m.kind !== 'recipe' ? KIND_LABEL[m.kind] : null, whoName(m.forUserId), m.confirmation === 'made' ? 'Made' : m.confirmation === 'skipped' ? 'Skipped' : m.confirmation === 'made_other' ? 'Made something else' : null].filter(Boolean).join(' · ')}
                              </span>
                            </span>
                            {m.confirmation === 'made' && <Icon name="check" size={18} style={{ color: 'var(--ok)' }} />}
                          </button>
                        ))}
                        {rs.map((r) => (
                          <div key={r.id} className="meal" style={{ background: 'transparent', cursor: 'default' }}>
                            <span className="slot">{SLOT_LABEL[slot]}</span>
                            <span className="grow soft">
                              {r.title === SLOT_LABEL[r.slot] ? r.name : r.title} <span className="tiny">· routine</span>
                            </span>
                          </div>
                        ))}
                        {!ms.length && !rs.length && slot === 'dinner' && !holiday && (
                          <button className="meal add" onClick={() => setAdding({ date: d, slot })}>
                            <span className="slot">{SLOT_LABEL[slot]}</span>
                            <span className="grow">Add</span>
                            <Icon name="plus" size={18} />
                          </button>
                        )}
                      </div>
                    );
                  })}
                  {!holiday && (
                    <button className="btn ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => setAdding({ date: d, slot: 'lunch' })}>
                      + Another meal
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <Link className="btn secondary" to="/planner/batch">
          <Icon name="pot" size={18} /> Batch cook
        </Link>
      </div>
      <MealSheet key={adding ? `${adding.date}-${adding.slot}` : 'none'} initial={adding} onClose={() => { setAdding(null); if (params.get('add')) setParams({}, { replace: true }); }} />
      <MealDetail meal={open} onClose={() => setOpen(null)} onConfirm={(m) => (setOpen(null), setConfirming(m))} />
      <ConfirmMeal meal={confirming} onClose={() => { setConfirming(null); if (confirmParam) setParams({}, { replace: true }); }} next={pendingPast.find((m) => m.id !== confirming?.id) ?? null} onNext={setConfirming} />
      <RoutinesSheet open={routinesOpen} onClose={() => setRoutinesOpen(false)} />
    </>
  );
}

function MealSheet({ initial, onClose, editing }: { initial: { date: string; slot: MealSlot } | null; onClose: () => void; editing?: PlannedMeal }) {
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const recipes = useMemo(() => rows(view, 'recipes').sort((a, b) => a.title.localeCompare(b.title)), [view.recipes]);
  const [date, setDate] = useState(editing?.date ?? initial?.date ?? todayISO());
  const [slot, setSlot] = useState<MealSlot>(editing?.slot ?? initial?.slot ?? 'dinner');
  const [kind, setKind] = useState<PlannedMealKind>(editing?.kind ?? 'recipe');
  const [recipeId, setRecipeId] = useState(editing?.recipeId ?? '');
  const [title, setTitle] = useState(editing?.title ?? '');
  const [forUser, setForUser] = useState<string>(editing?.forUserId ?? '');
  const [servings, setServings] = useState(editing?.servings ?? me.prefs.defaultPortions ?? 2);
  const [q, setQ] = useState('');
  const absences = rows(view, 'absences');
  const awayWarn = forUser ? isAway(date, forUser, absences) : absences.some((a) => !a.deleted && a.startDate <= date && a.endDate >= date);
  const filtered = recipes.filter((r) => !q || r.title.toLowerCase().includes(q.toLowerCase())).slice(0, 30);

  const save = async () => {
    const r = recipeId ? view.recipes.get(recipeId) : null;
    const t = kind === 'recipe' ? r?.title ?? title : title || KIND_LABEL[kind];
    if (!t.trim()) return notify('Give it a name', 'error');
    const res = await send('entity.upsert', { entity: 'meals', id: editing?.id ?? uuid(), fields: { date, slot, kind, recipeId: kind === 'recipe' ? recipeId || null : null, title: t.trim(), forUserId: forUser || null, servings } }, 3000);
    if (res && !res.ok) return notify(res.error ?? 'Could not save', 'error');
    onClose();
  };
  return (
    <Sheet open={!!initial || !!editing} onClose={onClose} title={editing ? 'Change meal' : 'Plan a meal'}>
      <div className="grid2">
        <Field label="Day">
          <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Meal">
          <select className="input" value={slot} onChange={(e) => setSlot(e.target.value as MealSlot)}>
            {SLOTS.map((s) => (
              <option key={s} value={s}>
                {SLOT_LABEL[s]}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <div className="chips">
        {(['recipe', 'simple', 'takeaway', 'eating_out'] as PlannedMealKind[]).map((k) => (
          <button key={k} className={`chip ${kind === k ? 'on' : ''}`} onClick={() => setKind(k)}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {kind === 'recipe' ? (
        <div className="stack">
          <input className="input" placeholder="Find a recipe" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a recipe" />
          <div className="list" style={{ maxHeight: 240, overflowY: 'auto' }}>
            {filtered.map((r) => (
              <label key={r.id} className="item check" style={{ minHeight: 48 }}>
                <input type="radio" name="recipe" checked={recipeId === r.id} onChange={() => setRecipeId(r.id)} />
                <span>{r.title}</span>
              </label>
            ))}
            {filtered.length === 0 && <p className="soft small" style={{ padding: 12 }}>No recipes found. Choose “Something simple” to type a name.</p>}
          </div>
        </div>
      ) : (
        <Field label="What is it?">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'simple' ? 'e.g. Beans on toast' : kind === 'takeaway' ? 'e.g. Pizza' : 'e.g. Mum’s'} />
        </Field>
      )}
      <div className="grid2">
        <Field label="For">
          <select className="input" value={forUser} onChange={(e) => setForUser(e.target.value)}>
            <option value="">Everyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id === me.id ? 'Just me' : `Just ${m.displayName}`}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Portions" group>
          <Stepper value={servings} onChange={(v) => setServings(Math.max(1, v))} min={1} label="Portions" />
        </Field>
      </div>
      {awayWarn && <p className="card warn small">That day is marked as away.</p>}
      <button className="btn block" onClick={save}>
        {editing ? 'Save' : 'Add to planner'}
      </button>
    </Sheet>
  );
}

function MealDetail({ meal, onClose, onConfirm }: { meal: PlannedMeal | null; onClose: () => void; onConfirm: (m: PlannedMeal) => void }) {
  const [editing, setEditing] = useState(false);
  const [ask, node] = useConfirm();
  const today = todayISO();
  if (!meal) return null;
  if (editing) return <MealSheet initial={null} editing={meal} onClose={() => (setEditing(false), onClose())} />;
  const remove = async () => {
    if (!(await ask('Remove this meal?', { ok: 'Remove', danger: true }))) return;
    const r = await send('entity.delete', { entity: 'meals', id: meal.id });
    if (r && !r.ok) notify(r.error ?? 'Could not remove', 'error');
    onClose();
  };
  return (
    <>
      <Sheet open onClose={onClose} title={meal.title}>
        <p className="soft">
          {longDate(meal.date)}, {SLOT_LABEL[meal.slot].toLowerCase()}
          {meal.servings ? ` · ${meal.servings} portion${meal.servings === 1 ? '' : 's'}` : ''}
        </p>
        <div className="stack">
          {meal.recipeId && (
            <>
              <Link className="btn accent block" to={`/recipes/${meal.recipeId}/cook?meal=${meal.id}`}>
                <Icon name="flame" size={20} /> Cook now
              </Link>
              <Link className="btn secondary block" to={`/recipes/${meal.recipeId}`}>
                Open the recipe
              </Link>
            </>
          )}
          {meal.date <= today && meal.confirmation === 'pending' && (
            <button className="btn block" onClick={() => onConfirm(meal)}>
              Did you make it?
            </button>
          )}
          {meal.confirmation === 'pending' && (
            <button className="btn secondary block" onClick={() => setEditing(true)}>
              Change or move
            </button>
          )}
          {meal.confirmation === 'pending' && (
            <button className="btn ghost block" onClick={remove}>
              Remove
            </button>
          )}
        </div>
      </Sheet>
      {node}
    </>
  );
}

function ConfirmMeal({ meal, onClose, next, onNext }: { meal: PlannedMeal | null; onClose: () => void; next: PlannedMeal | null; onNext: (m: PlannedMeal) => void }) {
  const view = useView();
  const [step, setStep] = useState<'ask' | 'use' | 'other' | 'move'>('ask');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(addDays(todayISO(), 1));
  useEffect(() => {
    setStep('ask');
  }, [meal?.id]);
  if (!meal) return null;
  const recipe = meal.recipeId ? view.recipes.get(meal.recipeId) : null;
  const done = () => (next ? onNext(next) : onClose());
  const confirm = async (outcome: 'made' | 'made_other' | 'postponed' | 'skipped') => {
    const r = await send('meal.confirm', { mealId: meal.id, outcome, note: note || null, rescheduleTo: outcome === 'postponed' ? date : null }, 3000);
    if (r && !r.ok) return notify(r.error ?? 'Could not save', 'error');
    done();
  };
  return (
    <Sheet open onClose={onClose} title="Did you make it?">
      <p>
        <span className="strong">{meal.title}</span>
        <span className="soft">
          {' '}
          · {shortDate(meal.date)}, {SLOT_LABEL[meal.slot].toLowerCase()}
        </span>
      </p>
      {step === 'ask' && (
        <div className="stack">
          <button className="btn block" onClick={() => (recipe ? setStep('use') : void confirm('made'))}>
            Yes, made it
          </button>
          <button className="btn secondary block" onClick={() => setStep('other')}>
            Made something else
          </button>
          <button className="btn secondary block" onClick={() => setStep('move')}>
            Not yet, move it
          </button>
          <button className="btn ghost block" onClick={() => confirm('skipped')}>
            Didn't happen
          </button>
        </div>
      )}
      {step === 'use' && recipe && <UseIngredients recipe={recipe} mealId={meal.id} onDone={done} />}
      {step === 'other' && (
        <>
          <Field label="What did you have?">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <button className="btn block" onClick={() => confirm('made_other')}>
            Save
          </button>
        </>
      )}
      {step === 'move' && (
        <>
          <Field label="Move to">
            <input className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <button className="btn block" onClick={() => confirm('postponed')}>
            Move
          </button>
        </>
      )}
    </Sheet>
  );
}

function RoutinesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const routines = rows(view, 'routines');
  const [edit, setEdit] = useState<Partial<Routine> | null>(null);
  const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const save = async () => {
    if (!edit?.title?.trim() || !edit.weekdays?.length) return notify('Add a name and at least one day', 'error');
    await send('entity.upsert', { entity: 'routines', id: edit.id ?? uuid(), fields: { name: edit.title.trim(), title: edit.title.trim(), slot: edit.slot ?? 'breakfast', weekdays: edit.weekdays, forUserId: edit.forUserId ?? null, active: edit.active ?? true } }, 0);
    setEdit(null);
  };
  return (
    <Sheet open={open} onClose={onClose} title="Routines">
      <p className="small soft">Regular meals like weekday breakfasts. They show in the planner but never send reminders or change stock.</p>
      {!edit ? (
        <>
          <div className="list">
            {routines.map((r) => (
              <div key={r.id} className="item">
                <div className="grow">
                  <div className="strong">{r.title}</div>
                  <div className="tiny soft">
                    {SLOT_LABEL[r.slot]} · {r.weekdays.map((d) => DOW[d - 1]).join(', ')}
                    {r.forUserId ? ` · ${r.forUserId === me.id ? 'you' : members.find((m) => m.id === r.forUserId)?.displayName}` : ''}
                    {!r.active ? ' · paused' : ''}
                  </div>
                </div>
                <button className="btn ghost sm" onClick={() => setEdit(r)}>
                  Edit
                </button>
              </div>
            ))}
            {routines.length === 0 && <p className="soft small" style={{ padding: 12 }}>No routines yet.</p>}
          </div>
          <button className="btn secondary" onClick={() => setEdit({ slot: 'breakfast', weekdays: [1, 2, 3, 4, 5], active: true })}>
            Add a routine
          </button>
        </>
      ) : (
        <>
          <Field label="What is it?">
            <input className="input" value={edit.title ?? ''} onChange={(e) => setEdit({ ...edit, title: e.target.value })} placeholder="e.g. Porridge" />
          </Field>
          <Seg value={edit.slot ?? 'breakfast'} onChange={(v) => setEdit({ ...edit, slot: v })} options={SLOTS.map((s) => [s, SLOT_LABEL[s]])} />
          <div className="row wrap">
            {DOW.map((d, i) => {
              const on = edit.weekdays?.includes(i + 1);
              return (
                <button key={d} className={`chip ${on ? 'on' : ''}`} onClick={() => setEdit({ ...edit, weekdays: on ? edit.weekdays!.filter((x) => x !== i + 1) : [...(edit.weekdays ?? []), i + 1].sort() })}>
                  {d}
                </button>
              );
            })}
          </div>
          <Field label="For">
            <select className="input" value={edit.forUserId ?? ''} onChange={(e) => setEdit({ ...edit, forUserId: e.target.value || null })}>
              <option value="">Everyone</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </Field>
          <label className="check">
            <input type="checkbox" checked={edit.active ?? true} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} />
            <span>Active</span>
          </label>
          <div className="grid2">
            {edit.id ? (
              <button className="btn ghost" onClick={() => (void send('entity.delete', { entity: 'routines', id: edit.id! }), setEdit(null))}>
                Delete
              </button>
            ) : (
              <button className="btn secondary" onClick={() => setEdit(null)}>
                Cancel
              </button>
            )}
            <button className="btn" onClick={save}>
              Save
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Holidays and time away                                               */
/* ------------------------------------------------------------------ */

export function Away() {
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const locations = useLocations();
  const today = todayISO();
  const absences = useMemo(() => rows(view, 'absences').sort((a, b) => a.startDate.localeCompare(b.startDate)), [view.absences]);
  const current = absences.filter((a) => a.endDate >= today);
  const [adding, setAdding] = useState(false);
  const [start, setStart] = useState(today);
  const [end, setEnd] = useState(addDays(today, 7));
  const [who, setWho] = useState('');
  const [note, setNote] = useState('');

  const save = async () => {
    const r = await send('entity.upsert', { entity: 'absences', id: uuid(), fields: { userId: who || null, startDate: start, endDate: end, note: note || null } }, 3000);
    if (r && !r.ok) return notify(r.error ?? 'Could not save', 'error');
    setAdding(false);
  };

  // Food that will pass its date while the household is away.
  const reviewFor = (a: Absence) =>
    rows(view, 'batches')
      .filter((b) => b.quantity > 0)
      .map((b) => ({ b, e: effectiveExpiry(b), p: view.products.get(b.productId), l: view.locations.get(b.locationId) }))
      .filter(({ e, l }) => l?.kind !== 'freezer' && e.date && e.date <= a.endDate)
      .sort((x, y) => x.e.date!.localeCompare(y.e.date!));
  const backCheck = (a: Absence) =>
    rows(view, 'batches').filter((b) => b.quantity > 0 && view.locations.get(b.locationId)?.kind === 'fridge' && (b.purchasedAt ?? '') < a.startDate);

  return (
    <>
      <TopBar title="Time away" back />
      <div className="page">
        <p className="small soft">Holiday Mode stops meal reminders for everyone. Time away for one person just marks their days.</p>
        {current.map((a) => {
          const review = a.userId === null && a.startDate >= today ? reviewFor(a) : [];
          const back = a.userId === null && a.endDate < addDays(today, 1) && a.endDate >= addDays(today, -3) && !a.postHolidayCheckDoneAt ? backCheck(a) : [];
          return (
            <div key={a.id} className="card stack">
              <div className="row between">
                <div>
                  <div className="strong">{a.userId === null ? 'Holiday Mode' : `${a.userId === me.id ? 'You' : members.find((m) => m.id === a.userId)?.displayName} away`}</div>
                  <div className="small soft">
                    {shortDate(a.startDate)} to {shortDate(a.endDate)}
                    {a.note ? ` · ${a.note}` : ''}
                  </div>
                </div>
                <button className="btn ghost sm" onClick={() => send('entity.delete', { entity: 'absences', id: a.id })}>
                  {a.startDate <= today ? 'End' : 'Cancel'}
                </button>
              </div>
              {review.length > 0 && !a.preHolidayReviewedAt && (
                <div className="card warn stack">
                  <div className="strong small">Before you go: these pass their date while you're away</div>
                  {review.slice(0, 12).map(({ b, e, p, l }) => (
                    <Link key={b.id} to={`/stock/product/${b.productId}`} className="row small" style={{ color: 'inherit', textDecoration: 'none' }}>
                      <span className="grow">
                        {p?.name} <span className="soft">({l?.name})</span>
                      </span>
                      <span className={`badge ${e.confidence === 'estimated' ? 'outline' : ''}`}>{shortDate(e.date!)}</span>
                    </Link>
                  ))}
                  <p className="tiny">Use them up, or freeze them before the use by date. {locations.some((l) => l.kind === 'freezer') ? 'Tap one to move it to a freezer.' : ''}</p>
                  <button className="btn sm secondary" onClick={() => send('entity.upsert', { entity: 'absences', id: a.id, fields: { preHolidayReviewedAt: new Date().toISOString() } }, 0)}>
                    Done, I've checked
                  </button>
                </div>
              )}
              {back.length > 0 && (
                <div className="card tint stack">
                  <div className="strong small">Welcome back. Check these fridge items:</div>
                  {back.slice(0, 12).map((b) => (
                    <Link key={b.id} to={`/stock/product/${b.productId}`} className="small" style={{ color: 'inherit' }}>
                      {view.products.get(b.productId)?.name}
                    </Link>
                  ))}
                  <button className="btn sm secondary" onClick={() => send('entity.upsert', { entity: 'absences', id: a.id, fields: { postHolidayCheckDoneAt: new Date().toISOString() } }, 0)}>
                    All checked
                  </button>
                </div>
              )}
            </div>
          );
        })}
        {current.length === 0 && !adding && <Empty icon="plane" title="Nothing planned" />}
        {adding ? (
          <div className="card stack lg">
            <Field label="Who">
              <select className="input" value={who} onChange={(e) => setWho(e.target.value)}>
                <option value="">Everyone (Holiday Mode)</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id === me.id ? 'Just me' : `Just ${m.displayName}`}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid2">
              <Field label="From">
                <input className="input" type="date" value={start} onChange={(e) => setStart(e.target.value)} />
              </Field>
              <Field label="Back on">
                <input className="input" type="date" value={end} min={start} onChange={(e) => setEnd(e.target.value)} />
              </Field>
            </div>
            <Field label="Note">
              <input className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Cornwall" />
            </Field>
            <button className="btn block" onClick={save}>
              Save
            </button>
          </div>
        ) : (
          <button className="btn" onClick={() => setAdding(true)}>
            <Icon name="plus" size={18} /> Add time away
          </button>
        )}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Batch cooking                                                        */
/* ------------------------------------------------------------------ */

export function BatchCook() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const locations = useLocations();
  const recipes = useMemo(() => rows(view, 'recipes').sort((a, b) => Number(b.batchFriendly) - Number(a.batchFriendly) || a.title.localeCompare(b.title)), [view.recipes]);
  const [recipeId, setRecipeId] = useState(params.get('recipe') ?? '');
  const recipe = recipeId ? view.recipes.get(recipeId) : null;
  const [title, setTitle] = useState(recipe?.title ?? '');
  const [fridge, setFridge] = useState(1);
  const [freezer, setFreezer] = useState(3);
  const [forUser, setForUser] = useState('');
  const [reheat, setReheat] = useState('');
  const [stage, setStage] = useState<'form' | 'use'>('form');
  const fridgeLoc = locations.find((l) => l.kind === 'fridge');
  const freezerLoc = locations.find((l) => l.kind === 'freezer');
  useEffect(() => {
    if (recipe && !title) setTitle(recipe.title);
  }, [recipe, title]);

  const save = async () => {
    const t = (title || recipe?.title || '').trim();
    if (!t) return notify('Give it a name', 'error');
    if (fridge + freezer < 1) return notify('Add at least one portion', 'error');
    const portions = [
      ...Array.from({ length: fridge }, () => ({ id: uuid(), forUserId: forUser || null, locationId: fridgeLoc?.id ?? null, state: 'fridge' as const })),
      ...Array.from({ length: freezer }, () => ({ id: uuid(), forUserId: forUser || null, locationId: freezerLoc?.id ?? null, state: 'frozen' as const })),
    ];
    const r = await send('cook.batch', { cookedBatchId: uuid(), recipeId: recipe?.id ?? null, title: t, cookedOn: todayISO(), reheatInstructions: reheat || null, portions }, 3000);
    if (r && !r.ok) return notify(r.error ?? 'Could not save', 'error');
    notify(`Saved ${portions.length} portions`);
    if (recipe) setStage('use');
    else nav('/stock/portions', { replace: true });
  };

  if (stage === 'use' && recipe) {
    return (
      <>
        <TopBar title="Update stock" back />
        <div className="page">
          <UseIngredients recipe={recipe} mealId={null} onDone={() => nav('/stock/portions', { replace: true })} />
        </div>
      </>
    );
  }

  return (
    <>
      <TopBar title="Batch cook" back />
      <div className="page">
        <Field label="Recipe">
          <select className="input" value={recipeId} onChange={(e) => (setRecipeId(e.target.value), setTitle(view.recipes.get(e.target.value)?.title ?? ''))}>
            <option value="">No recipe</option>
            {recipes.map((r) => (
              <option key={r.id} value={r.id}>
                {r.title}
                {r.batchFriendly ? ' ★' : ''}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Name">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Chilli" />
        </Field>
        <div className="card stack lg">
          <div className="row between">
            <span>Portions in the fridge</span>
            <Stepper value={fridge} onChange={setFridge} label="Fridge portions" />
          </div>
          <div className="row between">
            <span>Portions to freeze</span>
            <Stepper value={freezer} onChange={setFreezer} label="Freezer portions" />
          </div>
        </div>
        <Field label="For">
          <select className="input" value={forUser} onChange={(e) => setForUser(e.target.value)}>
            <option value="">Anyone</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id === me.id ? 'Me' : m.displayName}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Reheating notes">
          <input className="input" value={reheat} onChange={(e) => setReheat(e.target.value)} placeholder="e.g. Defrost overnight, microwave 4 min" />
        </Field>
        <p className="tiny soft">Freeze cooled leftovers promptly. Eat fridge portions within 2 days.</p>
        <button className="btn block" onClick={save}>
          Save portions
        </button>
      </div>
    </>
  );
}
