import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "../../db";
import { users, accounts, sessions, passwordResets, auditLogs } from "../../db/schema";
import { hashPassword, verifyPassword, generateToken, sha256 } from "../../lib/crypto";
import { AppError } from "../../lib/errors";
import { env } from "../../config/env";
import type { SignupInput, LoginInput, ResetPasswordInput } from "./auth.schemas";
import { sendEmail } from "../../integrations/email";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RESET_TTL_MS = 30 * 60 * 1000; // 30 minutes

function toPublicUser(u: typeof users.$inferSelect) {
  return { id: u.id, email: u.email, fullName: u.fullName, kycStatus: u.kycStatus };
}

async function createSession(userId: string) {
  const token = generateToken();
  await db.insert(sessions).values({
    userId,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  return token;
}

export async function signup(input: SignupInput, ip?: string) {
  const email = input.email.toLowerCase();
  const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
  if (existing) throw new AppError(409, "EMAIL_TAKEN", "An account with this email already exists");

  const passwordHash = await hashPassword(input.password);

  const user = await db.transaction(async (tx) => {
    const [created] = await tx.insert(users).values({ email, passwordHash, fullName: input.fullName }).returning();
    if (!created) throw new Error("User insert failed");
    await tx.insert(accounts).values([
      { userId: created.id, type: "wallet", name: "Main wallet" },
      { userId: created.id, type: "savings", name: "Savings" },
    ]);
    await tx.insert(auditLogs).values({ userId: created.id, action: "auth.signup", ip: ip ?? null });
    return created;
  });

  return { user: toPublicUser(user), token: await createSession(user.id) };
}

export async function login(input: LoginInput, ip?: string) {
  const user = await db.query.users.findFirst({ where: eq(users.email, input.email.toLowerCase()) });
  const valid = user ? await verifyPassword(input.password, user.passwordHash) : false;

  if (!user || !valid) {
    await db.insert(auditLogs).values({ userId: user?.id ?? null, action: "auth.login_failed", ip: ip ?? null });
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  await db.insert(auditLogs).values({ userId: user.id, action: "auth.login", ip: ip ?? null });
  return { user: toPublicUser(user), token: await createSession(user.id) };
}

export async function logout(sessionId: string) {
  await db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, sessionId));
}

export async function getMe(userId: string) {
  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");
  return toPublicUser(user);
}

export async function forgotPassword(email: string) {
  const user = await db.query.users.findFirst({ where: eq(users.email, email.toLowerCase()) });
  if (!user) return; // same response either way: don't reveal which emails exist

  const token = generateToken();
  await db.insert(passwordResets).values({
    userId: user.id,
    tokenHash: sha256(token),
    expiresAt: new Date(Date.now() + RESET_TTL_MS),
  });
  await db.insert(auditLogs).values({ userId: user.id, action: "auth.password_reset_requested" });

  // TODO: send by email (notifications step)
    await sendEmail({
    to: user.email,
    subject: "Reset your PaySplit password",
    text:
      `Hi ${user.fullName},\n\n` +
      `Use this code to reset your password. It expires in 30 minutes and works once:\n\n${token}\n\n` +
      `Send it with your new password to POST /auth/reset-password.\n` +
      `If you didn't ask for this, you can ignore this email.\n\n- PaySplit`,
  });
  if (env.NODE_ENV !== "production") console.log(`[dev] password reset token for ${user.email}: ${token}`);
}

export async function resetPassword(input: ResetPasswordInput) {
  const reset = await db.query.passwordResets.findFirst({
    where: and(
      eq(passwordResets.tokenHash, sha256(input.token)),
      isNull(passwordResets.usedAt),
      gt(passwordResets.expiresAt, new Date()),
    ),
  });
  if (!reset) throw new AppError(400, "INVALID_RESET_TOKEN", "Reset link is invalid or has expired");

  const passwordHash = await hashPassword(input.password);
  await db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, reset.userId));
    await tx.update(passwordResets).set({ usedAt: new Date() }).where(eq(passwordResets.id, reset.id));
    await tx.update(sessions).set({ revokedAt: new Date() })
      .where(and(eq(sessions.userId, reset.userId), isNull(sessions.revokedAt)));
    await tx.insert(auditLogs).values({ userId: reset.userId, action: "auth.password_reset" });
  });
}
