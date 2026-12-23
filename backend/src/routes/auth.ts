import { Router } from "express";
import type { RequestHandler } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { ObjectId } from "mongodb";
import { env } from "../config/env.js";
import { adminsCol, usersCol, userIdentitiesCol } from "../lib/db.js";
import { generateSubToken } from "../lib/utils.js";
import { clearLoginFail, isLoginLocked, recordLoginFail } from "../services/login-guard.js";
import { checkRegisterIpLimit, recordRegisterIp } from "../services/register-guard.js";
import { writeAuthLog } from "../services/auth-log.js";
import { requireAdmin, requireAuth, requireUser } from "../middleware/require-role.js";
import { authLogsCol } from "../lib/db.js";
import type { UserDoc } from "../lib/db.js";
import { getRuntimeSettings } from "../lib/runtime-settings.js";
import { syncUserLifecycle } from "../services/user-lifecycle.js";
import { getCurrentSubVersion } from "../services/subscription-version.js";
import { getDefaultNodeGroup } from "../services/node-groups.js";
import { normalizeEmail, consumeEmailCode, emailAuthConfigured } from "../services/email-code.js";
import { startAuthSession } from "../services/session-auth.js";
import { listUserSessions, publicSessionId, revokeUserSession } from "../lib/session-store.js";
import { safeHandler } from "../lib/async-route.js";

const router = Router();
const post = (path: string, ...handlers: RequestHandler[]) => router.post(path, ...handlers.map(safeHandler));
const get = (path: string, ...handlers: RequestHandler[]) => router.get(path, ...handlers.map(safeHandler));
const del = (path: string, ...handlers: RequestHandler[]) => router.delete(path, ...handlers.map(safeHandler));

const usernameSchema = z
  .string()
  .min(8)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9]*$/, "Username must start with a letter and contain only letters or numbers");

const legacyUserAuthSchema = z.object({
  username: usernameSchema,
  password: z.string().min(8).max(128)
});
const userAuthSchema = legacyUserAuthSchema.extend({
  email: z.string().email().max(254),
  code: z.string().regex(/^\d{6}$/)
});
const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128)
});
const changePasswordSchema = z.object({
  oldPassword: z.string().min(8).max(128),
  newPassword: z.string().min(8).max(128)
});

function changePasswordPayloadMessage() {
  return "请输入 8-128 位的新旧密码";
}

function clientIp(ip?: string) {
  return ip || "unknown";
}

function userAgent(ua?: string) {
  return ua || "unknown";
}

async function buildUserSessionView(user: UserDoc & { _id: ObjectId }) {
  const synced = await syncUserLifecycle(user);
  const subVersion = await getCurrentSubVersion();

  return {
    userType: "user" as const,
    username: synced.username,
    dashboard: "/dashboard",
    status: synced.status,
    expire_at: synced.expire_at,
    disable_after: synced.disable_after,
    sub_token: synced.sub_token,
    sub_version: subVersion.version
  };
}

function isReservedAdminUsername(username: string) {
  return username.trim() === String(env.ADMIN_USERNAME || "").trim();
}

