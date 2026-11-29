import Dexie, { type Table } from 'dexie';
import { useSyncExternalStore } from 'react';
import type { CommandResult, CommandType, CommandPayload, EntityName, SyncResponse, SyncedRow } from '@mise/shared';
import { api, ApiError, OfflineError } from './api';
import { uuid } from './ids';
import { emptyTables, replay, type PendingCommand, type Tables } from './optimistic';

export interface Me {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'member';
  prefs: { theme?: 'system' | 'light' | 'dark'; homeLayout?: 'photo' | 'list'; mealReminders?: boolean; plannerView?: 'week' | 'list'; defaultPortions?: number };
  householdId: string;
  householdName: string;
}

interface RowRecord {
  entity: EntityName;
  id: string;
  row: SyncedRow;
}

class LocalDb extends Dexie {
  rows!: Table<RowRecord, [EntityName, string]>;
  outbox!: Table<PendingCommand, string>;
  meta!: Table<{ key: string; value: unknown }, string>;
  constructor() {
    super('mise');
    this.version(1).stores({ rows: '[entity+id], entity', outbox: 'id, seq', meta: 'key' });
  }
}

export type SyncStatus = 'idle' | 'syncing' | 'offline' | 'error';

export interface Notice {
  id: string;
  kind: 'error' | 'confirm' | 'info';
  text: string;
  /** For needs_confirmation: the command to resend with acknowledgedWarning. */
  command?: PendingCommand;
}

interface State {
  ready: boolean;
  me: Me | null;
  loggedOut: boolean;
  view: Tables;
  pending: number;
  status: SyncStatus;
  lastSyncAt: string | null;
  notices: Notice[];
  /** True once this phone holds a copy of the household's data. */
  hasData: boolean;
}

const ldb = new LocalDb();
let server: Tables = emptyTables();
let outbox: PendingCommand[] = [];
let cursor = 0;
let epoch: string | null = null;
let seq = 0;
const waiters = new Map<string, (r: CommandResult | null) => void>();

let state: State = { ready: false, me: null, loggedOut: false, view: server, pending: 0, status: 'idle', lastSyncAt: null, notices: [], hasData: false };
const listeners = new Set<() => void>();

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function recompute() {
  set({ view: replay(server, outbox, state.me?.id ?? null, state.me?.householdId ?? ''), pending: outbox.filter((c) => !c.acked).length });
}

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => sel(state),
  );
}
export const useView = () => useStore((s) => s.view);
export const useMe = () => useStore((s) => s.me)!;
export const getState = () => state;

/* ------------------------------ Startup ------------------------------ */

export async function boot() {
  try {
    const [rows, ob, meta] = await Promise.all([ldb.rows.toArray(), ldb.outbox.orderBy('seq').toArray(), ldb.meta.toArray()]);
    const m = new Map(meta.map((x) => [x.key, x.value]));
    for (const r of rows) (server[r.entity] as Map<string, SyncedRow>)?.set(r.id, r.row);
    outbox = ob;
    seq = ob.reduce((a, c) => Math.max(a, c.seq), 0);
    cursor = (m.get('cursor') as number) ?? 0;
    epoch = (m.get('epoch') as string) ?? null;
    set({ me: (m.get('me') as Me) ?? null, lastSyncAt: (m.get('lastSyncAt') as string) ?? null, hasData: cursor > 0 });
  } catch {
    /* IndexedDB unavailable (private mode): run from memory */
  }
  recompute();
  try {
    const me = await api<Me>('/api/me');
    await ldb.meta.put({ key: 'me', value: me });
    // A different account on this phone: start clean.
    if (state.me && state.me.householdId !== me.householdId) await clearLocal();
    set({ me, loggedOut: false });
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      set({ loggedOut: true, me: null });
    }
    // Offline: keep the cached account.
  }
  set({ ready: true });
  if (state.me) {
    recompute();
    startLive();
    void requestSync();
  }
}

export async function clearLocal() {
  server = emptyTables();
  outbox = [];
  cursor = 0;
  epoch = null;
  set({ hasData: false });
  await Promise.all([ldb.rows.clear(), ldb.outbox.clear(), ldb.meta.clear()]).catch(() => undefined);
  recompute();
}

export async function afterLogin() {
  const me = await api<Me>('/api/me');
  if (state.me?.householdId !== me.householdId) await clearLocal();
  await ldb.meta.put({ key: 'me', value: me }).catch(() => undefined);
  set({ me, loggedOut: false });
  startLive();
  await requestSync();
}

export async function refreshMe() {
  const me = await api<Me>('/api/me');
  await ldb.meta.put({ key: 'me', value: me }).catch(() => undefined);
  set({ me });
}

export async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  stopLive();
  await clearLocal();
  set({ me: null, loggedOut: true });
}

/* ------------------------------ Commands ----------------------------- */

/**
 * Queues a change. It shows on screen straight away and is sent when there is
 * a connection. The promise resolves with the server's result when it arrives
 * within `waitMs`, or null if it is still queued (for example, offline).
 */
export async function send<T extends CommandType>(type: T, payload: CommandPayload<T>, waitMs = 4000): Promise<CommandResult | null> {
  const cmd: PendingCommand = { id: uuid(), seq: ++seq, type, payload, createdAt: new Date().toISOString() };
  outbox.push(cmd);
  await ldb.outbox.put(cmd).catch(() => undefined);
  recompute();
  const p = new Promise<CommandResult | null>((resolve) => {
    waiters.set(cmd.id, resolve);
    setTimeout(() => {
      if (waiters.delete(cmd.id)) resolve(null);
    }, waitMs);
  });
  void requestSync();
  return p;
}

