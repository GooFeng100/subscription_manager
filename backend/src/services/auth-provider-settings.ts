import crypto from "node:crypto";
import { z } from "zod";
import { env } from "../config/env.js";
import { systemStateCol } from "../lib/db.js";

const KEY = "auth_provider_settings";
const schema = z.object({
  emailEnabled: z.boolean(),
  emailFrom: z.string(),
  resendApiKey: z.string(),
  googleEnabled: z.boolean(),
  googleClientId: z.string(),
  googleClientSecret: z.string()
});
export type AuthProviderConfig = z.infer<typeof schema>;
export const authProviderUpdateSchema = z.object({
  emailEnabled: z.boolean(),
  emailFrom: z.string().trim().max(254),
  resendApiKey: z.string().max(512).optional(),
  googleEnabled: z.boolean(),
  googleClientId: z.string().trim().max(512),
  googleClientSecret: z.string().max(512).optional()
}).strict();

function encryptionKey() {
  return crypto.createHash("sha256").update(`subscription-manager:auth-providers:${env.SESSION_SECRET}`).digest();
}
function seal(value: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(":");
}
function open(value: string) {
  const parts = value.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Invalid stored auth credential");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(parts[1], "base64url"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
}
function defaults(): AuthProviderConfig {
  return {
    emailEnabled: false,
    emailFrom: "",
    resendApiKey: "",
    googleEnabled: false,
    googleClientId: "",
    googleClientSecret: ""
  };
}
export async function getAuthProviderConfig(): Promise<AuthProviderConfig> {
  const doc = await systemStateCol().findOne({ key: KEY });
  if (!doc?.payload) return defaults();
  const payload = doc.payload;
  return schema.parse({
    emailEnabled: payload.emailEnabled,
    emailFrom: payload.emailFrom,
    resendApiKey: open(String(payload.resendApiKeyEncrypted)),
    googleEnabled: payload.googleEnabled,
    googleClientId: payload.googleClientId,
    googleClientSecret: open(String(payload.googleClientSecretEncrypted))
  });
}
export async function getAuthProviderSettingsView() {
  const config = await getAuthProviderConfig();
  return {
    emailEnabled: config.emailEnabled,
    emailFrom: config.emailFrom,
    hasResendApiKey: Boolean(config.resendApiKey),
    googleEnabled: config.googleEnabled,
    googleClientId: config.googleClientId,
    hasGoogleClientSecret: Boolean(config.googleClientSecret),
    googleRedirectUri: `${new URL(env.APP_BASE_URL).origin}/api/auth/google/callback`
  };
}
export async function updateAuthProviderSettings(input: z.infer<typeof authProviderUpdateSchema>) {
  const current = await getAuthProviderConfig();
  const next = schema.parse({
    emailEnabled: input.emailEnabled,
    emailFrom: input.emailFrom,
    resendApiKey: input.resendApiKey?.trim() || current.resendApiKey,
    googleEnabled: input.googleEnabled,
    googleClientId: input.googleClientId,
    googleClientSecret: input.googleClientSecret?.trim() || current.googleClientSecret
  });
  if (next.emailEnabled && (!/^\S+@[^\s@]+\.[^\s@]+$/.test(next.emailFrom) || !next.resendApiKey)) {
    throw new Error("启用邮箱验证前，请填写有效发件邮箱和 Resend API Key");
  }
  if (next.googleEnabled && (!next.googleClientId || !next.googleClientSecret)) {
    throw new Error("启用 Google 授权前，请填写客户端 ID 和密钥");
  }
  await systemStateCol().updateOne(
    { key: KEY },
    { $set: { payload: {
      emailEnabled: next.emailEnabled,
      emailFrom: next.emailFrom,
      resendApiKeyEncrypted: seal(next.resendApiKey),
      googleEnabled: next.googleEnabled,
      googleClientId: next.googleClientId,
      googleClientSecretEncrypted: seal(next.googleClientSecret)
    }, updated_at: new Date() } },
    { upsert: true }
  );
  return getAuthProviderSettingsView();
}
