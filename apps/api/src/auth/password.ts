import { randomBytes, scrypt as scryptCb, ScryptOptions, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb) as (
  pw: string,
  salt: Buffer,
  len: number,
  opts: ScryptOptions,
) => Promise<Buffer>;

type Cost = { N: number; r: number; p: number };

// OWASP's recommended minimum for scrypt (128 MiB, ~0.1-0.3s per hash).
const COST: Cost = { N: 2 ** 17, r: 8, p: 1 };
// Hashes from before the cost was stored in them used Node's defaults.
const LEGACY_COST: Cost = { N: 2 ** 14, r: 8, p: 1 };
const KEY_LEN = 32;
const PREFIX = `scrypt$${COST.N}$${COST.r}$${COST.p}$`;

function derive(password: string, salt: Buffer, len: number, { N, r, p }: Cost) {
  return scrypt(password, salt, len, { N, r, p, maxmem: 256 * N * r });
}

/** `scrypt$N$r$p$salt$key`: the cost travels with the hash, so it can be raised later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, KEY_LEN, COST);
  return `${PREFIX}${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts[0] !== 'scrypt' || (parts.length !== 3 && parts.length !== 6)) return false;
  const [N, r, p] = parts.length === 6 ? parts.slice(1, 4).map(Number) : [];
  const cost = parts.length === 6 ? { N, r, p } : LEGACY_COST;
  const [salt, key] = parts.slice(-2);
  const expected = Buffer.from(key, 'base64');
  if (!salt || !expected.length) return false;
  const actual = await derive(password, Buffer.from(salt, 'base64'), expected.length, cost).catch(
    () => null,
  );
  return actual !== null && timingSafeEqual(actual, expected);
}

export function needsRehash(stored: string): boolean {
  return !stored.startsWith(PREFIX);
}

let dummy: Promise<string> | undefined;

/** A real hash of a random password, to verify against when the email is unknown. */
export function dummyHash(): Promise<string> {
  return (dummy ??= hashPassword(randomBytes(16).toString('hex')));
}
