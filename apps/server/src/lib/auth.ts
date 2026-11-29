import { hash, verify } from '@node-rs/argon2';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import * as s from '../db/schema.js';
import type { DB } from '../db/index.js';
import { config } from '../config.js';
import { randomToken, sha256 } from './crypto.js';
import { AppError } from './errors.js';

export const SESSION_COOKIE = 'mise_session';

export interface AuthInfo {
  householdId: string;
  userId: string | null;
  role: 'admin' | 'member' | 'token';
  displayName: string;
  via: 'app' | 'ha';
  scopes: string[];
  tokenId?: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthInfo;
  }
}

export async function hashPassword(pw: string): Promise<string> {
  return hash(pw, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
}

export async function checkPassword(hashStr: string, pw: string): Promise<boolean> {
  try {
    return await verify(hashStr, pw);
  } catch {
    return false;
  }
}

export function validatePassword(pw: string) {
  if (typeof pw !== 'string' || pw.length < 10) throw new AppError('weak_password', 'Use at least 10 characters for your password');
  if (pw.length > 200) throw new AppError('weak_password', 'Password is too long');
}

export async function createSession(db: DB, reply: FastifyReply, user: { id: string; householdId: string }, userAgent?: string) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + config.sessionDays * 86400000);
  await db.insert(s.sessions).values({ tokenHash: sha256(token), userId: user.id, householdId: user.householdId, expiresAt, userAgent: userAgent?.slice(0, 200) });
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.secureCookies,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export async function resolveAuth(db: DB, req: FastifyRequest): Promise<AuthInfo | null> {
  const authz = req.headers.authorization;
  if (authz?.startsWith('Bearer ')) {
    const token = authz.slice(7).trim();
    const [t] = await db
      .select()
      .from(s.apiTokens)
      .where(and(eq(s.apiTokens.tokenHash, sha256(token)), isNull(s.apiTokens.revokedAt)))
      .limit(1);
    if (!t) return null;
    // Touch at most once a minute.
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60000) {
      await db.update(s.apiTokens).set({ lastUsedAt: new Date() }).where(eq(s.apiTokens.id, t.id));
    }
    return { householdId: t.householdId, userId: t.createdById, role: 'token', displayName: t.name, via: 'ha', scopes: t.scopes, tokenId: t.id };
  }
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (!cookie) return null;
  const rows = await db
    .select({ s: s.sessions, u: s.users })
    .from(s.sessions)
    .innerJoin(s.users, eq(s.users.id, s.sessions.userId))
    .where(and(eq(s.sessions.tokenHash, sha256(cookie)), gt(s.sessions.expiresAt, new Date()), eq(s.users.deleted, false)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (Date.now() - row.s.lastSeenAt.getTime() > 3600000) {
    await db.update(s.sessions).set({ lastSeenAt: new Date() }).where(eq(s.sessions.tokenHash, row.s.tokenHash));
  }
  return { householdId: row.u.householdId, userId: row.u.id, role: row.u.role, displayName: row.u.displayName, via: 'app', scopes: ['*'] };
}

export function requireAuth(req: FastifyRequest): AuthInfo {
  if (!req.auth) throw new AppError('unauthenticated', 'Please sign in', 401);
  return req.auth;
}

export function requireUser(req: FastifyRequest): AuthInfo & { userId: string } {
  const a = requireAuth(req);
  if (a.role === 'token' || !a.userId) throw new AppError('forbidden', 'This needs a signed-in person', 403);
  return a as AuthInfo & { userId: string };
}

export function requireAdmin(req: FastifyRequest): AuthInfo & { userId: string } {
  const a = requireUser(req);
  if (a.role !== 'admin') throw new AppError('forbidden', 'Only the household admin can do this', 403);
  return a;
}

export function requireScope(req: FastifyRequest, scope: string): AuthInfo {
  const a = requireAuth(req);
  if (a.role !== 'token') return a;
  if (!a.scopes.includes(scope) && !a.scopes.includes('*')) throw new AppError('forbidden', `Token lacks the ${scope} permission`, 403);
  return a;
}
