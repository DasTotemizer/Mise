import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ENTITY_NAMES, type ExclusionKind, type LocationKind, type StorageLocation } from '@mise/shared';
import { Icon, locationIcon, type IconName } from '../components/icons';
import { Empty, Field, Seg, Sheet, TopBar, useConfirm } from '../components/ui';
import { timeAgo, useLocations, useMembers, useRetailers } from '../lib/derived';
import { api, errorText } from '../lib/api';
import { uuid } from '../lib/ids';
import { clearLocal, getState, logout, notify, refreshMe, requestSync, rows, send, useMe, useStore, useView } from '../lib/store';

const SECTIONS: { id: string; icon: IconName; title: string; admin?: boolean }[] = [
  { id: 'profile', icon: 'user', title: 'You' },
  { id: 'locations', icon: 'fridge', title: 'Storage places' },
  { id: 'shops', icon: 'cart', title: 'Shops' },
  { id: 'exclusions', icon: 'alert', title: 'Allergies and dislikes' },
  { id: 'household', icon: 'home', title: 'Household and invites' },
  { id: 'integrations', icon: 'link', title: 'Connections', admin: true },
  { id: 'backups', icon: 'refresh', title: 'Backups and restore', admin: true },
  { id: 'data', icon: 'share', title: 'Export your data' },
  { id: 'about', icon: 'settings', title: 'About and updates' },
];

export function Settings() {
  const me = useMe();
  const [system, setSystem] = useState<SystemInfo | null>(null);
  useEffect(() => {
    api<SystemInfo>('/api/system').then(setSystem, () => undefined);
  }, []);
  return (
    <>
      <TopBar title="Settings" back="/" />
      <div className="page">
        {system?.updateAvailable && (
          <Link to="/settings/about" className="card tint row" style={{ color: 'inherit', textDecoration: 'none' }}>
            <Icon name="sparkle" />
            <span className="grow">
              <span className="strong">Mise {system.latest?.version} is available.</span> <span className="small soft">See how to update.</span>
            </span>
          </Link>
        )}
        <div className="list">
          {SECTIONS.filter((s) => !s.admin || me.role === 'admin').map((s) => (
            <Link key={s.id} to={`/settings/${s.id}`} className="item">
              <div className="thumb">
                <Icon name={s.icon} />
              </div>
              <span className="grow strong">{s.title}</span>
              <Icon name="chevron" size={18} />
            </Link>
          ))}
        </div>
        <button className="btn ghost" onClick={() => void logout()}>
          Sign out
        </button>
      </div>
    </>
  );
}

export function SettingsSection() {
  const { section } = useParams();
  const s = SECTIONS.find((x) => x.id === section);
  const body: Record<string, React.ReactNode> = {
    profile: <Profile />,
    locations: <Locations />,
    shops: <Shops />,
    exclusions: <Exclusions />,
    household: <Household />,
    integrations: <Integrations />,
    backups: <Backups />,
    data: <DataExport />,
    about: <About />,
  };
  return (
    <>
      <TopBar title={s?.title ?? 'Settings'} back="/settings" />
      <div className="page">{body[section ?? ''] ?? <Empty icon="settings" title="Not found" />}</div>
    </>
  );
}

/* ------------------------------ Profile ------------------------------ */

async function savePrefs(prefs: Record<string, unknown>, displayName?: string) {
  try {
    await api('/api/me', { method: 'PATCH', body: { prefs, ...(displayName ? { displayName } : {}) } });
    await refreshMe();
  } catch (e) {
    notify(errorText(e), 'error');
  }
}

function urlBase64ToUint8Array(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function enablePush(): Promise<boolean> {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    notify('Notifications need Mise installed from Chrome over https.', 'error');
    return false;
  }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') {
    notify('Notifications are blocked for Mise in Chrome settings.', 'error');
    return false;
  }
  const reg = await navigator.serviceWorker.ready;
  const { publicKey } = await api<{ publicKey: string }>('/api/push/key');
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
  const j = sub.toJSON();
  await api('/api/push/subscribe', { body: { endpoint: j.endpoint, keys: j.keys } });
  return true;
}

async function disablePush() {
  const reg = await navigator.serviceWorker?.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => undefined);
    await sub.unsubscribe();
  }
}

