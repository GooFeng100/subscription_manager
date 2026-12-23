import { createHash } from "node:crypto";
import { redis } from "./redis.js";

// Scores are last-seen times, so changing the configured window takes effect on the next request.
// The entire admission check and update must be atomic.
const RESERVE_IP_SCRIPT = `
local clock = redis.call('TIME')
local now_ms = clock[1] * 1000 + math.floor(clock[2] / 1000)
local window_ms = tonumber(ARGV[3])
if redis.call('EXISTS', KEYS[1]) == 0 and redis.call('EXISTS', KEYS[2]) == 1 then
  local legacy = redis.call('ZRANGEBYSCORE', KEYS[2], now_ms + 1, '+inf', 'WITHSCORES')
  for i = 1, #legacy, 2 do
    redis.call('ZADD', KEYS[1], tonumber(legacy[i + 1]) - 600000, legacy[i])
  end
  if redis.call('EXISTS', KEYS[1]) == 1 then
    redis.call('PEXPIRE', KEYS[1], window_ms)
  end
end
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now_ms - window_ms)

if redis.call('ZSCORE', KEYS[1], ARGV[1]) then
  redis.call('ZADD', KEYS[1], now_ms, ARGV[1])
  redis.call('PEXPIRE', KEYS[1], window_ms)
  return 1
end

if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then
  return 0
end

redis.call('ZADD', KEYS[1], now_ms, ARGV[1])
redis.call('PEXPIRE', KEYS[1], window_ms)
return 1
`;

function ipPoolKey(version: string, userId: string, token: string) {
  const tokenHash = createHash("sha256").update(token).digest("hex");
  return `sm:sub:ip-pool:${version}:${userId}:${tokenHash}`;
}

export function subscriptionIpPoolKey(userId: string, token: string) {
  return ipPoolKey("v2", userId, token);
}

export async function reserveSubscriptionIp(userId: string, token: string, ip: string, maxIps: number, windowMinutes: number) {
  if (!Number.isInteger(maxIps) || maxIps < 1 || maxIps > 20 || !Number.isInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 1440) {
    throw new RangeError("Invalid subscription IP pool settings");
  }
  const result = await redis.eval(
    RESERVE_IP_SCRIPT,
    2,
    subscriptionIpPoolKey(userId, token),
    ipPoolKey("v1", userId, token),
    ip,
    String(maxIps),
    String(windowMinutes * 60 * 1000)
  );
  return result === 1;
}
