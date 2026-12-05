import { loadConfig } from './config';

const base = {
  DATABASE_URL: 'postgres://x',
  JWT_SECRET: 'user-secret',
  INTERNAL_JWT_SECRET: 'internal-secret',
};

describe('loadConfig', () => {
  it('fails fast on missing secrets', () => {
    expect(() => loadConfig({ ...base, INTERNAL_JWT_SECRET: '' })).toThrow('INTERNAL_JWT_SECRET');
  });

  it('refuses to reuse the user token secret for service-to-service tokens', () => {
    expect(() => loadConfig({ ...base, INTERNAL_JWT_SECRET: 'user-secret' })).toThrow('differ');
  });

  it('refuses the committed dev secrets unless explicitly allowed', () => {
    const dev = { ...base, JWT_SECRET: 'local-dev-user-jwt-secret-change-me' };
    expect(() => loadConfig(dev)).toThrow('JWT_SECRET is the committed local-dev default');
    expect(loadConfig({ ...dev, ALLOW_DEV_SECRETS: 'true' }).jwtSecret).toBe(dev.JWT_SECRET);
  });

  it('applies defaults', () => {
    expect(loadConfig(base)).toMatchObject({ port: 3001, seedDemo: false });
  });
});
