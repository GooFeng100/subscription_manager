import { Router } from "express";
import type { RequestHandler } from "express";
import bcrypt from "bcryptjs";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { usersCol, userIdentitiesCol } from "../lib/db.js";
import { requireUser } from "../middleware/require-role.js";
import { consumeEmailCode, normalizeEmail, sendEmailCode } from "../services/email-code.js";
import { startAuthSession } from "../services/session-auth.js";
import { getRuntimeSettings } from "../lib/runtime-settings.js";
import { listUserSessions, revokeUserSession } from "../lib/session-store.js";
import { writeAuthLog } from "../services/auth-log.js";
import { verifyTurnstile } from "../services/turnstile.js";
import { safeHandler } from "../lib/async-route.js";

const router = Router();
const post = (path: string, ...handlers: RequestHandler[]) => router.post(path, ...handlers.map(safeHandler));
const get = (path: string, ...handlers: RequestHandler[]) => router.get(path, ...handlers.map(safeHandler));
const emailSchema = z.object({ email: z.string().email().max(254) });
const codeSchema = emailSchema.extend({ code: z.string().regex(/^\d{6}$/) });
const passwordSchema = z.string().min(8).max(128);

async function issueCode(purpose: "register" | "bind" | "login" | "reset", email: string, ip: string) {
  return sendEmailCode(purpose, email, ip);
}

function deliveryError(res: import("express").Response, error: unknown) {
  console.error("Email code delivery failed:", error);
  return res.status(503).json({ message: "邮件暂时无法发送，请稍后再试" });
}

post("/email/register-code", async (req, res) => {
  const parsed = emailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "邮箱格式不正确" });
  const settings = await getRuntimeSettings();
  if (!settings.registration_enabled) return res.status(403).json({ message: "Registration is disabled" });
  const email = normalizeEmail(parsed.data.email);
  if (await userIdentitiesCol().findOne({ provider: "email", provider_subject: email })) {
    return res.status(409).json({ message: "该邮箱已绑定账号" });
  }
  if (!await verifyTurnstile(req, "email_register")) return res.status(403).json({ message: "人机验证失败，请重试" });
  try {
    const sent = await issueCode("register", email, req.ip || "unknown");
    return res.status(sent ? 200 : 429).json({ ok: sent, message: sent ? "验证码已发送" : "请求过于频繁，请稍后再试" });
  } catch (error) { return deliveryError(res, error); }
});

post("/email/login-code", async (req, res) => {
  const parsed = emailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "邮箱格式不正确" });
  const email = normalizeEmail(parsed.data.email);
  const identity = await userIdentitiesCol().findOne({ provider: "email", provider_subject: email, status: "active" });
  const user = identity?.user_id ? await usersCol().findOne({ _id: identity.user_id }) : null;
  if (!await verifyTurnstile(req, "email_login")) return res.status(403).json({ message: "人机验证失败，请重试" });
  if (!user) return res.status(404).json({ message: "邮箱未绑定" });
  if (user.status === "disabled") return res.status(403).json({ message: "账号已禁用" });
  try {
    const sent = await issueCode("login", email, req.ip || "unknown");
    return res.status(sent ? 200 : 429).json({ ok: sent, message: sent ? "验证码已发送" : "请求过于频繁，请稍后再试" });
  } catch (error) { return deliveryError(res, error); }
});

post("/email/login", async (req, res) => {
  const parsed = codeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "邮箱或验证码格式不正确" });
  const email = normalizeEmail(parsed.data.email);
  const valid = await consumeEmailCode("login", email, parsed.data.code);
  if (!valid) return res.status(400).json({ message: "验证码无效或已过期" });
  const identity = await userIdentitiesCol().findOne({ provider: "email", provider_subject: email, status: "active" });
  const user = identity?.user_id ? await usersCol().findOne({ _id: identity.user_id }) : null;
  if (!user || user.status === "disabled") return res.status(401).json({ message: "无法登录此账号" });
  await usersCol().updateOne({ _id: user._id }, { $set: { last_login_at: new Date(), updated_at: new Date() } });
  await startAuthSession(req, "user", user as typeof user & { _id: ObjectId });
  await writeAuthLog({ userId: String(user._id), username: user.username, ip: req.ip || "unknown", userAgent: req.get("user-agent") || "unknown", action: "email_otp_login", success: true, message: "ok" });
  return res.json({ ok: true, userType: "user", dashboard: "/dashboard" });
});

get("/identities", requireUser, async (req, res) => {
  const user = await usersCol().findOne({ _id: new ObjectId(req.session.userId) });
  const identities = await userIdentitiesCol().find({ user_id: new ObjectId(req.session.userId), status: "active" }).toArray();
  const google = identities.find((item) => item.provider === "google");
  return res.json({
    email: identities.find((item) => item.provider === "email")?.provider_subject ?? null,
    google: Boolean(google),
    googleEmail: google?.provider_email ?? null,
    hasPassword: Boolean(user?.password_hash)
  });
});

