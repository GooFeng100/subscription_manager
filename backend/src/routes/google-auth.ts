import { Router } from "express";
import type { RequestHandler } from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { ObjectId } from "mongodb";
import { z } from "zod";
import { env } from "../config/env.js";
import { redis } from "../lib/redis.js";
import { adminsCol, userIdentitiesCol, usersCol } from "../lib/db.js";
import { requireUser } from "../middleware/require-role.js";
import { getDefaultNodeGroup } from "../services/node-groups.js";
import { getRuntimeSettings } from "../lib/runtime-settings.js";
import { startAuthSession } from "../services/session-auth.js";
import { normalizeEmail } from "../services/email-code.js";
import { checkRegisterIpLimit, recordRegisterIp } from "../services/register-guard.js";
import { safeHandler } from "../lib/async-route.js";
import { authorizationUrl, exchangeGoogleCode, googleConfigured, randomUrlToken, verifyGoogleIdToken } from "../services/google-oidc.js";

const router = Router();
const post = (path: string, ...handlers: RequestHandler[]) => router.post(path, ...handlers.map(safeHandler));
const get = (path: string, ...handlers: RequestHandler[]) => router.get(path, ...handlers.map(safeHandler));
const STATE_COOKIE = "sm_google_state";
const passwordSchema = z.string().min(8).max(128);

function cookieOptions(maxAge: number, path: string) {
  return { httpOnly: true, secure: env.SESSION_COOKIE_SECURE === "true", sameSite: "lax" as const, maxAge, path };
}
function cookieValue(header: string | undefined, name: string) {
  const match = header?.split("; ").find((part) => part.startsWith(`${name}=`));
  return match?.slice(name.length + 1);
}
function stateKey(value: string) { return `sm:google:state:${value}`; }
function googleUsernameBase(email: string) {
  const local = email.split("@")[0].replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
  const withLetter = /^[a-z]/.test(local) ? local : `user${local}`;
  return (withLetter.length >= 8 ? withLetter : `user${withLetter}`).slice(0, 64);
}
function usernameCandidate(base: string, attempt: number) {
  return attempt === 0 && base.length >= 8 ? base : `${base.slice(0, 58)}${crypto.randomBytes(3).toString("hex")}`;
}
function isLegacyGoogleUsername(username: string, email: string) {
  const prefix = email.split("@")[0].replace(/[^a-zA-Z0-9]/g, "").slice(0, 18).toLowerCase();
  const oldBase = `google${prefix}`;
  return username.startsWith(oldBase) && /^[a-f0-9]{10}$/.test(username.slice(oldBase.length));
}
async function shortenLegacyGoogleUsername(user: { _id: ObjectId; username: string }, email: string) {
  if (!isLegacyGoogleUsername(user.username, email)) return;
  const base = googleUsernameBase(email);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const username = usernameCandidate(base, attempt);
    if (username === env.ADMIN_USERNAME || await adminsCol().findOne({ username })) continue;
    try {
      const result = await usersCol().updateOne({ _id: user._id, username: user.username }, { $set: { username, updated_at: new Date() } });
      if (result.matchedCount === 1) user.username = username;
      return;
    } catch (error) {
      if (!(error instanceof Error && error.message.includes("E11000"))) {
        console.error("Google username update failed:", error);
        return;
      }
    }
  }
}

async function begin(req: import("express").Request, res: import("express").Response, mode: "login" | "bind") {
  if (!await googleConfigured()) return res.status(503).json({ message: "Google 登录尚未配置" });
  const state = randomUrlToken();
  const nonce = randomUrlToken();
  const verifier = randomUrlToken();
  await redis.set(stateKey(state), JSON.stringify({ mode, nonce, verifier, userId: mode === "bind" ? req.session.userId : null, sid: mode === "bind" ? req.sessionID : null }), "EX", 600);
  res.cookie(STATE_COOKIE, state, cookieOptions(600000, "/api/auth/google/callback"));
  const url = await authorizationUrl(state, nonce, verifier);
  return mode === "login" ? res.redirect(url) : res.json({ url });
}

get("/google/start", async (req, res) => begin(req, res, "login"));

post("/google/bind/start", requireUser, async (req, res) => {
  const parsed = z.object({ password: passwordSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "请输入当前密码" });
  const user = await usersCol().findOne({ _id: new ObjectId(req.session.userId) });
  if (!user?.password_hash || !await bcrypt.compare(parsed.data.password, user.password_hash)) return res.status(403).json({ message: "当前密码不正确" });
  return begin(req, res, "bind");
});

