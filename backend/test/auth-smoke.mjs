import assert from "node:assert/strict";
import crypto from "node:crypto";
import { MongoClient, ObjectId } from "mongodb";
import { Redis } from "ioredis";
import bcrypt from "bcryptjs";

const base = process.env.AUTH_SMOKE_BASE_URL;
const mongoUri = process.env.AUTH_SMOKE_MONGO_URI;
const redisUrl = process.env.AUTH_SMOKE_REDIS_URL;
const secret = process.env.AUTH_SMOKE_SESSION_SECRET;
if (!base?.startsWith("http://sm_auth_check_app") || !mongoUri?.includes("sm_auth_check_mongo") || !redisUrl?.includes("sm_auth_check_redis") || !secret) {
  throw new Error("Smoke test must target the isolated sm_auth_check containers");
}

const mongo = new MongoClient(mongoUri);
const redis = new Redis(redisUrl);
await mongo.connect();
const db = mongo.db();
const email = "smoke@example.test";
const username = "smokeuser01";
const password = "OriginalPass123";
const nextPassword = "NextPassword123";

function hash(value) { return crypto.createHmac("sha256", secret).update(value).digest("hex"); }
async function seedCode(purpose, address, code) {
  await redis.set(`sm:email-code:${purpose}:${hash(address)}`, `${hash(`${purpose}:${address}:${code}`)}:3`, "EX", 300);
}
async function request(path, body, cookie = "", method = "POST", origin = "") {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...(origin ? { Origin: origin } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    redirect: "manual"
  });
  const data = await response.json().catch(() => ({}));
  return { response, data, cookie: response.headers.get("set-cookie")?.split(";")[0] || "" };
}

