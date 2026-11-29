import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { budgetSummary, formatMoney, formatQty, todayISO, type MealSlot } from '@mise/shared';
import { Icon, locationIcon } from '../components/icons';
import { useAttention, useHolidayToday, useLocations, useStock } from '../lib/derived';
import { rows, useMe, useView } from '../lib/store';

const SLOT_ORDER: MealSlot[] = ['breakfast', 'lunch', 'dinner'];

export function Home() {
  const me = useMe();
  const view = useView();
  const locations = useLocations();
  const stock = useStock();
  const attention = useAttention();
  const holiday = useHolidayToday();
  const today = todayISO();
  const layout = me.prefs.homeLayout ?? 'photo';

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of stock) for (const l of s.byLocation) if (l.location) m.set(l.location.id, (m.get(l.location.id) ?? 0) + 1);
    return m;
  }, [stock]);

  const next = useMemo(() => {
    const hour = new Date().getHours();
    const slotNow: MealSlot = hour < 10 ? 'breakfast' : hour < 14 ? 'lunch' : 'dinner';
    return rows(view, 'meals')
      .filter((m) => (m.forUserId === null || m.forUserId === me.id) && m.confirmation !== 'skipped' && (m.date > today || (m.date === today && SLOT_ORDER.indexOf(m.slot) >= SLOT_ORDER.indexOf(slotNow))))
      .sort((a, b) => a.date.localeCompare(b.date) || SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot))[0];
  }, [view.meals, me.id, today]);

  const toBuy = rows(view, 'listItems').filter((i) => i.state === 'needed' || i.state === 'in_trolley').length;
  const month = today.slice(0, 7);
  const budget = useMemo(() => {
    const b = rows(view, 'budgets').find((x) => x.month === month);
    return budgetSummary(month, rows(view, 'prices'), b ? Number(b.amount) : null, today);
  }, [view.prices, view.budgets, month, today]);

  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  return (
    <>
      <header className="topbar">
        <div className="grow">
          <div className="small soft">{new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</div>
          <h1>
            {greet}, {me.displayName}
          </h1>
        </div>
        <Link className="icon-btn" to="/assistant" aria-label="Kitchen assistant">
          <Icon name="sparkle" />
        </Link>
        <Link className="icon-btn" to="/settings" aria-label="Settings">
          <Icon name="settings" />
        </Link>
      </header>
      <div className="page">
        {holiday && (
          <Link to="/planner/away" className="card tint row" style={{ textDecoration: 'none', color: 'inherit' }}>
            <Icon name="plane" />
            <span className="grow">
              <span className="strong">Holiday Mode is on.</span> <span className="small soft">No meal reminders today.</span>
            </span>
          </Link>
        )}

        {next && (
          <Link to="/planner" className="card row" style={{ textDecoration: 'none', color: 'inherit' }}>
            <div className="thumb" style={{ width: 48, height: 48, borderRadius: 12, background: 'var(--surface-2)', display: 'grid', placeItems: 'center', color: 'var(--primary)' }}>
              <Icon name="pot" />
            </div>
            <div className="grow">
              <div className="tiny soft strong" style={{ textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                {next.date === today ? 'Today' : new Date(`${next.date}T12:00`).toLocaleDateString('en-GB', { weekday: 'long' })}, {next.slot}
              </div>
              <div className="strong">{next.title}</div>
            </div>
            <Icon name="chevron" size={18} />
          </Link>
        )}

        {attention.length > 0 && (
          <section className="stack">
            <div className="section-title">
              <h2>Needs a look</h2>
              <span className="badge">{attention.length}</span>
            </div>
            <div className="list">
              {attention.slice(0, 6).map((a) => (
                <Link key={a.key} to={a.to} className="item">
                  <span className={`badge ${a.tone === 'bad' ? 'bad' : a.tone === 'warn' ? 'warn' : 'ok'}`} style={{ width: 10, height: 10, padding: 0 }} aria-hidden />
                  <div className="grow">
                    <div className="strong ellipsis">{a.title}</div>
                    <div className="small soft ellipsis">{a.detail}</div>
                  </div>
                  <Icon name="chevron" size={18} />
                </Link>
              ))}
            </div>
          </section>
        )}

        <section className="stack">
          <div className="section-title">
            <h2>Your kitchen</h2>
            <Link to="/stock" className="small strong">
              All stock
            </Link>
          </div>
          {layout === 'photo' ? (
            <div className="loc-grid">
              {locations.map((l) => (
                <Link key={l.id} to={`/stock?loc=${l.id}`} className={`loc-card ${l.photoFileId ? 'has-photo' : ''}`}>
                  {l.photoFileId ? <img src={`/api/files/${l.photoFileId}`} alt="" loading="lazy" /> : <Icon className="icon-bg" name={locationIcon(l.kind)} size={36} />}
                  <div className="label">
                    <div className="strong">{l.name}</div>
                    <div className="small" style={{ opacity: 0.85 }}>
                      {counts.get(l.id) ?? 0} item{counts.get(l.id) === 1 ? '' : 's'}
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          ) : (
            <div className="list">
              {locations.map((l) => (
                <Link key={l.id} to={`/stock?loc=${l.id}`} className="item">
                  <div className="thumb">
                    <Icon name={locationIcon(l.kind)} />
                  </div>
                  <div className="grow strong">{l.name}</div>
                  <span className="soft small">{counts.get(l.id) ?? 0}</span>
                  <Icon name="chevron" size={18} />
                </Link>
              ))}
            </div>
          )}
        </section>

        <div className="grid2">
          <Link to="/shopping" className="card stack" style={{ textDecoration: 'none', color: 'inherit' }}>
            <Icon name="cart" />
            <div className="strong">{toBuy ? `${toBuy} to buy` : 'List is empty'}</div>
          </Link>
          <Link to="/shopping/budget" className="card stack" style={{ textDecoration: 'none', color: 'inherit' }}>
            <Icon name="chart" />
            <div className="strong">{budget.budget !== null ? `${formatMoney(budget.remaining)} left` : `${formatMoney(budget.spent)} spent`}</div>
            <div className="tiny soft">{budget.budget !== null ? `of ${formatMoney(budget.budget)} this month` : 'on food this month'}</div>
          </Link>
        </div>
        {stock.length === 0 && (
          <div className="card tint stack">
            <h3>Getting started</h3>
            <p className="small">Add a few things you have in, or scan a barcode. Set up your storage places and photos in Settings.</p>
            <div className="row">
              <Link className="btn sm" to="/stock/add?scan=1">
                <Icon name="scan" size={18} /> Scan
              </Link>
              <Link className="btn secondary sm" to="/settings/locations">
                Storage places
              </Link>
            </div>
          </div>
        )}
        <p className="tiny soft center">{formatQty(stock.filter((s) => s.total > 0).length)} items in stock</p>
      </div>
    </>
  );
}
