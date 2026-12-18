import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  HOST: z.string().default('127.0.0.1'),
  DATABASE_URL: z.string().optional().transform((v) => v || undefined),
  DATA_DIR: z.string().default('./data'),
  WEB_ORIGINS: z.string().default('http://localhost:4321'),
  TRUST_PROXY: z.string().default('false'),
  SETUP_CODE: z.string().optional(),
  SMTP_URL: z.string().optional().transform((v) => v || undefined),
  MAIL_FROM: z.string().default('HallPass <no-reply@localhost>'),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = schema.parse(env);
  return {
    env: e.NODE_ENV,
    port: e.PORT,
    host: e.HOST,
    databaseUrl: e.DATABASE_URL,
    dataDir: e.DATA_DIR,
    origins: e.WEB_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    trustProxy: e.TRUST_PROXY === 'true',
    setupCode: e.SETUP_CODE || undefined,
    smtpUrl: e.SMTP_URL,
    mailFrom: e.MAIL_FROM,
    isProd: e.NODE_ENV === 'production',
  };
}