function Profile() {
  const me = useMe();
  const [name, setName] = useState(me.displayName);
  const [pw, setPw] = useState({ current: '', next: '' });
  return (
    <>
      <div className="card stack lg">
        <Field label="Your name">
          <div className="row">
            <input className="input grow" value={name} onChange={(e) => setName(e.target.value)} />
            {name.trim() && name !== me.displayName && (
              <button className="btn" onClick={() => savePrefs({}, name.trim())}>
                Save
              </button>
            )}
          </div>
        </Field>
        <p className="small soft">{me.email}</p>
      </div>
      <div className="card stack lg">
        <h3>Look and feel</h3>
        <Seg
          label="Theme"
          value={me.prefs.theme ?? 'system'}
          onChange={(v) => savePrefs({ theme: v })}
          options={[
            ['system', 'Match phone'],
            ['light', 'Light'],
            ['dark', 'Dark'],
          ]}
        />
        <Field label="Home screen" group>
          <Seg
            label="Home screen layout"
            value={me.prefs.homeLayout ?? 'photo'}
            onChange={(v) => savePrefs({ homeLayout: v })}
            options={[
              ['photo', 'Photo cards'],
              ['list', 'Simple list'],
            ]}
          />
        </Field>
        <Field label="Usual portions when planning">
          <select className="input" value={me.prefs.defaultPortions ?? 2} onChange={(e) => savePrefs({ defaultPortions: Number(e.target.value) })}>
            {[1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n}>{n}</option>
            ))}
          </select>
        </Field>
      </div>
      <div className="card stack">
        <h3>Notifications</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={!!me.prefs.mealReminders}
            onChange={async (e) => {
              if (e.target.checked) {
                if (await enablePush().catch((err) => (notify(errorText(err), 'error'), false))) await savePrefs({ mealReminders: true });
              } else {
                await disablePush();
                await savePrefs({ mealReminders: false });
              }
            }}
          />
          <span>“Did you make it?” reminder in the evening</span>
        </label>
        <p className="tiny soft">One reminder per planned dinner. None during Holiday Mode. Use by dates are never sent as notifications; they show on the home screen and in Home Assistant.</p>
      </div>
      <form
        className="card stack"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/api/me/password', { body: pw });
            setPw({ current: '', next: '' });
            notify('Password changed. Other devices have been signed out.');
          } catch (err) {
            notify(errorText(err), 'error');
          }
        }}
      >
        <h3>Change password</h3>
        <input className="input" type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} />
        <input className="input" type="password" autoComplete="new-password" placeholder="New password (10+ characters)" aria-label="New password" minLength={10} value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
        <button className="btn secondary" disabled={!pw.current || pw.next.length < 10}>
          Change password
        </button>
      </form>
    </>
  );
}

/* ------------------------------ Locations ---------------------------- */

async function downscale(file: File, max = 1600): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.type === 'image/heic') return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise<Blob>((res) => c.toBlob((b) => res(b ?? file), 'image/jpeg', 0.85));
  } catch {
    return file;
  }
}

export async function uploadPhoto(file: File, kind: 'photo' | 'product' | 'recipe' = 'photo'): Promise<string> {
  const form = new FormData();
  form.append('file', await downscale(file), 'photo.jpg');
  const r = await api<{ id: string }>(`/api/files?kind=${kind}`, { form });
  return r.id;
}

function Locations() {
  const locations = useLocations();
  const [edit, setEdit] = useState<Partial<StorageLocation> | null>(null);
  const move = async (l: StorageLocation, dir: -1 | 1) => {
    const i = locations.indexOf(l);
    const other = locations[i + dir];
    if (!other) return;
    await send('entity.upsert', { entity: 'locations', id: l.id, fields: { sortOrder: i + dir } }, 0);
    await send('entity.upsert', { entity: 'locations', id: other.id, fields: { sortOrder: i } }, 0);
  };
  return (
    <>
      <p className="small soft">Add a photo of each fridge, freezer or cupboard for the home screen.</p>
      <div className="list">
        {locations.map((l, i) => (
          <div key={l.id} className="item">
            {l.photoFileId ? <img className="thumb" src={`/api/files/${l.photoFileId}`} alt="" /> : <div className="thumb"><Icon name={locationIcon(l.kind)} /></div>}
            <button className="grow" style={{ background: 'none', border: 'none', textAlign: 'left', padding: 0, cursor: 'pointer' }} onClick={() => setEdit(l)}>
              <div className="strong">{l.name}</div>
              <div className="tiny soft">{l.kind}</div>
            </button>
            <button className="icon-btn" aria-label={`Move ${l.name} up`} disabled={i === 0} onClick={() => move(l, -1)}>
              <Icon name="back" size={18} style={{ transform: 'rotate(90deg)' }} />
            </button>
          </div>
        ))}
      </div>
      <button className="btn secondary" onClick={() => setEdit({ kind: 'cupboard', name: '' })}>
        <Icon name="plus" size={18} /> Add a storage place
      </button>
      <LocationSheet loc={edit} onClose={() => setEdit(null)} count={locations.length} />
    </>
  );
}

