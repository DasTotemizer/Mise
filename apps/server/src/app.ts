import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import multipart from '@fastify/multipart';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import type { DB } from './db/index.js';
import { config } from './config.js';
import { resolveAuth } from './lib/auth.js';
import { AppError } from './lib/errors.js';
import type { ChangeHub } from './lib/hub.js';
import { coreRoutes } from './routes/core.js';
import { featureRoutes } from './routes/features.js';
import { haRoutes } from './routes/ha.js';

export async function buildApp(db: DB, hub: ChangeHub, opts: { logger?: boolean; serveWeb?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger ?? true,
    trustProxy: config.trustProxy,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cookie);
  await app.register(multipart);
  await app.register(rateLimit, { global: false });

  app.addHook('onRequest', async (req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    if (!req.url.startsWith('/api/')) return;
    // CSRF: state-changing requests from a browser must come from this origin.
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !req.headers.authorization) {
      const origin = req.headers.origin;
      if (origin && new URL(origin).host !== req.headers.host) {
        reply.code(403).send({ error: 'Cross-site request refused', code: 'csrf' });
        return reply;
      }
    }
    req.auth = (await resolveAuth(db, req)) ?? undefined;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) return reply.code(err.status).send({ error: err.message, code: err.code, details: err.details });
    if (err instanceof ZodError) return reply.code(400).send({ error: 'Some fields are not valid', code: 'invalid', details: err.flatten() });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.code(status).send({ error: (err as Error).message, code: 'request_error' });
    req.log.error(err);
    return reply.code(500).send({ error: 'Something went wrong on the server', code: 'server_error' });
  });

  coreRoutes(app, db, hub);
  featureRoutes(app, db);
  haRoutes(app, db);

  if (opts.serveWeb !== false && fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      wildcard: false,
      setHeaders(res, filePath) {
        if (filePath.endsWith('sw.js') || filePath.endsWith('index.html') || filePath.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
        else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'Not found', code: 'not_found' });
      reply.header('Cache-Control', 'no-cache');
      return reply.sendFile('index.html');
    });
  }

  return app;
}
