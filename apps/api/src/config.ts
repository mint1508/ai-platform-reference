export interface AppConfig {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  jwtTtlSeconds: number;
  internalJwtSecret: string;
  aiServiceUrl: string;
  aiTimeoutMs: number;
  seedDemo: boolean;
  seedDemoPassword: string;
}

export const APP_CONFIG = Symbol('APP_CONFIG');

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const config: AppConfig = {
    port: Number(env.PORT ?? 3001),
    databaseUrl: required(env, 'DATABASE_URL'),
    jwtSecret: required(env, 'JWT_SECRET'),
    jwtTtlSeconds: Number(env.JWT_TTL_SECONDS ?? 8 * 3600),
    internalJwtSecret: required(env, 'INTERNAL_JWT_SECRET'),
    aiServiceUrl: env.AI_SERVICE_URL ?? 'http://localhost:8000',
    // Above the AI service's worst case (2 providers x 2 attempts x 15s), so the API doesn't
    // give up on a request that is still going to succeed.
    aiTimeoutMs: Number(env.AI_TIMEOUT_MS ?? 65_000),
    seedDemo: env.SEED_DEMO === 'true',
    seedDemoPassword: env.SEED_DEMO_PASSWORD ?? 'demo1234',
  };
  if (config.jwtSecret === config.internalJwtSecret) {
    throw new Error('JWT_SECRET and INTERNAL_JWT_SECRET must differ');
  }
  return config;
}
