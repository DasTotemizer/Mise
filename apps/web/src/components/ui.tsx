import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Icon, type IconName } from './icons';
import { confirmNotice, dismissNotice, useStore } from '../lib/store';

export function TopBar({ title, back, actions }: { title: ReactNode; back?: boolean | string; actions?: ReactNode }) {
  const nav = useNavigate();
  return (
    <header className="topbar">
      {back && (
        <button className="icon-btn" aria-label="Back" onClick={() => (typeof back === 'string' ? nav(back) : history.length > 1 ? nav(-1) : nav('/'))}>
          <Icon name="back" />
        </button>
      )}
      <h1>{title}</h1>
      {actions}
    </header>
  );
}

export function Sheet({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="scrim" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={typeof title === 'string' ? title : undefined} onClick={(e) => e.stopPropagation()} style={wide ? { maxHeight: '96dvh' } : undefined}>
        <div className="grabber" />
        {title && (
          <div className="sheet-head">
            <h2>{title}</h2>
            <button className="icon-btn" aria-label="Close" onClick={onClose}>
              <Icon name="close" />
            </button>
          </div>
        )}
        <div className="stack lg">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, children, group }: { label: string; hint?: ReactNode; children: ReactNode; group?: boolean }) {
  if (group) {
    // For button groups and steppers: a <label> would hijack taps and names.
    return (
      <div className="field" role="group" aria-label={label}>
        <span>{label}</span>
        {children}
        {hint && <small className="hint">{hint}</small>}
      </div>
    );
  }
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small className="hint">{hint}</small>}
    </label>
  );
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={40} />
      <h3>{title}</h3>
      {children && <div className="small">{children}</div>}
    </div>
  );
}

export function Stepper({ value, onChange, min = 0, step = 1, label }: { value: number; onChange: (n: number) => void; min?: number; step?: number; label?: string }) {
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label="Less" onClick={() => onChange(Math.max(min, +(value - step).toFixed(3)))}>
        −
      </button>
      <span className="kbd-num" aria-live="polite">
        {value}
      </span>
      <button type="button" aria-label="More" onClick={() => onChange(+(value + step).toFixed(3))}>
        +
      </button>
    </div>
  );
}

export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label?: string }) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, l]) => (
        <button key={v} type="button" role="radio" aria-checked={value === v} className={value === v ? 'on' : ''} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

export function Toasts() {
  const notices = useStore((s) => s.notices);
  return (
    <div className="toasts" aria-live="polite">
      {notices.slice(-3).map((n) => (
        <div key={n.id} className={`toast ${n.kind === 'error' ? 'error' : ''}`} role={n.kind === 'error' ? 'alert' : 'status'}>
          <span className="grow">{n.text}</span>
          {n.kind === 'confirm' && (
            <button className="btn" onClick={() => void confirmNotice(n)}>
              Do it anyway
            </button>
          )}
          <button className="icon-btn" style={{ width: 36, height: 36, color: '#fff' }} aria-label="Dismiss" onClick={() => dismissNotice(n.id)}>
            <Icon name="close" size={18} />
          </button>
        </div>
      ))}
    </div>
  );
}

export function SyncBanner() {
  const status = useStore((s) => s.status);
  const pending = useStore((s) => s.pending);
  if (status !== 'offline' && status !== 'error') return null;
  return (
    <div className="banner offline" role="status">
      <Icon name="cloudOff" size={18} />
      <span>
        {status === 'offline' ? "You're offline." : "Can't reach the Mise server."} {pending > 0 ? `${pending} change${pending === 1 ? '' : 's'} will sync when you're back.` : 'Changes you make will sync later.'}
      </span>
    </div>
  );
}

/** A confirm dialog that returns a promise. */
export function useConfirm() {
  const [state, setState] = useState<{ title: string; body?: ReactNode; ok: string; danger?: boolean; resolve: (v: boolean) => void } | null>(null);
  const ask = (title: string, opts: { body?: ReactNode; ok?: string; danger?: boolean } = {}) =>
    new Promise<boolean>((resolve) => setState({ title, body: opts.body, ok: opts.ok ?? 'OK', danger: opts.danger, resolve }));
  const close = (v: boolean) => {
    state?.resolve(v);
    setState(null);
  };
  const node = (
    <Sheet open={!!state} onClose={() => close(false)} title={state?.title}>
      {state?.body && <div className="stack">{state.body}</div>}
      <div className="grid2">
        <button className="btn secondary" onClick={() => close(false)}>
          Cancel
        </button>
        <button className={`btn ${state?.danger ? 'danger' : ''}`} onClick={() => close(true)}>
          {state?.ok}
        </button>
      </div>
    </Sheet>
  );
  return [ask, node] as const;
}

export function useDebounced<T>(value: T, ms = 200): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useWakeLock(active: boolean) {
  const lock = useRef<WakeLockSentinel | null>(null);
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let cancelled = false;
    const get = async () => {
      try {
        const l = await navigator.wakeLock.request('screen');
        if (cancelled) void l.release();
        else lock.current = l;
      } catch {
        /* not allowed (battery saver) */
      }
    };
    void get();
    const onVis = () => document.visibilityState === 'visible' && void get();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      void lock.current?.release();
      lock.current = null;
    };
  }, [active]);
}

export function Thumb({ src, name }: { src?: string | null; name: string }) {
  const [bad, setBad] = useState(false);
  if (src && !bad) return <img className="thumb" src={src} alt="" loading="lazy" onError={() => setBad(true)} />;
  return <div className="thumb">{name.slice(0, 1).toUpperCase()}</div>;
}
