import crypto from "node:crypto";
import { env } from "../config/env.js";
import { redis } from "../lib/redis.js";
import { getAuthProviderConfig } from "./auth-provider-settings.js";

export type EmailCodePurpose = "register" | "bind" | "login" | "reset";

export async function emailAuthConfigured() {
  const config = await getAuthProviderConfig();
  return config.emailEnabled && Boolean(config.emailFrom && config.resendApiKey);
}

export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}

function digest(value: string) {
  return crypto.createHmac("sha256", env.SESSION_SECRET).update(value).digest("hex");
}

function codeKey(purpose: EmailCodePurpose, email: string) {
  return `sm:email-code:${purpose}:${digest(email)}`;
}

function resendKey(purpose: EmailCodePurpose, email: string) {
  return `sm:email-resend:${purpose}:${digest(email)}`;
}

export async function sendEmailCode(purpose: EmailCodePurpose, email: string, ip: string) {
  const config = await getAuthProviderConfig();
  if (!config.emailEnabled || !config.emailFrom || !config.resendApiKey) {
    throw new Error("Email delivery is not configured");
  }
  const ipKey = `sm:email-rate:ip:${digest(ip)}`;
  const emailKey = `sm:email-rate:addr:${digest(email)}`;
  const [ipCount, emailCount] = await Promise.all([redis.incr(ipKey), redis.incr(emailKey)]);
  if (ipCount === 1) await redis.expire(ipKey, 3600);
  if (emailCount === 1) await redis.expire(emailKey, 3600);
  if (ipCount > 20 || emailCount > 5) return false;

  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  const key = resendKey(purpose, email);
  const reservation = crypto.randomUUID();
  const reserved = await redis.set(key, reservation, "EX", 60, "NX");
  if (reserved !== "OK") return false;
  const labels: Record<EmailCodePurpose, string> = {
    register: "注册", bind: "绑定邮箱", login: "登录", reset: "重置密码"
  };
  try {
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        from: config.emailFrom,
        to: [email],
        subject: `订阅分发系统${labels[purpose]}验证码`,
        text: `您的验证码是 ${code}，5 分钟内有效。若非本人操作，请忽略。`
      }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`Email provider returned ${response.status}`);
    // A new delivery replaces the previous code; the previous code remains valid if delivery fails.
    await redis.set(codeKey(purpose, email), `${digest(`${purpose}:${email}:${code}`)}:3`, "EX", 300);
  } catch (error) {
    // Only remove this request's resend reservation.
    await redis.eval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0", 1, key, reservation);
    throw error;
  }
  return true;
}

const CONSUME_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then return 0 end
local hash, attempts = string.match(value, '^([^:]+):([0-9]+)$')
if hash == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
attempts = tonumber(attempts) - 1
if attempts <= 0 then redis.call('DEL', KEYS[1])
else redis.call('SET', KEYS[1], hash .. ':' .. attempts, 'KEEPTTL') end
return 0
`;

export async function consumeEmailCode(purpose: EmailCodePurpose, email: string, code: string) {
  if (!/^\d{6}$/.test(code)) return false;
  const result = await redis.eval(CONSUME_SCRIPT, 1, codeKey(purpose, email), digest(`${purpose}:${email}:${code}`));
  return result === 1;
}
