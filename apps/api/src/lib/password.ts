import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';

// Password hashing with scrypt, built into Node (no native add-on to install).
// See ADR 0012.
//
// Clinic analogy: we never keep a copy of your house key. We keep a mould
// that only YOUR key fits, made so slowly that trying millions of keys
// against a stolen mould takes years.
//
// Stored format: scrypt$N$r$p$<salt base64>$<hash base64>
// The parameters travel with each hash, so we can raise N later and old
// hashes still verify.

const N = 2 ** 15; // CPU/memory cost: ~32 MiB and tens of ms per hash
const r = 8; // block size
const p = 1; // parallelism
const KEY_LENGTH = 64;

function scryptAsync(password: string, salt: Buffer, keylen: number, opts: ScryptOptions) {
  // The callback version runs on libuv's thread pool, so hashing doesn't
  // freeze the event loop (other requests keep being served meanwhile).
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

// 128 * N * r bytes is what scrypt needs; Node's default limit (32 MiB) is
// exactly at the edge, so allow a little more.
const maxmem = (n: number, blockSize: number) => 128 * n * blockSize * 2;

export async function hashPassword(password: string): Promise<string> {
  // A random salt per password: two users with the same password get different
  // hashes, and precomputed "rainbow tables" are useless.
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LENGTH, { N, r, p, maxmem: maxmem(N, r) });
  return ['scrypt', N, r, p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, nStr, rStr, pStr, saltB64, hashB64] = stored.split('$');
  if (scheme !== 'scrypt' || !nStr || !rStr || !pStr || !saltB64 || !hashB64) return false;
  const n = Number(nStr);
  const blockSize = Number(rStr);
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: n,
    r: blockSize,
    p: Number(pStr),
    maxmem: maxmem(n, blockSize),
  });
  // timingSafeEqual takes the same time whether the first byte or the last
  // byte differs, so an attacker can't learn the hash byte by byte by timing.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Used when the email doesn't exist: we still run one full verify against a
// throwaway hash so "unknown email" and "wrong password" take the same time.
// Otherwise response timing would reveal which emails have accounts.
let dummyHash: Promise<string> | undefined;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  return dummyHash;
}
