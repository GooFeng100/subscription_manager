import type { Request } from "express";
import { env } from "../config/env.js";
import { boolFromEnv } from "../lib/utils.js";

export function turnstileConfigured() {
  return boolFromEnv(env.TURNSTILE_ENABLED, false);
}

export async function verifyTurnstile(req: Request, action: string) {
  if (!turnstileConfigured()) return true;
  if (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY) return false;
  const token = typeof req.body?.turnstileToken === "string" ? req.body.turnstileToken : "";
  if (!token || token.length > 2048) return false;
  try {
    const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: req.ip }),
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) return false;
    const result = await response.json() as { success?: boolean; hostname?: string; action?: string };
    const expectedHost = new URL(env.APP_BASE_URL).hostname;
    return result.success === true && result.hostname === expectedHost && result.action === action;
  } catch {
    return false;
  }
}
