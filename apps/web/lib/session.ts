export const SESSION_COOKIE = 'session';

export function apiUrl(path: string): string {
  return `${process.env.API_URL ?? 'http://localhost:3001'}${path}`;
}
