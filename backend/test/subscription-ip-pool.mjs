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
const legacyToken = randomUUID();
const key = subscriptionIpPoolKey(userId, token);
const nextKey = subscriptionIpPoolKey(userId, nextToken);
const legacyKey = subscriptionIpPoolKey(userId, legacyToken).replace(":v2:", ":v1:");
const migratedKey = subscriptionIpPoolKey(userId, legacyToken);
const ips = ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"];

try {
  const admitted = await Promise.all(ips.map((ip) => reserveSubscriptionIp(userId, token, ip, 3, 10)));
  assert.equal(admitted.filter(Boolean).length, 3, "concurrent requests must admit only three IPs");
  assert.equal(await redis.zcard(key), 3);

  const allowedIp = ips[admitted.indexOf(true)];
  const deniedIp = ips[admitted.indexOf(false)];
  assert.equal(await reserveSubscriptionIp(userId, token, deniedIp, 3, 10), false);

  const firstSeen = Number(await redis.zscore(key, allowedIp));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(await reserveSubscriptionIp(userId, token, allowedIp, 3, 10), true);
  assert.ok(Number(await redis.zscore(key, allowedIp)) > firstSeen, "an allowed IP must renew its last-seen time");
  assert.equal(await reserveSubscriptionIp(userId, token, deniedIp, 2, 10), false, "lowering the limit blocks new IPs immediately");
  assert.equal(await reserveSubscriptionIp(userId, token, allowedIp, 2, 10), true, "already admitted IPs remain usable");

  const staleIps = ips.filter((ip) => admitted[ips.indexOf(ip)] && ip !== allowedIp);
  await redis.zadd(key, ...staleIps.flatMap((ip) => [Date.now() - 2 * 60 * 1000, ip]));
  assert.equal(await reserveSubscriptionIp(userId, token, deniedIp, 2, 1), true, "shortening the window frees stale IPs on the next request");
  assert.equal(await redis.zcard(key), 2);
  assert.equal(await redis.pttl(key) > 0, true, "the pool key must expire after inactivity");

  assert.notEqual(key, nextKey);
  assert.equal(await reserveSubscriptionIp(userId, nextToken, "192.0.2.5", 1, 1), true, "a rotated token must use a fresh pool");
  await redis.zadd(legacyKey, Date.now() + 10 * 60 * 1000, "192.0.2.7");
  await redis.pexpire(legacyKey, 10 * 60 * 1000);
  assert.equal(await reserveSubscriptionIp(userId, legacyToken, "192.0.2.8", 1, 10), false, "an active legacy pool must survive deployment");
  assert.equal(await redis.zcard(migratedKey), 1);
  assert.equal(await reserveSubscriptionIp(userId, legacyToken, "192.0.2.7", 1, 10), true);
  await assert.rejects(reserveSubscriptionIp(userId, token, "192.0.2.6", 0, 10), RangeError);
  console.log("Subscription IP pool Redis test passed");
} finally {
  await redis.del(key, nextKey, legacyKey, migratedKey);
  await redis.quit();
}
