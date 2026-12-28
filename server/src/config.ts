import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().optional().transform((v) => v || undefined),
  // Neon's address without the shared pool. Table changes need it. Neon's Vercel integration sets it.
  DATABASE_URL_UNPOOLED: z.string().optional().transform((v) => v || undefined),
  DATA_DIR: z.string().default('./data'),
  WEB_ORIGINS: z.string().optional().transform((v) => v || undefined),
  TRUST_PROXY: z.string().optional().transform((v) => v || undefined),
  CRON_SECRET: z.string().optional().transform((v) => v || undefined),
  // Set by Vercel itself.
  VERCEL: z.string().optional(),
  VERCEL_ENV: z.string().optional(),
  VERCEL_URL: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
  SETUP_CODE: z.string().optional(),
  SMTP_URL: z.string().optional().transform((v) => v || undefined),
  MAIL_FROM: z.string().default('HallPass <no-reply@localhost>'),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = schema.parse(env);
  // On Vercel the website and this server share one address. The first one is used for links in emails.
  const own = (e.VERCEL_ENV === 'production' ? [e.VERCEL_PROJECT_PRODUCTION_URL, e.VERCEL_URL, e.VERCEL_BRANCH_URL] : [e.VERCEL_BRANCH_URL, e.VERCEL_URL]).filter(Boolean).map((h) => `https://${h}`);
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    databaseUrl: e.DATABASE_URL,
    migrateUrl: e.DATABASE_URL_UNPOOLED ?? e.DATABASE_URL,
    onVercel: !!e.VERCEL,
    cronSecret: e.CRON_SECRET,
    dataDir: e.DATA_DIR,
    origins: e.WEB_ORIGINS ? e.WEB_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) : own.length ? own : ['http://localhost:4321'],
    // Vercel replaces the address header itself, so students cannot fake it.
    trustProxy: e.TRUST_PROXY ? e.TRUST_PROXY === 'true' : !!e.VERCEL,
    setupCode: e.SETUP_CODE || undefined,
    smtpUrl: e.SMTP_URL,
    mailFrom: e.MAIL_FROM,
    isProd: e.NODE_ENV === 'production',
  };
}
