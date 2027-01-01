import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(4307),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().optional().default(''),
  ZITADEL_ISSUER_URL: z.string().url().default('http://localhost:8080'),
  ZITADEL_API_URL: z.string().url().default('http://localhost:8080'),
  ZITADEL_MANAGEMENT_PAT: z.string().default(''),
  ZITADEL_HUB_PROJECT_ID: z.string().default(''),
  AUTHZ_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(10),
  PAT_CACHE_TTL_SECONDS: z.coerce.number().int().min(0).default(15),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
});

export type AppConfig = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return envSchema.parse(env);
}