post("/email/bind-code", requireUser, async (req, res) => {
  const parsed = emailSchema.extend({ password: passwordSchema.optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "请输入正确的邮箱和当前密码" });
  const user = await usersCol().findOne({ _id: new ObjectId(req.session.userId) });
  if (!user) return res.status(404).json({ message: "账号不存在" });
  if (user.password_hash) {
    if (!parsed.data.password || !await bcrypt.compare(parsed.data.password, user.password_hash)) return res.status(403).json({ message: "当前密码不正确" });
  } else if (!await userIdentitiesCol().findOne({ user_id: user._id, provider: "google", status: "active" })) {
    return res.status(403).json({ message: "请先使用 Google 登录" });
  }
  const email = normalizeEmail(parsed.data.email);
  const owned = await userIdentitiesCol().findOne({ provider: "email", provider_subject: email });
  if (owned) return res.status(409).json({ message: "该邮箱已绑定账号" });
  if (!await verifyTurnstile(req, "email_bind")) return res.status(403).json({ message: "人机验证失败，请重试" });
  try {
    const sent = await issueCode("bind", email, req.ip || "unknown");
    return res.status(sent ? 200 : 429).json({ ok: sent, message: sent ? "验证码已发送" : "请求过于频繁，请稍后再试" });
  } catch (error) { return deliveryError(res, error); }
});

post("/email/bind", requireUser, async (req, res) => {
  const parsed = codeSchema.extend({ password: passwordSchema.optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "请求格式不正确" });
  const userId = new ObjectId(req.session.userId);
  const user = await usersCol().findOne({ _id: userId });
  if (!user) return res.status(404).json({ message: "账号不存在" });
  if (user.password_hash) {
    if (!parsed.data.password || !await bcrypt.compare(parsed.data.password, user.password_hash)) return res.status(403).json({ message: "当前密码不正确" });
  } else if (!await userIdentitiesCol().findOne({ user_id: userId, provider: "google", status: "active" })) {
    return res.status(403).json({ message: "请先使用 Google 登录" });
  }
  const email = normalizeEmail(parsed.data.email);
  if (!await consumeEmailCode("bind", email, parsed.data.code)) return res.status(400).json({ message: "验证码无效或已过期" });
  const now = new Date();
  try {
    const previous = await userIdentitiesCol().findOne({ user_id: userId, provider: "email", status: "active" });
    if (previous) {
      await userIdentitiesCol().updateOne({ _id: previous._id, user_id: userId }, { $set: { provider_subject: email, verified_at: now, updated_at: now } });
    } else {
      await userIdentitiesCol().insertOne({ user_id: userId, provider: "email", provider_subject: email, status: "active", verified_at: now, created_at: now, updated_at: now });
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("E11000")) return res.status(409).json({ message: "该邮箱已绑定账号" });
    throw error;
  }
  return res.json({ ok: true, email });
});

post("/email/unbind", requireUser, async (req, res) => {
  const parsed = z.object({ confirm: z.literal(true) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "请先确认解除绑定" });
  const userId = new ObjectId(req.session.userId);
  const user = await usersCol().findOne({ _id: userId });
  if (!user) return res.status(404).json({ message: "账号不存在" });
  const result = await userIdentitiesCol().deleteOne({ user_id: userId, provider: "email", status: "active" });
  if (!result.deletedCount) return res.status(404).json({ message: "当前账号尚未绑定邮箱" });
  try {
    await writeAuthLog({ userId: String(userId), username: user.username, ip: req.ip || "unknown", userAgent: req.get("user-agent") || "unknown", action: "email_unbind", success: true, message: "ok" });
  } catch (error) {
    console.error("Email unbind audit log failed:", error);
  }
  return res.json({ ok: true });
});

post("/email/reset-code", async (req, res) => {
  const parsed = emailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "邮箱格式不正确" });
  const email = normalizeEmail(parsed.data.email);
  const identity = await userIdentitiesCol().findOne({ provider: "email", provider_subject: email, status: "active" });
  const user = identity?.user_id ? await usersCol().findOne({ _id: identity.user_id }) : null;
  if (!await verifyTurnstile(req, "email_reset")) return res.status(403).json({ message: "人机验证失败，请重试" });
  if (!user) return res.status(404).json({ message: "邮箱未绑定" });
  if (user.status === "disabled") return res.status(403).json({ message: "账号已禁用" });
  try {
    const sent = await issueCode("reset", email, req.ip || "unknown");
    return res.status(sent ? 200 : 429).json({ ok: sent, message: sent ? "验证码已发送" : "请求过于频繁，请稍后再试" });
  } catch (error) { return deliveryError(res, error); }
});

post("/email/reset-password", async (req, res) => {
  const parsed = codeSchema.extend({ password: passwordSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "请求格式不正确" });
  const email = normalizeEmail(parsed.data.email);
  if (!await consumeEmailCode("reset", email, parsed.data.code)) return res.status(400).json({ message: "验证码无效或已过期" });
  const identity = await userIdentitiesCol().findOne({ provider: "email", provider_subject: email, status: "active" });
  const user = identity?.user_id ? await usersCol().findOne({ _id: identity.user_id }) : null;
  if (!user || user.status === "disabled") return res.status(400).json({ message: "无法重置此账号" });
  const hash = await bcrypt.hash(parsed.data.password, 12);
  await usersCol().updateOne({ _id: user._id }, { $set: { password_hash: hash, updated_at: new Date() } });
  const sessions = await listUserSessions("user", String(user._id));
  for (const item of sessions) await revokeUserSession("user", String(user._id), item.id);
  await writeAuthLog({ userId: String(user._id), username: user.username, ip: req.ip || "unknown", userAgent: req.get("user-agent") || "unknown", action: "email_reset_password", success: true, message: "ok" });
  return res.json({ ok: true, message: "密码已重置，请重新登录" });
});

export default router;
