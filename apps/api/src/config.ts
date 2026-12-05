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

// The defaults committed in docker-compose.yml and .env.example. Only accepted when
// ALLOW_DEV_SECRETS=true, which the compose demo sets.
const DEV_SECRETS = new Set([
  'local-dev-user-jwt-secret-change-me',
  'local-dev-internal-secret-change-me',
]);

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} must be set`);
  return value;
}

function secret(env: NodeJS.ProcessEnv, name: string): string {
  const value = required(env, name);
  if (DEV_SECRETS.has(value) && env.ALLOW_DEV_SECRETS !== 'true') {
    throw new Error(`${name} is the committed local-dev default; set a real secret`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const config: AppConfig = {
    port: Number(env.PORT ?? 3001),
    databaseUrl: required(env, 'DATABASE_URL'),
    jwtSecret: secret(env, 'JWT_SECRET'),
    jwtTtlSeconds: Number(env.JWT_TTL_SECONDS ?? 8 * 3600),
    internalJwtSecret: secret(env, 'INTERNAL_JWT_SECRET'),
    aiServiceUrl: env.AI_SERVICE_URL ?? 'http://localhost:8000',
    // Budget for one AI service call. What's left of it is passed down (x-timeout-ms), so the
    // AI service stops retrying and falling back before the API gives up on it.
    aiTimeoutMs: Number(env.AI_TIMEOUT_MS ?? 65_000),
    seedDemo: env.SEED_DEMO === 'true',
    seedDemoPassword: env.SEED_DEMO_PASSWORD ?? 'demo1234',
  };
  if (config.jwtSecret === config.internalJwtSecret) {
    throw new Error('JWT_SECRET and INTERNAL_JWT_SECRET must differ');
  }
  return config;
}
