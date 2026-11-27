import * as fs from 'node:fs';
import * as path from 'node:path';
import * as dotenv from 'dotenv';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),

  PGHOST: z.string().min(1).default('localhost'),
  PGPORT: z.coerce.number().int().min(1).max(65535).default(5432),
  PGUSER: z.string().min(1).default('postgres'),
  PGPASSWORD: z.string().default('postgres'),
  PGDATABASE: z.string().min(1).default('pos_system'),
  PGTESTDATABASE: z.string().min(1).default('pos_system_test'),

  DATABASE_URL: z.string().min(1).optional(),
  TEST_DATABASE_URL: z.string().min(1).optional(),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(86400).default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),

  CORS_ORIGINS: z.string().default('http://localhost:3001'),
  THROTTLE_TTL_MS: z.coerce.number().int().min(1000).default(60000),
  THROTTLE_LIMIT: z.coerce.number().int().min(1).default(120),

  DEFAULT_ADMIN_EMAIL: z.string().email().default('admin@pos.local'),
  DEFAULT_ADMIN_PASSWORD: z.string().min(8).default('ChangeMe123!'),
  DEFAULT_ADMIN_NAME: z.string().min(1).default('System Administrator'),
});

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  pgHost: string;
  pgPort: number;
  pgUser: string;
  pgPassword: string;
  pgDatabase: string;
  pgTestDatabase: string;
  databaseUrl: string;
  testDatabaseUrl: string;
  jwtAccessSecret: string;
  jwtAccessTtlSeconds: number;
  refreshTokenTtlDays: number;
  corsOrigins: string[];
  throttleTtlMs: number;
  throttleLimit: number;
  defaultAdminEmail: string;
  defaultAdminPassword: string;
  defaultAdminName: string;
}

export function loadDotEnv(): void {
  const candidates = [
    path.resolve(process.cwd(), '.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(__dirname, '../../../../.env'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      dotenv.config({ path: candidate, override: false });
      break;
    }
  }
}

export function loadAppConfig(): AppConfig {
  loadDotEnv();
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.') || 'env'}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const raw = parsed.data;
  const activeDb = raw.NODE_ENV === 'test' ? raw.PGTESTDATABASE : raw.PGDATABASE;
  const defaultUrl = `postgresql://${encodeURIComponent(raw.PGUSER)}:${encodeURIComponent(raw.PGPASSWORD)}@${raw.PGHOST}:${raw.PGPORT}/${activeDb}?schema=public`;
  const defaultTestUrl = `postgresql://${encodeURIComponent(raw.PGUSER)}:${encodeURIComponent(raw.PGPASSWORD)}@${raw.PGHOST}:${raw.PGPORT}/${raw.PGTESTDATABASE}?schema=public`;

  const databaseUrl =
    raw.NODE_ENV === 'test'
      ? (raw.TEST_DATABASE_URL ?? defaultTestUrl)
      : (raw.DATABASE_URL ?? defaultUrl);

  return {
    nodeEnv: raw.NODE_ENV,
    port: raw.PORT,
    pgHost: raw.PGHOST,
    pgPort: raw.PGPORT,
    pgUser: raw.PGUSER,
    pgPassword: raw.PGPASSWORD,
    pgDatabase: raw.PGDATABASE,
    pgTestDatabase: raw.PGTESTDATABASE,
    databaseUrl,
    testDatabaseUrl: raw.TEST_DATABASE_URL ?? defaultTestUrl,
    jwtAccessSecret: raw.JWT_ACCESS_SECRET,
    jwtAccessTtlSeconds: raw.JWT_ACCESS_TTL_SECONDS,
    refreshTokenTtlDays: raw.REFRESH_TOKEN_TTL_DAYS,
    corsOrigins: raw.CORS_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    throttleTtlMs: raw.THROTTLE_TTL_MS,
    throttleLimit: raw.THROTTLE_LIMIT,
    defaultAdminEmail: raw.DEFAULT_ADMIN_EMAIL,
    defaultAdminPassword: raw.DEFAULT_ADMIN_PASSWORD,
    defaultAdminName: raw.DEFAULT_ADMIN_NAME,
  };
}
