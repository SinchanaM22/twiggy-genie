import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { AppError } from "./errors.js";
import type { Service } from "./service.js";

let secret = process.env.JWT_SECRET;
if (!secret) {
  if (process.env.NODE_ENV === "production") throw new Error("JWT_SECRET must be set in production");
  secret = crypto.randomBytes(32).toString("hex");
  console.warn("[auth] JWT_SECRET not set: using a random dev secret (tokens die on restart)");
}
export const signToken = (userId: string) => jwt.sign({ sub: userId }, secret!, { expiresIn: "30d" });

export function bearerUserId(svc: Service, header: string | undefined, queryToken?: string): string {
  const token = header?.startsWith("Bearer ") ? header.slice(7) : queryToken;
  if (!token) throw new AppError("UNAUTHENTICATED", "Missing bearer token", "Send Authorization: Bearer <token>", 401);
  try {
    const { sub } = jwt.verify(token, secret!) as { sub: string };
    svc.getUser(sub); // throws 401 if the user no longer exists
    return sub;
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError("UNAUTHENTICATED", "Invalid or expired token", undefined, 401);
  }
}

export const requireAuth = (svc: Service) => (req: Request, _res: Response, next: NextFunction) => {
  try { (req as any).userId = bearerUserId(svc, req.headers.authorization, typeof req.query.token === "string" ? req.query.token : undefined); next(); }
  catch (e) { next(e); }
};