function LocationSheet({ loc, onClose, count }: { loc: Partial<StorageLocation> | null; onClose: () => void; count: number }) {
  const [f, setF] = useState(loc);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    setF(loc);
  }, [loc]);
  if (!loc || !f) return null;
  const save = async () => {
    if (!f.name?.trim()) return;
    const r = await send('entity.upsert', { entity: 'locations', id: loc.id ?? uuid(), fields: { name: f.name.trim(), kind: f.kind ?? 'other', photoFileId: f.photoFileId ?? null, ...(loc.id ? {} : { sortOrder: count }) } }, 3000);
    if (r && !r.ok) return notify(r.error ?? 'Could not save', 'error');
    onClose();
  };
  const remove = async () => {
    const r = await send('entity.delete', { entity: 'locations', id: loc.id! }, 4000);
    if (r && !r.ok) return notify(r.error ?? 'Could not delete', 'error');
    onClose();
  };
  return (
    <Sheet open onClose={onClose} title={loc.id ? 'Edit storage place' : 'New storage place'}>
      <Field label="Name">
        <input className="input" value={f.name ?? ''} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="e.g. Garage freezer" />
      </Field>
      <Field label="Type">
        <select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as LocationKind })}>
          <option value="fridge">Fridge</option>
          <option value="freezer">Freezer</option>
          <option value="cupboard">Cupboard</option>
          <option value="other">Other</option>
        </select>
      </Field>
      <input
        ref={file}
        type="file"
        accept="image/*"
        hidden
        onChange={async (e) => {
          const fl = e.target.files?.[0];
          if (!fl) return;
          setBusy(true);
          try {
            setF({ ...f, photoFileId: await uploadPhoto(fl) });
          } catch (err) {
            notify(errorText(err), 'error');
          } finally {
            setBusy(false);
          }
        }}
      />
      {f.photoFileId && <img src={`/api/files/${f.photoFileId}`} alt="" className="hero" />}
      <div className="row">
        <button className="btn secondary grow" disabled={busy} onClick={() => file.current?.click()}>
          <Icon name="camera" size={18} /> {busy ? 'Uploading…' : f.photoFileId ? 'Change photo' : 'Add a photo'}
        </button>
        {f.photoFileId && (
          <button className="btn ghost" onClick={() => setF({ ...f, photoFileId: null })}>
            Remove
          </button>
        )}
      </div>
      <button className="btn block" onClick={save}>
        Save
      </button>
      {loc.id && (
        <button className="btn ghost" onClick={remove}>
          Delete (only when empty)
        </button>
      )}
    </Sheet>
  );
}

/* -------------------------------- Shops ------------------------------ */

