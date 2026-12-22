import type { Request } from "express";
import type { AdminDoc, UserDoc } from "../lib/db.js";
import type { ObjectId } from "mongodb";

export async function startAuthSession(req: Request, type: "admin" | "user", account: (AdminDoc | UserDoc) & { _id: ObjectId }) {
  await new Promise<void>((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
  req.session.userId = String(account._id);
  req.session.userType = type;
  req.session.username = account.username;
  req.session.loginAt = Date.now();
  req.session.loginIp = req.ip;
  req.session.loginUserAgent = req.get("user-agent")?.slice(0, 256);
  await new Promise<void>((resolve, reject) => req.session.save((error) => error ? reject(error) : resolve()));
}
