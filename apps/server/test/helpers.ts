import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { createDb, runMigrations } from '../src/db/index.js';
import { ChangeHub } from '../src/lib/hub.js';

export const uuid = () => crypto.randomUUID();

export async function freshApp() {
  const { db, pool } = createDb(process.env.DATABASE_URL);
  await db.execute(sql`drop schema if exists public cascade`);
  await db.execute(sql`drop schema if exists drizzle cascade`);
  await db.execute(sql`create schema public`);
  await runMigrations(db);
  const hub = new ChangeHub(process.env.DATABASE_URL!);
  const app = await buildApp(db, hub, { logger: !!process.env.TEST_LOG, serveWeb: false });
  return { app, db, close: async () => { await app.close(); await pool.end(); } };
}

export class Client {
  cookie = '';
  constructor(private app: FastifyInstance) {}
  async req(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) {
    const res = await this.app.inject({ method, url, payload: payload as never, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...headers } });
    const set = res.headers['set-cookie'];
    if (set) this.cookie = (Array.isArray(set) ? set : [set]).map((c) => c.split(';')[0]).join('; ');
    let body: any = res.body;
    try { body = JSON.parse(res.body); } catch { /* text */ }
    return { status: res.statusCode, body };
  }
  async cmd(type: string, payload: unknown, id = uuid()) {
    const r = await this.req('POST', '/api/commands', { commands: [{ id, type, payload, createdAt: new Date().toISOString() }] });
    if (r.status !== 200) throw new Error(`commands failed ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.results[0];
  }
  async snapshot() {
    const r = await this.req('GET', '/api/sync?since=0');
    const by: Record<string, any[]> = {};
    for (const c of r.body.changes) (by[c.entity] ??= []).push(c.row);
    return { ...r.body, by };
  }
}

export async function setupHousehold(app: FastifyInstance) {
  const c = new Client(app);
  const r = await c.req('POST', '/api/setup', { householdName: 'Home', displayName: 'Lee', email: 'lee@example.com', password: 'correct horse battery' });
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  return c;
}