function Shops() {
  const retailers = useRetailers();
  const [name, setName] = useState('');
  const move = async (i: number, dir: -1 | 1) => {
    const a = retailers[i];
    const b = retailers[i + dir];
    if (!a || !b) return;
    await send('entity.upsert', { entity: 'retailers', id: a.id, fields: { sortOrder: i + dir } }, 0);
    await send('entity.upsert', { entity: 'retailers', id: b.id, fields: { sortOrder: i } }, 0);
  };
  return (
    <>
      <p className="small soft">The order here is the order shops appear on the shopping list.</p>
      <div className="list">
        {retailers.map((r, i) => (
          <div key={r.id} className="item">
            <span className="grow strong">{r.name}</span>
            <button className="icon-btn" aria-label={`Move ${r.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
              <Icon name="back" size={18} style={{ transform: 'rotate(90deg)' }} />
            </button>
            <button className="icon-btn" aria-label={`Move ${r.name} down`} disabled={i === retailers.length - 1} onClick={() => move(i, 1)}>
              <Icon name="back" size={18} style={{ transform: 'rotate(-90deg)' }} />
            </button>
            {r.isCustom && (
              <button className="icon-btn" aria-label={`Remove ${r.name}`} onClick={() => send('entity.delete', { entity: 'retailers', id: r.id })}>
                <Icon name="trash" size={18} />
              </button>
            )}
          </div>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          void send('entity.upsert', { entity: 'retailers', id: uuid(), fields: { name: name.trim(), sortOrder: retailers.length, isCustom: true } }, 0);
          setName('');
        }}
      >
        <input className="input grow" placeholder="Add a shop" aria-label="Shop name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn" disabled={!name.trim()}>
          Add
        </button>
      </form>
    </>
  );
}

/* ----------------------------- Exclusions ---------------------------- */

const KINDS: [ExclusionKind, string, string][] = [
  ['allergy', 'Allergy', 'Never suggested'],
  ['intolerance', 'Intolerance', 'Never suggested'],
  ['exclusion', "Don't eat", 'Never suggested'],
  ['dislike', 'Dislike', 'Avoided where possible'],
];

function Exclusions() {
  const view = useView();
  const me = useMe();
  const members = useMembers();
  const list = rows(view, 'exclusions');
  const [term, setTerm] = useState('');
  const [kind, setKind] = useState<ExclusionKind>('dislike');
  const [who, setWho] = useState('');
  const whoName = (id: string | null) => (id === null ? 'Everyone' : id === me.id ? 'You' : members.find((m) => m.id === id)?.displayName ?? 'Someone');
  return (
    <>
      <p className="small soft">Recipes containing these are flagged. Allergies, intolerances and “don't eat” are never suggested by the assistant.</p>
      <div className="list">
        {list.map((x) => (
          <div key={x.id} className="item">
            <div className="grow">
              <div className="strong">{x.term}</div>
              <div className="tiny soft">
                {KINDS.find((k) => k[0] === x.kind)?.[1]} · {whoName(x.userId)}
              </div>
            </div>
            <button className="icon-btn" aria-label={`Remove ${x.term}`} onClick={() => send('entity.delete', { entity: 'exclusions', id: x.id })}>
              <Icon name="trash" size={18} />
            </button>
          </div>
        ))}
        {list.length === 0 && <p className="soft small" style={{ padding: 16 }}>None yet.</p>}
      </div>
      <div className="card stack lg">
        <Field label="Ingredient">
          <input className="input" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="e.g. mushrooms" />
        </Field>
        <div className="grid2">
          <Field label="Type">
            <select className="input" value={kind} onChange={(e) => setKind(e.target.value as ExclusionKind)}>
              {KINDS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Who">
            <select className="input" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Everyone</option>
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <button
          className="btn"
          disabled={!term.trim()}
          onClick={() => {
            void send('entity.upsert', { entity: 'exclusions', id: uuid(), fields: { term: term.trim(), kind, userId: who || null } }, 0);
            setTerm('');
          }}
        >
          Add
        </button>
      </div>
    </>
  );
}

/* ----------------------------- Household ----------------------------- */

function Household() {
  const me = useMe();
  const members = useMembers();
  const [invite, setInvite] = useState<{ code: string; expiresAt: string } | null>(null);
  const make = async () => {
    try {
      setInvite(await api('/api/invites', { method: 'POST' }));
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };
  const setRole = async (id: string, role: 'admin' | 'member') => {
    try {
      await api(`/api/members/${id}/role`, { body: { role } });
      await requestSync();
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };
  const link = invite ? `${location.origin}/join?code=${invite.code}` : '';
  return (
    <>
      <div className="list">
        {members.map((m) => (
          <div key={m.id} className="item">
            <div className="thumb">{m.displayName.slice(0, 1)}</div>
            <div className="grow">
              <div className="strong">
                {m.displayName}
                {m.id === me.id ? ' (you)' : ''}
              </div>
              <div className="tiny soft">{m.role === 'admin' ? 'Admin' : 'Member'}</div>
            </div>
            {me.role === 'admin' && m.id !== me.id && (
              <button className="btn ghost sm" onClick={() => setRole(m.id, m.role === 'admin' ? 'member' : 'admin')}>
                {m.role === 'admin' ? 'Make member' : 'Make admin'}
              </button>
            )}
          </div>
        ))}
      </div>
      {me.role === 'admin' && (
        <div className="card stack">
          <h3>Invite someone</h3>
          <p className="small soft">The code works once and lasts 7 days.</p>
          {invite ? (
            <>
              <div className="center" style={{ fontSize: 28, fontFamily: 'var(--font-head)', fontWeight: 700, letterSpacing: '0.12em' }}>
                {invite.code}
              </div>
              <button
                className="btn secondary"
                onClick={async () => {
                  if (navigator.share) await navigator.share({ title: 'Join our Mise kitchen', text: `Invite code ${invite.code}`, url: link }).catch(() => undefined);
                  else {
                    await navigator.clipboard?.writeText(link);
                    notify('Link copied');
                  }
                }}
              >
                <Icon name="share" size={18} /> Share the invite link
              </button>
            </>
          ) : (
            <button className="btn" onClick={make}>
              Create an invite code
            </button>
          )}
        </div>
      )}
    </>
  );
}

/* ---------------------------- Integrations --------------------------- */

interface Integrations {
  openFoodFacts: { enabled: boolean };
  paperless: { enabled: boolean; url: string; deleteAfterImport: boolean };
  ai: { enabled: boolean; provider: 'anthropic' | 'openai_compatible'; model: string; baseUrl: string };
  homeAssistant: { enabled: boolean; tokenId: string | null };
  receipts: { retentionDays: number | null };
  budget: { minSaving: number };
  notifications: { mealReminderHour: number };
  secretsSet: { paperlessToken: boolean; aiKey: boolean };
}

function Integrations() {
  const [s, setS] = useState<Integrations | null>(null);
  const [paperlessToken, setPaperlessToken] = useState('');
  const [aiKey, setAiKey] = useState('');
  const [haToken, setHaToken] = useState<string | null>(null);
  const [test, setTest] = useState<string | null>(null);
  useEffect(() => {
    api<Integrations>('/api/settings/integrations').then(setS, (e) => notify(errorText(e), 'error'));
  }, []);
  if (!s) return <p className="soft">Loading…</p>;
  const save = async (patch: Partial<Integrations> & { paperless?: Integrations['paperless'] & { token?: string }; ai?: Integrations['ai'] & { apiKey?: string } }) => {
    try {
      const { secretsSet: _x, homeAssistant, ...rest } = { ...s, ...patch };
      const next = await api<Integrations>('/api/settings/integrations', { method: 'PUT', body: { ...rest, homeAssistant: { enabled: homeAssistant.enabled } } });
      setS(next);
      notify('Saved');
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };
  const makeHaToken = async () => {
    try {
      const r = await api<{ token: string }>('/api/tokens', { body: { name: 'Home Assistant', scopes: ['ha'] } });
      setHaToken(r.token);
      if (!s.homeAssistant.enabled) await save({ homeAssistant: { ...s.homeAssistant, enabled: true } });
    } catch (e) {
      notify(errorText(e), 'error');
    }
  };
  return (
    <>
      <div className="card stack">
        <div className="row between">
          <h3>Open Food Facts</h3>
          <input type="checkbox" aria-label="Use Open Food Facts" checked={s.openFoodFacts.enabled} onChange={(e) => save({ openFoodFacts: { enabled: e.target.checked } })} style={{ width: 22, height: 22, accentColor: 'var(--primary)' }} />
        </div>
        <p className="small soft">Looks up product names and photos when you scan a barcode Mise hasn't seen. Only the barcode number is sent.</p>
      </div>

      <div className="card stack lg">
        <div className="row between">
          <h3>Paperless-ngx (receipt reading)</h3>
          <input type="checkbox" aria-label="Use Paperless-ngx" checked={s.paperless.enabled} onChange={(e) => save({ paperless: { ...s.paperless, enabled: e.target.checked } })} style={{ width: 22, height: 22, accentColor: 'var(--primary)' }} />
        </div>
        <Field label="Paperless address" hint="As Mise's server reaches it, e.g. http://192.168.1.20:8000">
          <input className="input" value={s.paperless.url} onChange={(e) => setS({ ...s, paperless: { ...s.paperless, url: e.target.value } })} />
        </Field>
        <Field label="API token" hint={s.secretsSet.paperlessToken ? 'A token is saved. Type a new one to replace it.' : 'From your Paperless profile page.'}>
          <input className="input" type="password" value={paperlessToken} onChange={(e) => setPaperlessToken(e.target.value)} autoComplete="off" />
        </Field>
        <label className="check">
          <input type="checkbox" checked={s.paperless.deleteAfterImport} onChange={(e) => setS({ ...s, paperless: { ...s.paperless, deleteAfterImport: e.target.checked } })} />
          <span>Delete the document from Paperless after reading</span>
        </label>
        <div className="grid2">
          <button
            className="btn secondary"
            onClick={async () => {
              setTest('Testing…');
              try {
                const r = await api<{ ok: boolean; message: string }>('/api/settings/paperless/test', { method: 'POST' });
                setTest(r.message);
              } catch (e) {
                setTest(errorText(e));
              }
            }}
          >
            Test
          </button>
          <button className="btn" onClick={() => (void save({ paperless: { ...s.paperless, ...(paperlessToken ? { token: paperlessToken } : {}) } }), setPaperlessToken(''))}>
            Save
          </button>
        </div>
        {test && <p className="small">{test}</p>}
      </div>

      <div className="card stack lg">
        <div className="row between">
          <h3>Kitchen assistant</h3>
          <input type="checkbox" aria-label="Use the kitchen assistant" checked={s.ai.enabled} onChange={(e) => save({ ai: { ...s.ai, enabled: e.target.checked } })} style={{ width: 22, height: 22, accentColor: 'var(--primary)' }} />
        </div>
        <p className="small soft">Answers questions about your kitchen and suggests recipes or shopping. It can't change anything; you confirm every suggestion. Your household data is sent to the provider you choose.</p>
        <Seg
          value={s.ai.provider}
          onChange={(v) => setS({ ...s, ai: { ...s.ai, provider: v, model: v === 'anthropic' ? 'claude-opus-5-5' : s.ai.model } })}
          options={[
            ['anthropic', 'Claude (Anthropic)'],
            ['openai_compatible', 'Local server'],
          ]}
        />
        <Field label="Model">
          <input className="input" value={s.ai.model} onChange={(e) => setS({ ...s, ai: { ...s.ai, model: e.target.value } })} />
        </Field>
        {s.ai.provider === 'openai_compatible' && (
          <Field label="Server address" hint="An OpenAI-compatible endpoint such as Ollama, e.g. http://192.168.1.20:11434/v1">
            <input className="input" value={s.ai.baseUrl} onChange={(e) => setS({ ...s, ai: { ...s.ai, baseUrl: e.target.value } })} />
          </Field>
        )}
        <Field label="API key" hint={s.secretsSet.aiKey ? 'A key is saved. Type a new one to replace it.' : s.ai.provider === 'anthropic' ? 'From console.anthropic.com.' : 'Leave blank if your server has none.'}>
          <input className="input" type="password" value={aiKey} onChange={(e) => setAiKey(e.target.value)} autoComplete="off" />
        </Field>
        <button className="btn" onClick={() => (void save({ ai: { ...s.ai, ...(aiKey ? { apiKey: aiKey } : {}) } }), setAiKey(''))}>
          Save
        </button>
      </div>

      <div className="card stack lg">
        <div className="row between">
          <h3>Home Assistant</h3>
          <input type="checkbox" aria-label="Allow Home Assistant" checked={s.homeAssistant.enabled} onChange={(e) => save({ homeAssistant: { ...s.homeAssistant, enabled: e.target.checked } })} style={{ width: 22, height: 22, accentColor: 'var(--primary)' }} />
        </div>
        <p className="small soft">Install the Mise integration in Home Assistant (see the README), then paste this server's address and a token.</p>
        {haToken ? (
          <div className="card warn stack">
            <p className="small strong">Copy this token now. It won't be shown again.</p>
            <code style={{ wordBreak: 'break-all' }}>{haToken}</code>
            <button className="btn secondary sm" onClick={() => navigator.clipboard?.writeText(haToken).then(() => notify('Copied'))}>
              Copy
            </button>
          </div>
        ) : (
          <button className="btn secondary" onClick={makeHaToken}>
            Create a Home Assistant token
          </button>
        )}
        <TokenList />
      </div>

      <div className="card stack lg">
        <h3>Other</h3>
        <Field label="Keep receipt photos for (days)" hint="Leave blank to keep them forever.">
          <input className="input" inputMode="numeric" value={s.receipts.retentionDays ?? ''} onChange={(e) => setS({ ...s, receipts: { retentionDays: e.target.value ? Number(e.target.value) : null } })} />
        </Field>
        <Field label="Meal reminder time">
          <select className="input" value={s.notifications.mealReminderHour} onChange={(e) => setS({ ...s, notifications: { mealReminderHour: Number(e.target.value) } })}>
            {Array.from({ length: 12 }, (_, i) => i + 12).map((h) => (
              <option key={h} value={h}>
                {h}:00
              </option>
            ))}
          </select>
        </Field>
        <button className="btn" onClick={() => save({})}>
          Save
        </button>
      </div>
    </>
  );
}

function TokenList() {
  const [tokens, setTokens] = useState<{ id: string; name: string; scopes: string[]; createdAt: string; lastUsedAt: string | null }[]>([]);
  const load = () => api<typeof tokens>('/api/tokens').then(setTokens, () => undefined);
  useEffect(() => {
    void load();
  }, []);
  if (!tokens.length) return null;
  return (
    <div className="list">
      {tokens.map((t) => (
        <div key={t.id} className="item">
          <div className="grow">
            <div className="strong">{t.name}</div>
            <div className="tiny soft">{t.lastUsedAt ? `Last used ${timeAgo(t.lastUsedAt)}` : 'Not used yet'}</div>
          </div>
          <button className="btn ghost sm" onClick={() => api(`/api/tokens/${t.id}`, { method: 'DELETE' }).then(load)}>
            Revoke
          </button>
        </div>
      ))}
    </div>
  );
}

/* ------------------------------ Backups ------------------------------ */

interface BackupRow {
  id: string;
  createdAt: string;
  kind: string;
  status: string;
  size: number | null;
  verified: boolean | null;
  error: string | null;
}

function Backups() {
  const [list, setList] = useState<BackupRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [restore, setRestore] = useState<BackupRow | null>(null);
  const [typed, setTyped] = useState('');
  const load = () => api<BackupRow[]>('/api/backups').then(setList, (e) => notify(errorText(e), 'error'));
  useEffect(() => {
    void load();
  }, []);
  const run = async () => {
    setBusy(true);
    try {
      await api('/api/backups', { method: 'POST' });
      notify('Backup made');
      await load();
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const doRestore = async () => {
    if (!restore) return;
    setBusy(true);
    try {
      const r = await api<{ message: string }>(`/api/backups/${restore.id}/restore`, { body: { confirm: 'RESTORE' } });
      notify(r.message);
      setRestore(null);
      await clearLocal();
      await requestSync();
    } catch (e) {
      notify(errorText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <p className="small soft">Mise backs up every night and before every update. Backups are saved in the Mise data folder on Unraid; copy that folder off the server too (see the README).</p>
      <button className="btn" disabled={busy} onClick={run}>
        {busy ? 'Working…' : 'Back up now'}
      </button>
      <div className="list">
        {list.map((b) => (
          <div key={b.id} className="item" style={{ flexWrap: 'wrap' }}>
            <div className="grow">
              <div className="strong">{new Date(b.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</div>
              <div className="tiny soft">
                {b.kind} · {b.status === 'ok' ? `${((b.size ?? 0) / 1024 / 1024).toFixed(1)} MB` : b.error ?? b.status}
                {b.verified ? ' · verified' : ''}
              </div>
            </div>
            {b.status === 'ok' && (
              <div className="row">
                <button className="btn ghost sm" onClick={() => api<{ verified: boolean }>(`/api/backups/${b.id}/verify`, { method: 'POST' }).then((r) => (notify(r.verified ? 'Backup checked: it can be restored' : 'This backup looks damaged', r.verified ? 'info' : 'error'), load()))}>
                  Check
                </button>
                <a className="btn ghost sm" href={`/api/backups/${b.id}/download`}>
                  Download
                </a>
                <button className="btn ghost sm" onClick={() => (setRestore(b), setTyped(''))}>
                  Restore
                </button>
              </div>
            )}
          </div>
        ))}
        {list.length === 0 && <p className="soft small" style={{ padding: 16 }}>No backups yet.</p>}
      </div>
      <Sheet open={!!restore} onClose={() => setRestore(null)} title="Restore this backup?">
        <p className="small">Everything goes back to how it was at {restore && new Date(restore.createdAt).toLocaleString('en-GB')}. Changes since then are lost. Mise makes a fresh backup first, so you can undo this.</p>
        <Field label="Type RESTORE to confirm">
          <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" />
        </Field>
        <button className="btn danger block" disabled={typed !== 'RESTORE' || busy} onClick={doRestore}>
          {busy ? 'Restoring…' : 'Restore'}
        </button>
      </Sheet>
    </>
  );
}

/* ------------------------------- Export ------------------------------ */

function DataExport() {
  return (
    <>
      <p className="small soft">Download everything as one JSON file, or one table at a time as CSV for a spreadsheet.</p>
      <a className="btn" href="/api/export" download>
        Download everything (JSON)
      </a>
      <div className="list">
        {ENTITY_NAMES.filter((e) => e !== 'members').map((e) => (
          <a key={e} className="item" href={`/api/export/csv/${e}`} download>
            <span className="grow">{e.replace(/([A-Z])/g, ' $1').toLowerCase()}</span>
            <span className="small soft">CSV</span>
          </a>
        ))}
      </div>
    </>
  );
}

/* -------------------------------- About ------------------------------ */

interface SystemInfo {
  version: string;
  latest: { version: string; name: string; notes: string; url: string; publishedAt: string } | null;
  updateAvailable: boolean;
  lastBackup: { createdAt: string; status: string } | null;
}

function About() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const lastSync = useStore((s) => s.lastSyncAt);
  const pending = useStore((s) => s.pending);
  const status = useStore((s) => s.status);
  const [ask, node] = useConfirm();
  useEffect(() => {
    api<SystemInfo>('/api/system').then(setInfo, () => undefined);
  }, []);
  const counts = useMemo(() => {
    const v = getState().view;
    return ENTITY_NAMES.map((e) => [e, v[e].size] as const).filter(([, n]) => n > 0);
  }, []);
  return (
    <>
      <div className="card stack">
        <div className="row between">
          <span>Version</span>
          <span className="strong">{info?.version ?? '…'}</span>
        </div>
        {info?.lastBackup && (
          <div className="row between small">
            <span>Last backup</span>
            <span>{timeAgo(info.lastBackup.createdAt)}</span>
          </div>
        )}
        <div className="row between small">
          <span>Last sync</span>
          <span>{lastSync ? timeAgo(lastSync) : 'never'}</span>
        </div>
        <div className="row between small">
          <span>Waiting to sync</span>
          <span>{pending}</span>
        </div>
        <div className="row between small">
          <span>Connection</span>
          <span>{status === 'offline' ? 'Offline' : status === 'error' ? 'Server problem' : 'OK'}</span>
        </div>
      </div>
      {info?.updateAvailable && info.latest && (
        <div className="card tint stack">
          <h3>Mise {info.latest.version} is available</h3>
          {info.latest.notes && <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{info.latest.notes.slice(0, 1200)}</p>}
          <p className="small">To update: in Unraid, open the Docker tab, click the Mise icon and choose “Force update”. Mise backs up before changing anything.</p>
          <a href={info.latest.url} target="_blank" rel="noreferrer" className="small">
            Release notes
          </a>
        </div>
      )}
      <button className="btn secondary" onClick={() => requestSync()}>
        <Icon name="refresh" size={18} /> Sync now
      </button>
      <button
        className="btn ghost"
        onClick={async () => {
          if (await ask('Reload all data on this phone?', { body: <p className="small">Clears this phone's copy and downloads it again. {pending ? `${pending} unsynced change${pending === 1 ? '' : 's'} will be lost.` : 'Nothing unsynced will be lost.'}</p>, ok: 'Reload', danger: pending > 0 })) {
            await clearLocal();
            await requestSync();
            notify('Reloaded');
          }
        }}
      >
        Reload data on this phone
      </button>
      <details className="small soft">
        <summary>Data on this phone</summary>
        <ul>
          {counts.map(([e, n]) => (
            <li key={e}>
              {e}: {n}
            </li>
          ))}
        </ul>
      </details>
      <p className="tiny soft">Food-safety notes follow UK Food Standards Agency guidance and link to it. Product data from Open Food Facts is available under the ODbL.</p>
      {node}
    </>
  );
}
