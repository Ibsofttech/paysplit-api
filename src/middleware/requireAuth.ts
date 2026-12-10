import type { RequestHandler } from "express";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "../db";
import { sessions, users } from "../db/schema";
import { sha256 } from "../lib/crypto";
import { AppError } from "../lib/errors";

export const requireAuth: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) throw new AppError(401, "UNAUTHENTICATED", "Missing or invalid token");

  const [row] = await db
    .select({ sessionId: sessions.id, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(
      eq(sessions.tokenHash, sha256(header.slice(7))),
      isNull(sessions.revokedAt),
      gt(sessions.expiresAt, new Date()),
    ))
    .limit(1);

  if (!row) throw new AppError(401, "UNAUTHENTICATED", "Missing or invalid token");
  req.user = { id: row.user.id, email: row.user.email, kycStatus: row.user.kycStatus };
  req.sessionId = row.sessionId;
  next();
};
