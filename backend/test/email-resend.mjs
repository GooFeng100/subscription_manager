import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MongoClient } from "mongodb";
import { seedProviderSettings } from "./provider-settings-helper.mjs";

if (!process.env.REDIS_URL?.includes("sm_auth_check_redis") || !process.env.MONGODB_URI?.includes("sm_auth_check_mongo") || !process.env.SESSION_SECRET) {
  throw new Error("Email resend test must use isolated Mongo/Redis");
}

const mongo = new MongoClient(process.env.MONGODB_URI);
await mongo.connect();
await seedProviderSettings(mongo.db(), process.env.SESSION_SECRET, {
  emailEnabled: true,
  emailFrom: "test@example.test",
  resendApiKey: "re_isolated_dummy_key_subscription_test",
  googleEnabled: false,
  googleClientId: "",
  googleClientSecret: ""
});

const { sendEmailCode, consumeEmailCode } = await import("../dist/services/email-code.js");
const { redis } = await import("../dist/lib/redis.js");
const email = `resend-${crypto.randomUUID()}@example.test`;
const emailHash = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(email).digest("hex");
const resendKey = `sm:email-resend:login:${emailHash}`;
const codeKey = `sm:email-code:login:${emailHash}`;
const delivered = [];
let failDelivery = false;
global.fetch = async (_url, options) => {
  if (failDelivery) throw new Error("simulated provider failure");
  const body = JSON.parse(options.body);
  const code = body.text.match(/验证码是 (\d{6})/)?.[1];
  assert.ok(code);
  delivered.push(code);
  return { ok: true, status: 200 };
};

try {
  assert.equal(await sendEmailCode("login", email, "isolated-resend-test"), true);
  assert.equal(delivered.length, 1);
  assert.equal(await sendEmailCode("login", email, "isolated-resend-test"), false);
  assert.equal(delivered.length, 1);
  assert.ok(await redis.ttl(resendKey) <= 60);
  assert.ok(await redis.ttl(codeKey) >= 290);

  // Simulate the one-minute resend boundary without delaying the test.
  await redis.del(resendKey);
  assert.equal(await sendEmailCode("login", email, "isolated-resend-test"), true);
  assert.equal(delivered.length, 2);
  assert.equal(await consumeEmailCode("login", email, delivered[0]), false);

  await redis.del(resendKey);
  failDelivery = true;
  await assert.rejects(sendEmailCode("login", email, "isolated-resend-test"), /simulated provider failure/);
  assert.equal(await redis.exists(resendKey), 0);
  assert.equal(await consumeEmailCode("login", email, delivered[1]), true);
  console.log("Isolated email resend test passed: one-minute throttle, code replacement, five-minute validity, provider failure recovery.");
} finally {
  await redis.quit();
  await mongo.close();
}
// The imported application DB module keeps its own client open in this isolated process.
process.exit(0);
