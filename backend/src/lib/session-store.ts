import crypto from "node:crypto";
import session from "express-session";
import { redis } from "./redis.js";

const PREFIX = "sm:auth:session:";
const INDEX = "sm:auth:user:";
const DEFAULT_TTL = 7 * 24 * 60 * 60;

function indexKey(data: session.SessionData) {
  return data.userId && data.userType ? `${INDEX}${data.userType}:${data.userId}` : null;
}

function ttl(data: session.SessionData) {
  const expires = data.cookie?.expires ? new Date(data.cookie.expires).getTime() : Date.now() + DEFAULT_TTL * 1000;
  return Math.max(1, Math.ceil((expires - Date.now()) / 1000));
}

export function publicSessionId(sid: string) {
  return crypto.createHash("sha256").update(sid).digest("hex");
}

export class RedisSessionStore extends session.Store {
  get(sid: string, callback: (err?: unknown, data?: session.SessionData | null) => void) {
    redis.get(`${PREFIX}${sid}`).then((value) => callback(null, value ? JSON.parse(value) as session.SessionData : null)).catch(callback);
  }

  set(sid: string, data: session.SessionData, callback?: (err?: unknown) => void) {
    void (async () => {
      const key = `${PREFIX}${sid}`;
      const previous = await redis.get(key);
      const oldIndex = previous ? indexKey(JSON.parse(previous) as session.SessionData) : null;
      const nextIndex = indexKey(data);
      const seconds = ttl(data);
      const pipeline = redis.multi().set(key, JSON.stringify(data), "EX", seconds);
      if (oldIndex && oldIndex !== nextIndex) pipeline.zrem(oldIndex, sid);
      if (nextIndex) {
        pipeline.zadd(nextIndex, Date.now() + seconds * 1000, sid);
        pipeline.expire(nextIndex, DEFAULT_TTL + 3600);
      }
      const results = await pipeline.exec();
      if (!results || results.some(([error]) => error)) throw new Error("Session store write failed");
    })().then(() => callback?.()).catch((error) => callback?.(error));
  }

  destroy(sid: string, callback?: (err?: unknown) => void) {
    void (async () => {
      const key = `${PREFIX}${sid}`;
      const value = await redis.get(key);
      const index = value ? indexKey(JSON.parse(value) as session.SessionData) : null;
      const pipeline = redis.multi().del(key);
      if (index) pipeline.zrem(index, sid);
      const results = await pipeline.exec();
      if (!results || results.some(([error]) => error)) throw new Error("Session store delete failed");
    })().then(() => callback?.()).catch((error) => callback?.(error));
  }

  touch(sid: string, data: session.SessionData, callback?: (err?: unknown) => void) {
    this.set(sid, data, callback);
  }
}

export const authSessionStore = new RedisSessionStore();

export async function listUserSessions(userType: "admin" | "user", userId: string) {
  const index = `${INDEX}${userType}:${userId}`;
  await redis.zremrangebyscore(index, "-inf", Date.now());
  const ids = await redis.zrange(index, 0, -1);
  if (!ids.length) return [];
  const values = await redis.mget(ids.map((sid) => `${PREFIX}${sid}`));
  const stale: string[] = [];
  const result = ids.flatMap((sid, i) => {
    const value = values[i];
    if (!value) {
      stale.push(sid);
      return [];
    }
    const data = JSON.parse(value) as session.SessionData;
    return [{ id: publicSessionId(sid), sid, loginAt: data.loginAt ?? null, ip: data.loginIp ?? null, userAgent: data.loginUserAgent ?? null }];
  });
  if (stale.length) await redis.zrem(index, ...stale);
  return result;
}

export async function revokeUserSession(userType: "admin" | "user", userId: string, id: string) {
  const sessions = await listUserSessions(userType, userId);
  const match = sessions.find((item) => item.id === id);
  if (!match) return false;
  await new Promise<void>((resolve, reject) => authSessionStore.destroy(match.sid, (error) => error ? reject(error) : resolve()));
  return true;
}