post("/register", async (req, res) => {
  const settings = await getRuntimeSettings();
  if (!settings.registration_enabled) {
    return res.status(403).json({ message: "Registration is disabled" });
  }
  const emailEnabled = await emailAuthConfigured();
  const parsed = (emailEnabled ? userAuthSchema : legacyUserAuthSchema).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid request payload" });
  }
  const { username, password } = parsed.data;
  const email = emailEnabled ? normalizeEmail((parsed.data as z.infer<typeof userAuthSchema>).email) : null;
  const code = emailEnabled ? (parsed.data as z.infer<typeof userAuthSchema>).code : null;
  const ip = clientIp(req.ip);
  const ua = userAgent(req.get("user-agent"));
  const ipAllowed = await checkRegisterIpLimit(ip);
  if (!ipAllowed) {
    await writeAuthLog({
      username,
      ip,
      userAgent: ua,
      action: "register",
      success: false,
      message: "register ip limit exceeded"
    });
    return res.status(429).json({ message: "Too many registrations from this IP, try later" });
  }

  const trimmedUsername = username.trim();
  const admin = await adminsCol().findOne({ username: trimmedUsername });
  if (admin || isReservedAdminUsername(trimmedUsername)) {
    await writeAuthLog({
      username: trimmedUsername,
      ip,
      userAgent: ua,
      action: "register",
      success: false,
      message: "username conflicts with admin username"
    });
    return res.status(409).json({ message: "Username already exists" });
  }

  const exists = await usersCol().findOne({ username: trimmedUsername });
  if (exists) {
    await writeAuthLog({
      username: trimmedUsername,
      ip,
      userAgent: ua,
      action: "register",
      success: false,
      message: "username already exists"
    });
    return res.status(409).json({ message: "Username already exists" });
  }

  if (email && await userIdentitiesCol().findOne({ provider: "email", provider_subject: email })) {
    return res.status(409).json({ message: "Email already in use" });
  }
  if (email && !await consumeEmailCode("register", email, code || "")) {
    return res.status(400).json({ message: "验证码无效或已过期" });
  }

  const now = new Date();
  const password_hash = await bcrypt.hash(password, 12);
  const defaultGroup = await getDefaultNodeGroup();
  let reservation: ObjectId | null = null;
  if (email) {
    try {
      const result = await userIdentitiesCol().insertOne({
        provider: "email", provider_subject: email, status: "pending",
        verified_at: now, created_at: now, updated_at: now
      });
      reservation = result.insertedId;
    } catch {
      return res.status(409).json({ message: "Email already in use" });
    }
  }
  let insertedUserId: ObjectId | null = null;
  try {
    const inserted = await usersCol().insertOne({
      username: trimmedUsername, password_hash, sub_token: null,
      node_group_id: defaultGroup._id, status: "inactive", expire_at: null,
      disable_after: null, created_at: now, updated_at: now, last_login_at: null
    });
    insertedUserId = inserted.insertedId;
    if (reservation) {
      const linked = await userIdentitiesCol().updateOne(
        { _id: reservation, status: "pending" },
        { $set: { user_id: inserted.insertedId, status: "active", updated_at: new Date() } }
      );
      if (linked.matchedCount !== 1) throw new Error("Identity reservation disappeared");
    }
  } catch (error) {
    // Keep the reservation if compensation fails, so the verified email cannot be claimed again.
    try {
      if (insertedUserId) await usersCol().deleteOne({ _id: insertedUserId });
      if (reservation) await userIdentitiesCol().deleteOne({ _id: reservation, status: "pending" });
    } catch (compensationError) { console.error("Registration compensation failed:", compensationError); }
    if (error instanceof Error && error.message.includes("E11000")) return res.status(409).json({ message: "Username already exists" });
    console.error("Registration failed:", error);
    return res.status(500).json({ message: "Registration failed, try later" });
  }
  await recordRegisterIp(ip);
  await writeAuthLog({
    username: trimmedUsername,
    ip,
    userAgent: ua,
    action: "register",
    success: true,
    message: "registered"
  });

  return res.status(201).json({ message: "registered" });
});

post("/login", async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.json({ ok: false, message: "请输入正确的用户名和密码" });
  }

  const { username, password } = parsed.data;
  const normalizedUsername = username.trim();
  if (!normalizedUsername) {
    return res.json({ ok: false, message: "请输入正确的用户名和密码" });
  }
  const ip = clientIp(req.ip);
  const ua = userAgent(req.get("user-agent"));
  const admin = await adminsCol().findOne({ username: normalizedUsername });
  const action = admin ? "admin_login" : "user_login";
  const locked = await isLoginLocked(normalizedUsername, ip);
  if (locked) {
    await writeAuthLog({
      username: normalizedUsername,
      ip,
      userAgent: ua,
      action,
      success: false,
      message: "登录失败次数过多，请稍后再试"
    });
    return res.status(429).json({ message: "登录失败次数过多，请稍后再试" });
  }

  if (admin) {
    const validAdmin = await bcrypt.compare(password, admin.password_hash);
    if (!validAdmin || admin.status === "disabled") {
      await recordLoginFail(normalizedUsername, ip);
      await writeAuthLog({
        userId: String(admin._id),
        username: normalizedUsername,
        ip,
        userAgent: ua,
        action,
        success: false,
        message: "用户名或密码错误，或账号已禁用"
      });
      return res.json({ ok: false, message: "用户名或密码错误，或账号已禁用" });
    }

    await clearLoginFail(username, ip);
    await adminsCol().updateOne(
      { _id: admin._id },
      { $set: { last_login_at: new Date(), updated_at: new Date() } }
    );

    await startAuthSession(req, "admin", admin as typeof admin & { _id: ObjectId });
    await writeAuthLog({
      userId: String(admin._id),
      username: admin.username,
      ip,
      userAgent: ua,
      action,
      success: true,
      message: "登录成功"
    });
    return res.json({ message: "登录成功", dashboard: "/admin/users", userType: "admin" });
  }

  const emailIdentity = normalizedUsername.includes("@")
    ? await userIdentitiesCol().findOne({ provider: "email", provider_subject: normalizeEmail(normalizedUsername), status: "active" })
    : null;
  const user = emailIdentity?.user_id
    ? await usersCol().findOne({ _id: emailIdentity.user_id })
    : await usersCol().findOne({ username: normalizedUsername });
  const valid = user?.password_hash ? await bcrypt.compare(password, user.password_hash) : false;
  if (!user || !valid || user.status === "disabled") {
    await recordLoginFail(normalizedUsername, ip);
    await writeAuthLog({
      userId: user?._id ? String(user._id) : null,
      username: normalizedUsername,
      ip,
      userAgent: ua,
      action,
      success: false,
      message: "用户名或密码错误，或账号已禁用"
    });
    return res.json({ ok: false, message: "用户名或密码错误，或账号已禁用" });
  }

  await clearLoginFail(username, ip);
  await usersCol().updateOne(
    { _id: user._id },
    { $set: { last_login_at: new Date(), updated_at: new Date() } }
  );

  await startAuthSession(req, "user", user as UserDoc & { _id: ObjectId });
  await writeAuthLog({
    userId: String(user._id),
    username: user.username,
    ip,
    userAgent: ua,
    action,
    success: true,
    message: "登录成功"
  });
  return res.json({ message: "登录成功", status: user.status, dashboard: "/dashboard", userType: "user" });
});

