import { createHash, randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

// Sessions in Redis (ADR 0006). The cookie holds a random token; Redis keys
// use its sha256, so a Redis dump can't be used to log in.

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
