import { createHash } from "node:crypto";
import { redis } from "./redis.js";

const MAX_IPS = 3;
const IP_TTL_MS = 10 * 60 * 1000;

// Scores are individual expiry times. The entire admission check and update must be atomic.
const RESERVE_IP_SCRIPT = `
local clock = redis.call('TIME')
local now_ms = clock[1] * 1000 + math.floor(clock[2] / 1000)
local expires_at = now_ms + tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now_ms)

if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('ZADD', KEYS[1], expires_at, ARGV[1])
  redis.call('PEXPIRE', KEYS[1], ARGV[3])
  return 1
end

if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  return 0
end

redis.call('ZADD', KEYS[1], expires_at, ARGV[1])
redis.call('PEXPIRE', KEYS[1], ARGV[3])
return 1
`;

export function subscriptionIpPoolKey(userId: string, token: string) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return `sm:sub:ip-pool:v1:${userId}:${tokenHash}`;
}

export async function reserveSubscriptionIp(userId: string, token: string, ip: string) {
  const result = await redis.eval(
    RESERVE_IP_SCRIPT,
    1,
    subscriptionIpPoolKey(userId, token),
    ip,
    String(MAX_IPS),
    String(IP_TTL_MS)
  );
  return result === 1;
}