post("/change-password", requireAuth, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ ok: false, message: changePasswordPayloadMessage() });
  }
  const { oldPassword, newPassword } = parsed.data;
  const ip = clientIp(req.ip);
  const ua = userAgent(req.get("user-agent"));
  const sessionUserId = req.session.userId;
  const sessionUserType = req.session.userType;

  if (sessionUserType === "admin") {
    const admin = await adminsCol().findOne({ _id: new ObjectId(sessionUserId) });
    if (!admin) {
      return res.status(401).json({ error: "UNAUTHORIZED", message: "请先登录" });
    }
    const validOld = await bcrypt.compare(oldPassword, admin.password_hash);
    if (!validOld) {
      await writeAuthLog({
        userId: String(admin._id),
        username: admin.username,
        ip,
        userAgent: ua,
        action: "admin_change_password",
        success: false,
        message: "old password incorrect"
      });
      return res.json({ ok: false, code: "old_password_incorrect", message: "旧密码不正确，请重新输入" });
    }
    const newHash = await bcrypt.hash(newPassword, 12);
    await adminsCol().updateOne(
      { _id: admin._id },
      { $set: { password_hash: newHash, updated_at: new Date() } }
    );
    await writeAuthLog({
      userId: String(admin._id),
      username: admin.username,
      ip,
      userAgent: ua,
      action: "admin_change_password",
      success: true,
      message: "password updated"
    });
    const sessions = await listUserSessions("admin", String(admin._id));
    for (const item of sessions) await revokeUserSession("admin", String(admin._id), item.id);
    return res.json({ ok: true, message: "密码已修改，请重新登录" });
  }

  const user = await usersCol().findOne({ _id: new ObjectId(sessionUserId) });
  if (!user) {
    return res.status(401).json({ error: "UNAUTHORIZED", message: "请先登录" });
  }

  if (!user.password_hash) return res.status(409).json({ ok: false, message: "当前账号尚未设置密码，请先绑定邮箱并通过邮箱验证码设置密码" });
  const validOld = await bcrypt.compare(oldPassword, user.password_hash);
  if (!validOld) {
    await writeAuthLog({
      userId: String(user._id),
      username: user.username,
      ip,
      userAgent: ua,
      action: "user_change_password",
      success: false,
      message: "old password incorrect"
    });
    return res.json({ ok: false, code: "old_password_incorrect", message: "旧密码不正确，请重新输入" });
  }

  const newHash = await bcrypt.hash(newPassword, 12);
  await usersCol().updateOne(
    { _id: user._id },
    { $set: { password_hash: newHash, updated_at: new Date() } }
  );
  await writeAuthLog({
    userId: String(user._id),
    username: user.username,
    ip,
    userAgent: ua,
    action: "user_change_password",
    success: true,
    message: "password updated"
  });
  const sessions = await listUserSessions("user", String(user._id));
  for (const item of sessions) await revokeUserSession("user", String(user._id), item.id);
  return res.json({ ok: true, message: "密码已修改，请重新登录" });
});

post("/logout", async (req, res) => {
  const ip = clientIp(req.ip);
  const ua = userAgent(req.get("user-agent"));
  if (req.session.username) {
    await writeAuthLog({
      userId: req.session.userId,
      username: req.session.username,
      ip,
      userAgent: ua,
      action: "logout",
      success: true,
      message: "ok"
    });
  }
  await new Promise<void>((resolve, reject) => req.session.destroy((error) => error ? reject(error) : resolve()));
  res.json({ message: "ok" });
});

