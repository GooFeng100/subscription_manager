import crypto from "node:crypto";

export async function seedProviderSettings(db, sessionSecret, values) {
  const key = crypto.createHash("sha256").update(`subscription-manager:auth-providers:${sessionSecret}`).digest();
  const seal = (value) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(":");
  };
  await db.collection("system_state").updateOne(
    { key: "auth_provider_settings" },
    { $set: { payload: {
      emailEnabled: values.emailEnabled,
      emailFrom: values.emailFrom,
      resendApiKeyEncrypted: seal(values.resendApiKey),
      googleEnabled: values.googleEnabled,
      googleClientId: values.googleClientId,
      googleClientSecretEncrypted: seal(values.googleClientSecret)
    }, updated_at: new Date() } },
    { upsert: true }
  );
}