try {
  const unboundEmail = "unbound@example.test";
  for (const [path, purpose] of [["/api/auth/email/login-code", "login"], ["/api/auth/email/reset-code", "reset"]]) {
    const unbound = await request(path, { email: unboundEmail });
    assert.equal(unbound.response.status, 404);
    assert.equal(unbound.data.message, "邮箱未绑定");
    assert.equal(await redis.exists(`sm:email-code:${purpose}:${hash(unboundEmail)}`), 0);
    assert.equal(await redis.exists(`sm:email-resend:${purpose}:${hash(unboundEmail)}`), 0);
  }
  await seedCode("register", email, "123456");
  const blockedOrigin = await request("/api/auth/register", { username, password, email, code: "123456" }, "", "POST", "https://evil.example");
  assert.equal(blockedOrigin.response.status, 403);
  const registered = await request("/api/auth/register", { username, password, email, code: "123456" });
  assert.equal(registered.response.status, 201);
  const user = await db.collection("users").findOne({ username });
  assert.ok(user?._id instanceof ObjectId);
  assert.equal(user.sub_token, null);
  const identity = await db.collection("user_identities").findOne({ provider: "email", provider_subject: email });
  assert.equal(String(identity.user_id), String(user._id));

  const login = await request("/api/auth/login", { username, password });
  assert.equal(login.data.userType, "user");
  assert.ok(login.cookie);
  const emailLogin = await request("/api/auth/login", { username: email, password });
  assert.equal(emailLogin.data.userType, "user");
  const sessions = await request("/api/auth/sessions", undefined, login.cookie, "GET");
  assert.equal(sessions.data.sessions.length, 2);
  const revoke = await request("/api/auth/sessions/revoke-others", {}, login.cookie);
  assert.equal(revoke.data.ok, true);
  const otherMe = await request("/api/auth/me", undefined, emailLogin.cookie, "GET");
  assert.equal(otherMe.response.status, 401);

  await db.collection("users").updateOne({ _id: user._id }, { $set: { status: "disabled" } });
  for (const path of ["/api/auth/email/login-code", "/api/auth/email/reset-code"]) {
    const disabledCode = await request(path, { email });
    assert.equal(disabledCode.response.status, 403);
    assert.equal(disabledCode.data.message, "账号已禁用");
  }
  const disabled = await request("/api/auth/me", undefined, login.cookie, "GET");
  assert.equal(disabled.response.status, 401);
  const disabledLogin = await request("/api/auth/login", { username, password });
  assert.equal(disabledLogin.data.ok, false);
  await db.collection("users").updateOne({ _id: user._id }, { $set: { status: "inactive" } });

  const loginAgain = await request("/api/auth/login", { username, password });
  assert.equal(loginAgain.data.userType, "user");
  const changed = await request("/api/auth/change-password", { oldPassword: password, newPassword: nextPassword }, loginAgain.cookie);
  assert.equal(changed.data.ok, true);
  const oldPasswordLogin = await request("/api/auth/login", { username, password });
  assert.equal(oldPasswordLogin.data.ok, false);
  const newPasswordLogin = await request("/api/auth/login", { username, password: nextPassword });
  assert.equal(newPasswordLogin.data.userType, "user");
  const unchanged = await db.collection("users").findOne({ _id: user._id });
  assert.equal(unchanged.sub_token, null);

  const legacyId = new ObjectId();
  const now = new Date();
  await db.collection("users").insertOne({ _id: legacyId, username: "legacyuser01", password_hash: await bcrypt.hash(password, 12), sub_token: null, status: "inactive", expire_at: null, disable_after: null, created_at: now, updated_at: now, last_login_at: null });
  const legacyLogin = await request("/api/auth/login", { username: "legacyuser01", password });
  assert.equal(legacyLogin.data.userType, "user");
  await seedCode("bind", "legacy@example.test", "234567");
  const bound = await request("/api/auth/email/bind", { email: "legacy@example.test", code: "234567", password }, legacyLogin.cookie);
  assert.equal(bound.data.ok, true);
  const otpLoginCode = "345678";
  await seedCode("login", "legacy@example.test", otpLoginCode);
  const otpLogin = await request("/api/auth/email/login", { email: "legacy@example.test", code: otpLoginCode });
  assert.equal(otpLogin.data.ok, true);
  const replay = await request("/api/auth/email/login", { email: "legacy@example.test", code: otpLoginCode });
  assert.equal(replay.response.status, 400);
  const legacyIdentity = await db.collection("user_identities").findOne({ provider: "email", provider_subject: "legacy@example.test" });
  assert.equal(String(legacyIdentity.user_id), String(legacyId));
  await seedCode("bind", "changed@example.test", "456789");
  const changedEmail = await request("/api/auth/email/bind", { email: "changed@example.test", code: "456789", password }, legacyLogin.cookie);
  assert.equal(changedEmail.data.ok, true);
  assert.equal(await db.collection("user_identities").countDocuments({ provider: "email", user_id: legacyId }), 1);
  const unconfirmed = await request("/api/auth/email/unbind", {}, legacyLogin.cookie);
  assert.equal(unconfirmed.response.status, 400);
  assert.equal(await db.collection("user_identities").countDocuments({ provider: "email", user_id: legacyId }), 1);
  const unbound = await request("/api/auth/email/unbind", { confirm: true }, legacyLogin.cookie);
  assert.equal(unbound.data.ok, true);
  const afterUnbind = await request("/api/auth/identities", undefined, legacyLogin.cookie, "GET");
  assert.equal(afterUnbind.data.email, null);
  for (const path of ["/api/auth/email/login-code", "/api/auth/email/reset-code"]) {
    const unboundLegacy = await request(path, { email: "changed@example.test" });
    assert.equal(unboundLegacy.response.status, 404);
    assert.equal(unboundLegacy.data.message, "邮箱未绑定");
  }
  const repeatedUnbind = await request("/api/auth/email/unbind", { confirm: true }, legacyLogin.cookie);
  assert.equal(repeatedUnbind.response.status, 404);
  await seedCode("bind", "changed@example.test", "678901");
  const rebound = await request("/api/auth/email/bind", { email: "changed@example.test", code: "678901", password }, legacyLogin.cookie);
  assert.equal(rebound.data.ok, true);
  await seedCode("reset", "changed@example.test", "567890");
  const reset = await request("/api/auth/email/reset-password", { email: "changed@example.test", code: "567890", password: nextPassword });
  assert.equal(reset.data.ok, true);
  const revokedAfterReset = await request("/api/auth/me", undefined, legacyLogin.cookie, "GET");
  assert.equal(revokedAfterReset.response.status, 401);
  const resetLogin = await request("/api/auth/login", { username: "legacyuser01", password: nextPassword });
  assert.equal(resetLogin.data.userType, "user");
  const googleUnconfigured = await request("/api/auth/google/start", undefined, "", "GET");
  assert.equal(googleUnconfigured.response.status, 503);

  const adminLogin = await request("/api/auth/login", { username: "isolatedadmin", password: "IsolatedAdminPass123" });
  assert.equal(adminLogin.data.userType, "admin");
  const adminCookie = adminLogin.cookie;
  const blockedCreate = await request("/api/admin/users", { username: "adminemail02", password, email: "admin@example.test" }, adminCookie);
  assert.equal(blockedCreate.response.status, 403);
  assert.equal(blockedCreate.data.message, "邮箱只能由用户通过验证码绑定");
  assert.equal(await db.collection("users").countDocuments({ username: "adminemail02" }), 0);
  const adminCreated = await request("/api/admin/users", { username: "adminemail01", password }, adminCookie);
  assert.equal(adminCreated.response.status, 201);
  assert.equal(adminCreated.data.item.email, null);
  const adminUserId = adminCreated.data.item.id;
  const adminUserLogin = await request("/api/auth/login", { username: "adminemail01", password });
  assert.equal(adminUserLogin.data.userType, "user");
  await seedCode("bind", "adminbound@example.test", "654321");
  const selfBound = await request("/api/auth/email/bind", { email: "adminbound@example.test", code: "654321", password }, adminUserLogin.cookie);
  assert.equal(selfBound.data.ok, true);
  const adminList = await request("/api/admin/users", undefined, adminCookie, "GET");
  assert.equal(adminList.data.items.find((item) => item.id === adminUserId)?.email, "adminbound@example.test");
  assert.equal(adminList.data.items.find((item) => item.id === String(user._id))?.email, email);
  for (const attemptedEmail of ["changedadmin@example.test", null]) {
    const blockedEdit = await request(`/api/admin/users/${adminUserId}`, { email: attemptedEmail, note: "should not change" }, adminCookie, "PATCH");
    assert.equal(blockedEdit.response.status, 403);
    assert.equal(blockedEdit.data.message, "邮箱只能由用户通过验证码绑定");
  }
  assert.equal(await db.collection("user_identities").countDocuments({ user_id: new ObjectId(adminUserId), provider: "email", provider_subject: "adminbound@example.test" }), 1);
  assert.equal((await db.collection("users").findOne({ _id: new ObjectId(adminUserId) })).note, null);
  const adminUpdated = await request(`/api/admin/users/${adminUserId}`, { note: "allowed note" }, adminCookie, "PATCH");
  assert.equal(adminUpdated.response.status, 200);
  assert.equal(adminUpdated.data.item.email, "adminbound@example.test");
  const adminDeleted = await request(`/api/admin/users/${adminUserId}`, {}, adminCookie, "DELETE");
  assert.equal(adminDeleted.response.status, 200);
  assert.equal(await db.collection("user_identities").countDocuments({ user_id: new ObjectId(adminUserId) }), 0);
  console.log("Isolated auth smoke test passed: email code rejection, registration/login, binding/reset, session handling, admin email read-only enforcement, and identity cleanup on user deletion.");
} finally {
  await Promise.all([mongo.close(), redis.quit()]);
}
