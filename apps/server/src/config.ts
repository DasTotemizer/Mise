import path from 'node:path';

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v === undefined || v === '') {
    if (fallback !== undefined) return fallback;
    throw new Error(`Missing required environment variable ${name}`);
  }
  return v;
}

export const config = {
  port: Number(env('PORT', '8080')),
  host: env('HOST', '0.0.0.0'),
  databaseUrl: env('DATABASE_URL', 'postgres://postgres@127.0.0.1:5432/mise'),
  dataDir: path.resolve(env('DATA_DIR', './data')),
  /** Used to encrypt integration secrets (HA, AI keys, Paperless token) at rest. */
  secretKey: env('MISE_SECRET_KEY', process.env.NODE_ENV === 'production' ? undefined : 'dev-only-secret-key-change-me'),
  publicUrl: env('PUBLIC_URL', 'http://localhost:8080'),
  /** Behind Cloudflare Tunnel or another reverse proxy. */
  trustProxy: env('TRUST_PROXY', 'true') === 'true',
  secureCookies: env('SECURE_COOKIES', process.env.NODE_ENV === 'production' ? 'true' : 'false') === 'true',
  webDist: path.resolve(env('WEB_DIST', path.join(process.cwd(), '../web/dist'))),
  appVersion: env('APP_VERSION', '0.1.0'),
  releaseRepo: env('RELEASE_REPO', 'DasTotemizer/Mise'),
  backupRetentionDays: Number(env('BACKUP_RETENTION_DAYS', '30')),
  backupHourLocal: Number(env('BACKUP_HOUR', '3')),
  timezone: env('TZ', 'Europe/London'),
  disableJobs: env('DISABLE_JOBS', 'false') === 'true',
  /** Base URL Open Food Facts is reached on (overridable for tests). */
  offBaseUrl: env('OFF_BASE_URL', 'https://world.openfoodfacts.org'),
  pgDumpPath: env('PG_DUMP', 'pg_dump'),
  pgRestorePath: env('PG_RESTORE', 'pg_restore'),
  sessionDays: Number(env('SESSION_DAYS', '90')),
};

export type Config = typeof config;