get("/me", requireAuth, async (req, res) => {
  if (req.session.userType === "admin") {
    return res.json({
      userType: "admin",
      username: req.session.username,
      dashboard: "/admin"
    });
  }

  const user = await usersCol().findOne({ _id: new ObjectId(req.session.userId) });
  if (!user || user.status === "disabled") {
    return res.status(401).json({ error: "UNAUTHORIZED", message: "请先登录" });
  }
  return res.json(await buildUserSessionView(user as UserDoc & { _id: ObjectId }));
});

get("/session", async (req, res) => {
  if (!req.session?.userId || !req.session?.userType || !req.session?.username) {
    return res.json({ authenticated: false });
  }

  if (req.session.userType === "admin") {
    const admin = ObjectId.isValid(req.session.userId)
      ? await adminsCol().findOne({ _id: new ObjectId(req.session.userId), status: "active" }) : null;
    if (!admin) return res.json({ authenticated: false });
    return res.json({
      authenticated: true,
      userType: "admin",
      username: req.session.username,
      dashboard: "/admin/users"
    });
  }

  const user = ObjectId.isValid(req.session.userId)
    ? await usersCol().findOne({ _id: new ObjectId(req.session.userId) }) : null;
  if (!user || user.status === "disabled") {
    return res.json({ authenticated: false });
  }

  return res.json({
    authenticated: true,
    ...(await buildUserSessionView(user as UserDoc & { _id: ObjectId }))
  });
});

get("/sessions", requireAuth, async (req, res) => {
  const sessions = await listUserSessions(req.session.userType!, req.session.userId!);
  return res.json({ sessions: sessions.map(({ sid, ...item }) => ({ ...item, current: sid === req.sessionID })) });
});

del("/sessions/:id", requireAuth, async (req, res) => {
  const id = req.params.id;
  if (!/^[a-f0-9]{64}$/.test(id)) return res.status(400).json({ message: "Invalid session id" });
  const revoked = await revokeUserSession(req.session.userType!, req.session.userId!, id);
  return res.status(revoked ? 200 : 404).json({ ok: revoked });
});

post("/sessions/revoke-others", requireAuth, async (req, res) => {
  const sessions = await listUserSessions(req.session.userType!, req.session.userId!);
  for (const item of sessions) {
    if (item.id !== publicSessionId(req.sessionID)) {
      await revokeUserSession(req.session.userType!, req.session.userId!, item.id);
    }
  }
  return res.json({ ok: true });
});

post("/user/reset-sub-token", requireUser, async (req, res) => {
  const sessionUserId = req.session.userId;
  if (!sessionUserId || !ObjectId.isValid(sessionUserId)) {
    return res.status(400).json({ message: "Invalid user id" });
  }

  const userId = new ObjectId(sessionUserId);
  const user = await usersCol().findOne({ _id: userId });
  if (!user) {
    return res.status(404).json({ message: "User not found" });
  }

  const ip = clientIp(req.ip);
  const ua = userAgent(req.get("user-agent"));

  const now = new Date();
  const updated = await usersCol().findOneAndUpdate(
    { _id: userId },
    {
      $set: {
        sub_token: generateSubToken(),
        updated_at: now
      }
    },
    { returnDocument: "after" }
  );
  if (!updated) {
    return res.status(404).json({ message: "User not found" });
  }

  const refreshed = await buildUserSessionView(updated as UserDoc & { _id: ObjectId });
  await writeAuthLog({
    userId: String(userId),
    username: refreshed.username,
    ip,
    userAgent: ua,
    action: "user_reset_token",
    success: true,
    message: "subscription token reset"
  });
  return res.json({ item: refreshed });
});

const authLogsQuerySchema = z.object({
  limit: z.coerce.number().int().positive().max(200).default(50),
  username: z.string().trim().min(1).max(64).optional(),
  action: z.string().trim().min(1).max(64).optional(),
  success: z
    .string()
    .optional()
    .transform((value) => {
      if (value === undefined) {
        return undefined;
      }
      if (value === "true") {
        return true;
      }
      if (value === "false") {
        return false;
      }
      return undefined;
    })
});

get("/admin/auth-logs", requireAdmin, async (req, res) => {
  const parsed = authLogsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid query params" });
  }

  const { limit, username, action, success } = parsed.data;
  const filter: Record<string, unknown> = {};
  if (username) {
    filter.username = username;
  }
  if (action) {
    filter.action = action;
  }
  if (success !== undefined) {
    filter.success = success;
  }

  const docs = await authLogsCol()
    .find(filter)
    .sort({ created_at: -1 })
    .limit(limit)
    .toArray();

  return res.json({
    items: docs.map((doc) => ({
      id: String(doc._id),
      username: doc.username,
      action: doc.action,
      success: doc.success,
      message: doc.message,
      ip: doc.ip,
      created_at: doc.created_at
    }))
  });
});

export default router;
