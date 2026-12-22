import type { Request, Response, NextFunction } from "express";
import { ObjectId } from "mongodb";
import { adminsCol, usersCol } from "../lib/db.js";

function unauthorized(res: Response) {
  return res.status(401).json({
    error: "UNAUTHORIZED",
    message: "请先登录"
  });
}

function forbidden(res: Response) {
  return res.status(403).json({
    error: "FORBIDDEN",
    message: "无权限访问"
  });
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId || !req.session.userType || !ObjectId.isValid(req.session.userId)) {
    return unauthorized(res);
  }
  try {
    const id = new ObjectId(req.session.userId);
    const active = req.session.userType === "admin"
      ? await adminsCol().findOne({ _id: id, status: "active" }, { projection: { _id: 1 } })
      : await usersCol().findOne({ _id: id, status: { $ne: "disabled" } }, { projection: { _id: 1 } });
    if (!active) {
      req.session.destroy(() => undefined);
      return unauthorized(res);
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId || !req.session.userType) {
    return unauthorized(res);
  }
  if (req.session.userType !== "admin") {
    return forbidden(res);
  }
  return requireAuth(req, res, next);
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  if (!req.session.userId || !req.session.userType) {
    return unauthorized(res);
  }
  if (req.session.userType !== "user") {
    return forbidden(res);
  }
  return requireAuth(req, res, next);
}
