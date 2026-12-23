import crypto from "node:crypto";
import { env } from "../config/env.js";
import { getAuthProviderConfig } from "./auth-provider-settings.js";

type GoogleClaims = { iss: string; aud: string; exp: number; iat: number; nonce: string; sub: string; email: string; email_verified: boolean };
type Jwk = JsonWebKey & { kid?: string; alg?: string; use?: string };

export async function googleConfigured() {
  const config = await getAuthProviderConfig();
  return config.googleEnabled && Boolean(config.googleClientId && config.googleClientSecret);
}

export function googleRedirectUri() {
  return `${new URL(env.APP_BASE_URL).origin}/api/auth/google/callback`;
}

export function randomUrlToken() {
  return crypto.randomBytes(32).toString("base64url");
}

export function codeChallenge(verifier: string) {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

export async function authorizationUrl(state: string, nonce: string, verifier: string) {
  const config = await getAuthProviderConfig();
  if (!config.googleEnabled || !config.googleClientId || !config.googleClientSecret) throw new Error("Google authorization is not configured");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", config.googleClientId);
  url.searchParams.set("redirect_uri", googleRedirectUri());
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", codeChallenge(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export async function exchangeGoogleCode(code: string, verifier: string) {
  const config = await getAuthProviderConfig();
  if (!config.googleEnabled || !config.googleClientId || !config.googleClientSecret) throw new Error("Google authorization is not configured");
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code, code_verifier: verifier, client_id: config.googleClientId,
      client_secret: config.googleClientSecret, redirect_uri: googleRedirectUri(),
      grant_type: "authorization_code"
    }),
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`Google token exchange failed: ${response.status}`);
  const body = await response.json() as { id_token?: string };
  if (!body.id_token) throw new Error("Google did not return an ID token");
  return body.id_token;
}

let cachedKeys: Jwk[] = [];
let keysUntil = 0;
async function googleKeys() {
  if (Date.now() < keysUntil && cachedKeys.length) return cachedKeys;
  const response = await fetch("https://www.googleapis.com/oauth2/v3/certs", { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("Google JWKS unavailable");
  const body = await response.json() as { keys: Jwk[] };
  cachedKeys = body.keys;
  const maxAge = /max-age=(\d+)/.exec(response.headers.get("cache-control") || "");
  keysUntil = Date.now() + Math.min(Number(maxAge?.[1] ?? 300), 3600) * 1000;
  return cachedKeys;
}

export async function verifyGoogleIdToken(token: string, expectedNonce: string): Promise<GoogleClaims> {
  const config = await getAuthProviderConfig();
  const pieces = token.split(".");
  if (pieces.length !== 3) throw new Error("Invalid ID token");
  const header = JSON.parse(Buffer.from(pieces[0], "base64url").toString()) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unsupported ID token signature");
  const keys = await googleKeys();
  const jwk = keys.find((item) => item.kid === header.kid && item.kty === "RSA");
  if (!jwk) throw new Error("Google signing key unavailable");
  const signatureOk = crypto.verify("RSA-SHA256", Buffer.from(`${pieces[0]}.${pieces[1]}`), crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: "jwk" }), Buffer.from(pieces[2], "base64url"));
  if (!signatureOk) throw new Error("Invalid ID token signature");
  const claims = JSON.parse(Buffer.from(pieces[1], "base64url").toString()) as GoogleClaims;
  const now = Math.floor(Date.now() / 1000);
  if (!["https://accounts.google.com", "accounts.google.com"].includes(claims.iss)
    || claims.aud !== config.googleClientId || claims.exp <= now || claims.iat > now + 60
    || claims.nonce !== expectedNonce || !claims.sub || !claims.email || claims.email_verified !== true) {
    throw new Error("Invalid Google ID token claims");
  }
  return claims;
}
