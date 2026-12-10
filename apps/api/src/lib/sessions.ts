import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

// Server-side sessions stored in Redis (ADR 0006).
//
// Clinic analogy: at login the desk hands you a visitor badge with a random
// number. The desk's book says which person that badge belongs to. Tearing
// the page out of the book (logout, or an admin revoking access) makes the
// badge useless immediately, even though you still hold it.
//
// - The browser gets only a random token in an httpOnly cookie.
// - Redis stores  session:<sha256(token)>  ->  { userId }  with a TTL.
// - We store the HASH of the token, so someone who reads a Redis dump still
//   can't use the keys to log in as anyone.

export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export type SessionData = { userId: string };

export type SessionStore = {
  create(data: SessionData): Promise<string>;
  get(token: string): Promise<SessionData | null>;
  destroy(token: string): Promise<void>;
};

const keyFor = (token: string) => `session:${createHash('sha256').update(token).digest('hex')}`;

export function createSessionStore(redis: Redis): SessionStore {
  return {
    async create(data) {
      // 32 random bytes = 256 bits: impossible to guess.
      const token = randomBytes(32).toString('base64url');
      // EX sets the expiry in seconds: Redis deletes the key by itself.
      await redis.set(keyFor(token), JSON.stringify(data), 'EX', SESSION_TTL_SECONDS);
      return token;
    },
    async get(token) {
      const raw = await redis.get(keyFor(token));
      return raw ? (JSON.parse(raw) as SessionData) : null;
    },
    async destroy(token) {
      await redis.del(keyFor(token));
    },
  };
}
