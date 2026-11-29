import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { CommandEnvelope } from '@mise/shared';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { runCommand, systemWrite } from '../commands/index.js';
import {
  checkPassword,
  createSession,
  hashPassword,
  requireAdmin,
  requireAuth,
  requireScope,
  requireUser,
  SESSION_COOKIE,
  validatePassword,
} from '../lib/auth.js';
import { inviteCode, sha256 } from '../lib/crypto.js';
import { AppError, badRequest } from '../lib/errors.js';
import { insertRow, readChanges, snapshot, updateRow } from '../lib/sync.js';
import { seedHousehold } from '../services/seed.js';
import { syncEpoch } from '../services/backup.js';
import type { ChangeHub } from '../lib/hub.js';

const email = z.string().trim().toLowerCase().email().max(200);
const displayName = z.string().trim().min(1).max(60);

export function coreRoutes(app: FastifyInstance, db: DB, hub: ChangeHub) {
  /* ------------------------------ Setup ------------------------------ */

  app.get('/api/setup/status', async () => {
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(s.households);
    return { needsSetup: n === 0 };
  });

  app.post('/api/setup', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ householdName: z.string().trim().min(1).max(60), displayName, email, password: z.string() }).parse(req.body);
    validatePassword(body.password);
    const householdId = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(body.password);
    // Only the very first request may create a household.
    await db.transaction(async (tx) => {
      await tx.execute(sql`lock table households in exclusive mode`);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(s.households);
      if (n > 0) throw new AppError('already_setup', 'This Mise server is already set up. Ask the household admin for an invite.', 409);
      await tx.insert(s.households).values({ id: householdId, name: body.householdName });
    });
    await systemWrite(db, householdId, userId, async (ctx) => {
      await insertRow(ctx, 'members', { id: userId, email: body.email, displayName: body.displayName, passwordHash, role: 'admin', prefs: {} });
      await seedHousehold(ctx);
    });
    await createSession(db, reply, { id: userId, householdId }, req.headers['user-agent']);
    return { ok: true };
  });

  /* ------------------------------ Auth ------------------------------- */

  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ email, password: z.string().max(200) }).parse(req.body);
    const [u] = await db
      .select()
      .from(s.users)
      .where(and(sql`lower(${s.users.email}) = ${body.email}`, eq(s.users.deleted, false)))
      .limit(1);
    // Same response time whether or not the account exists.
    const ok = u ? await checkPassword(u.passwordHash, body.password) : (await hashPassword('timing-equaliser'), false);
    if (!u || !ok) throw new AppError('bad_credentials', 'That email and password do not match', 401);
    await createSession(db, reply, { id: u.id, householdId: u.householdId }, req.headers['user-agent']);
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) await db.delete(s.sessions).where(eq(s.sessions.tokenHash, sha256(token)));
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.post('/api/auth/join', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = z.object({ code: z.string().trim().toUpperCase().max(20), displayName, email, password: z.string() }).parse(req.body);
    validatePassword(body.password);
    const [inv] = await db.select().from(s.invites).where(eq(s.invites.code, body.code)).limit(1);
    if (!inv || inv.usedById || inv.expiresAt < new Date()) throw new AppError('bad_invite', 'That invite code is not valid or has expired', 400);
    const [exists] = await db.select({ id: s.users.id }).from(s.users).where(sql`lower(${s.users.email}) = ${body.email}`).limit(1);
    if (exists) throw new AppError('email_taken', 'An account with that email already exists', 409);
    const userId = crypto.randomUUID();
    const passwordHash = await hashPassword(body.password);
    await systemWrite(db, inv.householdId, userId, async (ctx) => {
      const used = await ctx.tx.update(s.invites).set({ usedById: userId }).where(and(eq(s.invites.code, inv.code), sql`${s.invites.usedById} is null`)).returning();
      if (!used.length) throw new AppError('bad_invite', 'That invite code was just used', 409);
      await insertRow(ctx, 'members', { id: userId, email: body.email, displayName: body.displayName, passwordHash, role: 'member', prefs: {} });
    });
    await createSession(db, reply, { id: userId, householdId: inv.householdId }, req.headers['user-agent']);
    return { ok: true };
  });

  app.get('/api/me', async (req) => {
    const a = requireUser(req);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, a.userId)).limit(1);
    const [h] = await db.select().from(s.households).where(eq(s.households.id, a.householdId)).limit(1);
    return { id: u.id, email: u.email, displayName: u.displayName, role: u.role, prefs: u.prefs, householdId: u.householdId, householdName: h?.name };
  });

  app.patch('/api/me', async (req) => {
    const a = requireUser(req);
    const body = z
      .object({
        displayName: displayName.optional(),
        prefs: z
          .object({
            theme: z.enum(['system', 'light', 'dark']).optional(),
            homeLayout: z.enum(['photo', 'list']).optional(),
            mealReminders: z.boolean().optional(),
            plannerView: z.enum(['week', 'list']).optional(),
            defaultPortions: z.number().int().min(1).max(10).optional(),
          })
          .optional(),
      })
      .parse(req.body);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, a.userId)).limit(1);
    await systemWrite(db, a.householdId, a.userId, (ctx) =>
      updateRow(ctx, 'members', a.userId, {
        ...(body.displayName ? { displayName: body.displayName } : {}),
        ...(body.prefs ? { prefs: { ...(u.prefs as object), ...body.prefs } } : {}),
      }),
    );
    return { ok: true };
  });

  app.post('/api/me/password', async (req) => {
    const a = requireUser(req);
    const body = z.object({ current: z.string(), next: z.string() }).parse(req.body);
    validatePassword(body.next);
    const [u] = await db.select().from(s.users).where(eq(s.users.id, a.userId)).limit(1);
    if (!(await checkPassword(u.passwordHash, body.current))) throw new AppError('bad_credentials', 'Your current password is not right', 400);
    await db.update(s.users).set({ passwordHash: await hashPassword(body.next) }).where(eq(s.users.id, a.userId));
    // Sign out everywhere else.
    const token = req.cookies?.[SESSION_COOKIE];
    await db.delete(s.sessions).where(and(eq(s.sessions.userId, a.userId), sql`${s.sessions.tokenHash} <> ${token ? sha256(token) : ''}`));
    return { ok: true };
  });

  app.post('/api/invites', async (req) => {
    const a = requireAdmin(req);
    const code = inviteCode();
    const expiresAt = new Date(Date.now() + 7 * 86400000);
    await db.insert(s.invites).values({ code, householdId: a.householdId, createdById: a.userId, expiresAt });
    return { code, expiresAt };
  });

  app.post('/api/members/:id/role', async (req) => {
    const a = requireAdmin(req);
    const { id } = req.params as { id: string };
    const body = z.object({ role: z.enum(['admin', 'member']) }).parse(req.body);
    if (id === a.userId && body.role !== 'admin') {
      const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(s.users).where(and(eq(s.users.householdId, a.householdId), eq(s.users.role, 'admin'), eq(s.users.deleted, false)));
      if (n <= 1) throw badRequest('The household needs at least one admin');
    }
    await systemWrite(db, a.householdId, a.userId, (ctx) => updateRow(ctx, 'members', id, { role: body.role }));
    return { ok: true };
  });

  /* ------------------------------ Sync ------------------------------- */

  app.get('/api/sync', async (req) => {
    const a = requireScope(req, 'read');
    const q = z.object({ since: z.coerce.number().int().min(0).default(0), epoch: z.string().optional() }).parse(req.query);
    const epoch = await syncEpoch(db);
    if (q.since === 0 || (q.epoch && q.epoch !== epoch)) {
      const snap = await snapshot(db, a.householdId);
      return { cursor: snap.cursor, changes: snap.changes, more: false, reset: true, epoch };
    }
    const page = await readChanges(db, a.householdId, q.since);
    return { ...page, epoch };
  });

  app.post('/api/commands', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
    const a = requireScope(req, 'write');
    const body = z
      .object({ commands: z.array(z.object({ id: z.string().uuid(), type: z.string().max(60), payload: z.unknown(), createdAt: z.string().max(40) })).max(100) })
      .parse(req.body);
    const results = [];
    // Applied in order; each is its own transaction so one failure does not block the rest.
    for (const c of body.commands) {
      results.push(await runCommand(db, { householdId: a.householdId, userId: a.userId, via: a.via }, c as CommandEnvelope));
    }
    return { results };
  });

  app.get('/api/events', async (req, reply) => {
    const a = requireAuth(req);
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    reply.raw.write(`retry: 3000\nevent: hello\ndata: {}\n\n`);
    const unsub = hub.subscribe(a.householdId, () => reply.raw.write(`event: changes\ndata: {}\n\n`));
    // Keep the connection alive through proxies such as Cloudflare.
    const ping = setInterval(() => reply.raw.write(`: ping\n\n`), 25000);
    req.raw.on('close', () => {
      clearInterval(ping);
      unsub();
    });
    reply.hijack();
  });

  app.get('/api/health', async () => {
    await db.execute(sql`select 1`);
    return { ok: true };
  });
}
