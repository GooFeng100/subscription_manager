import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MongoClient } from "mongodb";
import { Redis } from "ioredis";
import { seedProviderSettings } from "./provider-settings-helper.mjs";

const base = process.env.GOOGLE_TEST_BASE_URL;
const mongoUri = process.env.GOOGLE_TEST_MONGO_URI;
const redisUrl = process.env.GOOGLE_TEST_REDIS_URL;
const secret = process.env.GOOGLE_TEST_SESSION_SECRET;
if (!base?.startsWith("http://sm_auth_check_app") || !mongoUri?.includes("sm_auth_check_mongo") || !redisUrl?.includes("sm_auth_check_redis") || !secret) {
  throw new Error("Google test must target the isolated sm_auth_check containers");
}

const mongo = new MongoClient(mongoUri);
const redis = new Redis(redisUrl);
await mongo.connect();
const db = mongo.db();
await seedProviderSettings(db, secret, {
  emailEnabled: true,
  emailFrom: "test@example.test",
  resendApiKey: "re_isolated_dummy_key_subscription_test",
  googleEnabled: true,
  googleClientId: "isolated-google-client-id",
  googleClientSecret: "isolated-google-client-secret"
});

function cookie(response, name) {
  const match = response.headers.get("set-cookie")?.match(new RegExp(`(?:^|,\\s*)${name}=([^;]+)`));
  assert.ok(match, `Missing ${name} cookie`);
  return `${name}=${match[1]}`;
}
async function request(path, { method = "GET", body, cookies = "" } = {}) {
  const response = await fetch(`${base}${path}`, { method, headers: { ...(cookies ? { Cookie: cookies } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, redirect: "manual" });
  const data = await response.json().catch(() => ({}));
  return { response, data };
}
async function authorize(sub, email, session = "") {
  const started = await request("/api/auth/google/start", { cookies: session });
  assert.equal(started.response.status, 302);
  const authUrl = new URL(started.response.headers.get("location"));
  assert.equal(authUrl.hostname, "accounts.google.com");
  const state = authUrl.searchParams.get("state");
  const nonce = authUrl.searchParams.get("nonce");
  assert.ok(state && nonce);
  const code = Buffer.from(JSON.stringify({ sub, email, nonce })).toString("base64url");
  const callback = await request(`/api/auth/google/callback?state=${encodeURIComponent(state)}&code=${encodeURIComponent(code)}`, { cookies: [session, cookie(started.response, "sm_google_state")].filter(Boolean).join("; ") });
  return callback;
}
async function seedCode(purpose, address, code) {
  const digest = value => crypto.createHmac("sha256", secret).update(value).digest("hex");
  await redis.set(`sm:email-code:${purpose}:${digest(address)}`, `${digest(`${purpose}:${address}:${code}`)}:3`, "EX", 300);
}

try {
  const first = await authorize("google-test-sub-1", "googlefirst@example.test");
  assert.equal(first.response.status, 302);
  assert.equal(first.response.headers.get("location"), "/dashboard");
  const userSession = cookie(first.response, "sm_session");
  const user = await db.collection("users").findOne({ username: "googlefirst" });
  assert.ok(user);
  assert.equal(user.password_hash, null);
  const googleIdentity = await db.collection("user_identities").findOne({ user_id: user._id, provider: "google", status: "active" });
  assert.equal(googleIdentity?.provider_subject, "google-test-sub-1");
  assert.equal(googleIdentity?.provider_email, "googlefirst@example.test");
  assert.equal(await db.collection("user_identities").countDocuments({ user_id: user._id, provider: "email" }), 0);
  const identities = await request("/api/auth/identities", { cookies: userSession });
  assert.deepEqual(identities.data, { email: null, google: true, googleEmail: "googlefirst@example.test", hasPassword: false });
  const passwordLogin = await request("/api/auth/login", { method: "POST", body: { username: user.username, password: "AnyPassword123" } });
  assert.equal(passwordLogin.data.ok, false);
  const cannotUnbind = await request("/api/auth/google/unbind", { method: "POST", body: { password: "AnyPassword123" }, cookies: userSession });
  assert.equal(cannotUnbind.response.status, 409);

  const sent = await request("/api/auth/email/bind-code", { method: "POST", body: { email: "googlebound@example.test" }, cookies: userSession });
  assert.equal(sent.response.status, 200);
  await seedCode("bind", "googlebound@example.test", "123456");
  const bound = await request("/api/auth/email/bind", { method: "POST", body: { email: "googlebound@example.test", code: "123456" }, cookies: userSession });
  assert.equal(bound.response.status, 200);
  assert.equal(bound.data.email, "googlebound@example.test");

  const adminLogin = await request("/api/auth/login", { method: "POST", body: { username: "isolatedadmin", password: "IsolatedAdminPass123" } });
  const adminSession = cookie(adminLogin.response, "sm_session");
  const adminList = await request("/api/admin/users", { cookies: adminSession });
  assert.equal(adminList.data.items.find(item => item.id === String(user._id))?.email, "googlebound@example.test");

  const createdExisting = await request("/api/admin/users", { method: "POST", body: { username: "existinguser01", password: "ExistingPass123" }, cookies: adminSession });
  assert.equal(createdExisting.response.status, 201);
  const existingLogin = await request("/api/auth/login", { method: "POST", body: { username: "existinguser01", password: "ExistingPass123" } });
  const existingSession = cookie(existingLogin.response, "sm_session");
  const bindStarted = await request("/api/auth/google/bind/start", { method: "POST", body: { password: "ExistingPass123" }, cookies: existingSession });
  assert.equal(bindStarted.response.status, 200);
  const bindUrl = new URL(bindStarted.data.url);
  const bindState = bindUrl.searchParams.get("state");
  const bindNonce = bindUrl.searchParams.get("nonce");
  assert.ok(bindState && bindNonce);
  const bindCode = Buffer.from(JSON.stringify({ sub: "google-test-sub-existing", email: "existing-google@example.test", nonce: bindNonce })).toString("base64url");
  const linked = await request(`/api/auth/google/callback?state=${encodeURIComponent(bindState)}&code=${encodeURIComponent(bindCode)}`, { cookies: `${existingSession}; ${cookie(bindStarted.response, "sm_google_state")}` });
  assert.equal(linked.response.headers.get("location"), "/account/security?google=bound");
  const linkedIdentities = await request("/api/auth/identities", { cookies: existingSession });
  assert.equal(linkedIdentities.data.googleEmail, "existing-google@example.test");
  const linkedLogin = await authorize("google-test-sub-existing", "existing-google@example.test");
  assert.equal(linkedLogin.response.headers.get("location"), "/dashboard");
  assert.equal(await db.collection("users").countDocuments({ username: "existinguser01" }), 1);
  const existingPasswordLogin = await request("/api/auth/login", { method: "POST", body: { username: "existinguser01", password: "ExistingPass123" } });
  assert.equal(existingPasswordLogin.data.userType, "user");

  await db.collection("users").updateOne({ _id: user._id }, { $set: { username: "googlegooglefirst0123456789" } });
  await db.collection("user_identities").updateOne({ _id: googleIdentity._id }, { $unset: { provider_email: "" } });
  const repeat = await authorize("google-test-sub-1", "googlefirst@example.test");
  assert.equal(repeat.response.headers.get("location"), "/dashboard");
  assert.equal(await db.collection("users").countDocuments({ username: user.username }), 1);
  assert.equal((await db.collection("user_identities").findOne({ _id: googleIdentity._id }))?.provider_email, "googlefirst@example.test");

  const usernameCollision = await authorize("google-test-sub-username-collision", "existinguser01@different.test");
  assert.equal(usernameCollision.response.headers.get("location"), "/dashboard");
  const collisionUser = await db.collection("users").findOne({ username: /^existinguser01[a-f0-9]{6}$/ });
  assert.ok(collisionUser);
  assert.notEqual(String(collisionUser._id), String((await db.collection("users").findOne({ username: "existinguser01" }))._id));

  const collision = await authorize("google-test-sub-2", "googlebound@example.test");
  assert.equal(collision.response.headers.get("location"), "/login?error=link_existing_account");
  assert.equal(await db.collection("user_identities").countDocuments({ provider: "google" }), 3);

  await seedCode("reset", "googlebound@example.test", "654321");
  const setPassword = await request("/api/auth/email/reset-password", { method: "POST", body: { email: "googlebound@example.test", code: "654321", password: "FreshPassword123" } });
  assert.equal(setPassword.response.status, 200);
  const withPassword = await request("/api/auth/login", { method: "POST", body: { username: user.username, password: "FreshPassword123" } });
  assert.equal(withPassword.data.userType, "user");
  console.log("Isolated Google flow passed: email-local username, legacy shortening, username collision fallback, Google email display, passwordless email binding, existing-account Google link, admin email view, identity collision guard, and password setup.");
} finally {
  await Promise.all([mongo.close(), redis.quit()]);
}
