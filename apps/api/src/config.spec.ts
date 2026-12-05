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

  it('applies defaults', () => {
    expect(loadConfig(base)).toMatchObject({ port: 3001, seedDemo: false });
  });
});
