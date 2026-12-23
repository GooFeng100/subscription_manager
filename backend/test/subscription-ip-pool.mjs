import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const testRedisUrl = process.env.SUB_IP_POOL_TEST_REDIS_URL;
if (!testRedisUrl?.startsWith("redis://")) {
  throw new Error("Set SUB_IP_POOL_TEST_REDIS_URL to run this isolated-key Redis test");
}

process.env.REDIS_URL = testRedisUrl;
process.env.MONGODB_URI ||= "mongodb://unused:27017/subscription_manager_test";
process.env.SESSION_SECRET ||= "subscription-ip-pool-test";

const { reserveSubscriptionIp, subscriptionIpPoolKey } = await import("../dist/lib/subscription-ip-pool.js");
const { redis } = await import("../dist/lib/redis.js");
const userId = `test-${randomUUID()}`;
const token = randomUUID();
const nextToken = randomUUID();
const key = subscriptionIpPoolKey(userId, token);
const nextKey = subscriptionIpPoolKey(userId, nextToken);
const ips = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"];

try {
  const admitted = await Promise.all(ips.map((ip) => reserveSubscriptionIp(userId, token, ip)));
  assert.equal(admitted.filter(Boolean).length, 3, "concurrent requests must admit only three IPs");
  assert.equal(await redis.zcard(key), 3);

  const allowedIp = ips[admitted.indexOf(true)];
  const deniedIp = ips[admitted.indexOf(false)];
  assert.equal(await reserveSubscriptionIp(userId, token, deniedIp), false);

  const firstExpiry = Number(await redis.zscore(key, allowedIp));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await reserveSubscriptionIp(userId, token, allowedIp), true);
  assert.ok(Number(await redis.zscore(key, allowedIp)) > firstExpiry, "an allowed IP must renew its own 10-minute expiry");

  await redis.zadd(key, 1, allowedIp);
  assert.equal(await reserveSubscriptionIp(userId, token, deniedIp), true, "an expired IP must free one slot");
  assert.equal(await redis.zcard(key), 3);

  assert.notEqual(key, nextKey);
  assert.equal(await reserveSubscriptionIp(userId, nextToken, "192.0.2.5"), true, "a rotated token must use a fresh pool");
  console.log("Subscription IP pool Redis test passed");
} finally {
  await redis.del(key, nextKey);
  await redis.quit();
}
