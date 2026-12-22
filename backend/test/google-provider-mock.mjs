import crypto from "node:crypto";

if (process.env.NODE_ENV !== "test" || process.env.GOOGLE_MOCK_AUTH !== "1") {
  throw new Error("Google provider mock may only run in isolated tests");
}

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "isolated-google-key", alg: "RS256", use: "sig" };
const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url === "https://oauth2.googleapis.com/token") {
    const params = new URLSearchParams(init?.body);
    const payload = JSON.parse(Buffer.from(params.get("code") || "", "base64url").toString());
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: "https://accounts.google.com", aud: process.env.GOOGLE_CLIENT_ID, sub: payload.sub, email: payload.email, email_verified: true, nonce: payload.nonce, iat: now, exp: now + 300 };
    const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: jwk.kid })).toString("base64url");
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signature = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${body}`), privateKey).toString("base64url");
    return new Response(JSON.stringify({ id_token: `${header}.${body}.${signature}` }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  if (url === "https://www.googleapis.com/oauth2/v3/certs") {
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "Content-Type": "application/json", "Cache-Control": "max-age=300" } });
  }
  if (url === "https://api.resend.com/emails") {
    return new Response(JSON.stringify({ id: "isolated-email" }), { status: 200, headers: { "Content-Type": "application/json" } });
  }
  return originalFetch(input, init);
};