export function dismissNotice(id: string) {
  set({ notices: state.notices.filter((n) => n.id !== id) });
}

export function notify(text: string, kind: Notice['kind'] = 'info') {
  const n = { id: uuid(), kind, text };
  set({ notices: [...state.notices, n] });
  if (kind === 'info') setTimeout(() => dismissNotice(n.id), 3500);
}

/** Resend a command the server asked to be confirmed (a food-safety warning). */
export async function confirmNotice(n: Notice) {
  dismissNotice(n.id);
  if (n.command) await send(n.command.type, { ...(n.command.payload as object), acknowledgedWarning: true } as never);
}

/* -------------------------------- Sync ------------------------------- */

let running: Promise<void> | null = null;
let again = false;
let backoff = 2000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

export function requestSync(): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await syncOnce();
    } while (again);
  })().finally(() => {
    running = null;
  });
  return running;
}

async function syncOnce() {
  if (!state.me) return;
  set({ status: 'syncing' });
  try {
    await flush();
    await pull();
    backoff = 2000;
    const now = new Date().toISOString();
    set({ status: 'idle', lastSyncAt: now });
    await ldb.meta.put({ key: 'lastSyncAt', value: now }).catch(() => undefined);
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) {
      stopLive();
      set({ loggedOut: true, status: 'idle' });
      return;
    }
    set({ status: e instanceof OfflineError ? 'offline' : 'error' });
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(() => void requestSync(), backoff);
    backoff = Math.min(backoff * 2, 60000);
  }
}

async function flush() {
  for (;;) {
    const batch = outbox.filter((c) => !c.acked).slice(0, 50);
    if (!batch.length) return;
    const res = await api<{ results: CommandResult[] }>('/api/commands', {
      body: { commands: batch.map(({ id, type, payload, createdAt }) => ({ id, type, payload, createdAt })) },
    });
    const notices: Notice[] = [];
    for (const r of res.results) {
      const cmd = outbox.find((c) => c.id === r.id);
      if (!cmd) continue;
      if (r.ok) {
        cmd.acked = true;
        await ldb.outbox.put(cmd).catch(() => undefined);
      } else {
        // The server refused it: drop it so the screen shows the real state.
        outbox = outbox.filter((c) => c.id !== r.id);
        await ldb.outbox.delete(r.id).catch(() => undefined);
        if (!waiters.has(r.id)) {
          notices.push(r.code === 'needs_confirmation' ? { id: uuid(), kind: 'confirm', text: r.error ?? 'Please confirm', command: cmd } : { id: uuid(), kind: 'error', text: r.error ?? 'A change could not be saved' });
        }
      }
      const w = waiters.get(r.id);
      if (w) {
        waiters.delete(r.id);
        w(r);
      }
    }
    if (notices.length) set({ notices: [...state.notices, ...notices] });
    recompute();
  }
}

async function pull() {
  const ackedBefore = new Set(outbox.filter((c) => c.acked).map((c) => c.id));
  for (let guard = 0; guard < 200; guard++) {
    const res = await api<SyncResponse & { epoch: string }>(`/api/sync?since=${cursor}${epoch ? `&epoch=${encodeURIComponent(epoch)}` : ''}`);
    const puts: RowRecord[] = [];
    if (res.reset) {
      server = emptyTables();
      await ldb.rows.clear().catch(() => undefined);
    }
    const nextServer = { ...server } as Tables;
    const cloned = new Set<EntityName>();
    for (const c of res.changes) {
      if (!nextServer[c.entity]) continue;
      if (!cloned.has(c.entity)) {
        (nextServer as Record<string, unknown>)[c.entity] = new Map(nextServer[c.entity] as Map<string, SyncedRow>);
        cloned.add(c.entity);
      }
      const t = nextServer[c.entity] as Map<string, SyncedRow>;
      if (c.row) {
        t.set(c.id, c.row);
        puts.push({ entity: c.entity, id: c.id, row: c.row });
      }
    }
    server = nextServer;
    cursor = res.cursor;
    epoch = res.epoch;
    await ldb.transaction('rw', ldb.rows, ldb.meta, async () => {
      if (puts.length) await ldb.rows.bulkPut(puts);
      await ldb.meta.bulkPut([
        { key: 'cursor', value: cursor },
        { key: 'epoch', value: epoch },
      ]);
    }).catch(() => undefined);
    if (!res.more) break;
  }
  // These commands are now part of the server's rows.
  outbox = outbox.filter((c) => !ackedBefore.has(c.id));
  await ldb.outbox.bulkDelete([...ackedBefore]).catch(() => undefined);
  if (!state.hasData) set({ hasData: true });
  recompute();
}

/* ------------------------------ Live updates ------------------------- */

let es: EventSource | null = null;
let poll: ReturnType<typeof setInterval> | null = null;

function startLive() {
  if (es) return;
  try {
    es = new EventSource('/api/events');
    es.addEventListener('changes', () => void requestSync());
    es.addEventListener('hello', () => void requestSync());
  } catch {
    es = null;
  }
  poll = setInterval(() => void requestSync(), 60000);
}

function stopLive() {
  es?.close();
  es = null;
  if (poll) clearInterval(poll);
  poll = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => void requestSync());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void requestSync();
  });
}

/* ------------------------------ Selectors ---------------------------- */

export function rows<K extends EntityName>(view: Tables, e: K) {
  return [...view[e].values()].filter((r) => !r.deleted) as Tables[K] extends Map<string, infer R> ? R[] : never;
}