get("/google/callback", async (req, res) => {
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const cookie = cookieValue(req.get("cookie"), STATE_COOKIE);
  res.clearCookie(STATE_COOKIE, cookieOptions(0, "/api/auth/google/callback"));
  if (!state || !code || !cookie || state !== cookie || !await googleConfigured()) return res.redirect("/login?error=google_failed");
  const raw = await redis.getdel(stateKey(state));
  if (!raw) return res.redirect("/login?error=google_failed");
  try {
    const flow = JSON.parse(raw) as { mode: "login" | "bind"; nonce: string; verifier: string; userId: string | null; sid: string | null };
    const idToken = await exchangeGoogleCode(code, flow.verifier);
    const claims = await verifyGoogleIdToken(idToken, flow.nonce);
    const email = normalizeEmail(claims.email);
    const existing = await userIdentitiesCol().findOne({ provider: "google", provider_subject: claims.sub });
    if (flow.mode === "bind") {
      if (!flow.userId || flow.sid !== req.sessionID || req.session.userId !== flow.userId || req.session.userType !== "user") return res.redirect("/account/security?error=google_failed");
      const user = await usersCol().findOne({ _id: new ObjectId(flow.userId) });
      if (!user || user.status === "disabled" || existing) return res.redirect("/account/security?error=google_in_use");
      const now = new Date();
      await userIdentitiesCol().insertOne({ user_id: user._id, provider: "google", provider_subject: claims.sub, provider_email: email, status: "active", verified_at: now, created_at: now, updated_at: now });
      return res.redirect("/account/security?google=bound");
    }
    if (existing?.status === "active" && existing.user_id) {
      const user = await usersCol().findOne({ _id: existing.user_id });
      if (!user || user.status === "disabled") return res.redirect("/login?error=account_unavailable");
      await userIdentitiesCol().updateOne({ _id: existing._id }, { $set: { provider_email: email, updated_at: new Date() } });
      await shortenLegacyGoogleUsername(user, email);
      await usersCol().updateOne({ _id: user._id }, { $set: { last_login_at: new Date(), updated_at: new Date() } });
      await startAuthSession(req, "user", user as typeof user & { _id: ObjectId });
      return res.redirect("/dashboard");
    }
    if (existing || await userIdentitiesCol().findOne({ provider: "email", provider_subject: email })) {
      return res.redirect("/login?error=link_existing_account");
    }
    const settings = await getRuntimeSettings();
    if (!settings.registration_enabled) return res.redirect("/login?error=registration_disabled");
    if (!await checkRegisterIpLimit(req.ip || "unknown")) return res.redirect("/login?error=registration_limited");
    const now = new Date();
    let pendingId: ObjectId | null = null;
    let insertedUserId: ObjectId | null = null;
    let linked = false;
    try {
      const pending = await userIdentitiesCol().insertOne({ provider: "google", provider_subject: claims.sub, provider_email: email, status: "pending", verified_at: now, created_at: now, updated_at: now });
      pendingId = pending.insertedId;
      const group = await getDefaultNodeGroup();
      let created: { insertedId: ObjectId } | null = null;
      const usernameBase = googleUsernameBase(email);
      for (let attempt = 0; attempt < 8 && !created; attempt += 1) {
        const username = usernameCandidate(usernameBase, attempt);
        if (username === env.ADMIN_USERNAME || await adminsCol().findOne({ username })) continue;
        try {
          created = await usersCol().insertOne({ username, password_hash: null, sub_token: null, node_group_id: group._id, status: "inactive", expire_at: null, disable_after: null, created_at: now, updated_at: now, last_login_at: null });
        } catch (error) {
          if (!(error instanceof Error && error.message.includes("E11000"))) throw error;
        }
      }
      if (!created) throw new Error("Unable to allocate Google username");
      insertedUserId = created.insertedId;
      const linkResult = await userIdentitiesCol().updateOne({ _id: pendingId, status: "pending" }, { $set: { user_id: created.insertedId, status: "active", updated_at: new Date() } });
      if (linkResult.matchedCount !== 1) throw new Error("Identity reservation disappeared");
      linked = true;
      await recordRegisterIp(req.ip || "unknown");
      const user = await usersCol().findOne({ _id: created.insertedId });
      if (!user) throw new Error("Google account missing after creation");
      await startAuthSession(req, "user", user as typeof user & { _id: ObjectId });
      return res.redirect("/dashboard");
    } catch (error) {
      if (!linked) {
        try {
          if (insertedUserId) await usersCol().deleteOne({ _id: insertedUserId });
          if (pendingId) await userIdentitiesCol().deleteOne({ _id: pendingId, status: "pending" });
        } catch (compensationError) { console.error("Google registration compensation failed:", compensationError); }
      }
      console.error("Google automatic registration failed:", error);
      return res.redirect("/login?error=google_failed");
    }
  } catch (error) {
    console.error("Google OAuth callback failed:", error);
    return res.redirect("/login?error=google_failed");
  }
});

post("/google/unbind", requireUser, async (req, res) => {
  const parsed = z.object({ password: passwordSchema }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "请输入当前密码" });
  const userId = new ObjectId(req.session.userId);
  const user = await usersCol().findOne({ _id: userId });
  if (!user?.password_hash) return res.status(409).json({ message: "请先设置密码，再解除 Google 绑定" });
  if (!await bcrypt.compare(parsed.data.password, user.password_hash)) return res.status(403).json({ message: "当前密码不正确" });
  await userIdentitiesCol().deleteOne({ user_id: userId, provider: "google", status: "active" });
  return res.json({ ok: true });
});

export default router;
