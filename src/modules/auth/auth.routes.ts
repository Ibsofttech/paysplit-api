import { Router } from "express";
import { z } from "zod";
import { registry } from "../../docs/openapi";
import { validateBody } from "../../middleware/validate";
import { requireAuth } from "../../middleware/requireAuth";
import * as auth from "./auth.service";
import { signupSchema, loginSchema, forgotPasswordSchema, resetPasswordSchema } from "./auth.schemas";

export const authRouter = Router();

const userSchema = z.object({ id: z.string(), email: z.string(), fullName: z.string(), kycStatus: z.string() });
const authResponse = z.object({ user: userSchema, token: z.string() });
const json = (schema: z.ZodType) => ({ content: { "application/json": { schema } } });

registry.registerPath({
  method: "post", path: "/auth/signup", tags: ["Auth"], summary: "Create an account",
  request: { body: json(signupSchema) },
  responses: { 201: { description: "Account created", ...json(authResponse) }, 400: { description: "Invalid input" }, 409: { description: "Email already registered" } },
});
authRouter.post("/signup", validateBody(signupSchema), async (req, res) => {
  res.status(201).json(await auth.signup(req.body, req.ip));
});

registry.registerPath({
  method: "post", path: "/auth/login", tags: ["Auth"], summary: "Log in and receive a session token",
  request: { body: json(loginSchema) },
  responses: { 200: { description: "Logged in", ...json(authResponse) }, 401: { description: "Invalid email or password" } },
});
authRouter.post("/login", validateBody(loginSchema), async (req, res) => {
  res.json(await auth.login(req.body, req.ip));
});

registry.registerPath({
  method: "post", path: "/auth/logout", tags: ["Auth"], summary: "End the current session",
  security: [{ bearerAuth: [] }],
  responses: { 204: { description: "Logged out" }, 401: { description: "Not authenticated" } },
});
authRouter.post("/logout", requireAuth, async (req, res) => {
  await auth.logout(req.sessionId!);
  res.status(204).end();
});

registry.registerPath({
  method: "get", path: "/auth/me", tags: ["Auth"], summary: "Get the current user",
  security: [{ bearerAuth: [] }],
  responses: { 200: { description: "Current user", ...json(userSchema) }, 401: { description: "Not authenticated" } },
});
authRouter.get("/me", requireAuth, async (req, res) => {
  res.json(await auth.getMe(req.user!.id));
});

registry.registerPath({
  method: "post", path: "/auth/forgot-password", tags: ["Auth"], summary: "Request a password reset",
  request: { body: json(forgotPasswordSchema) },
  responses: { 202: { description: "If the email exists, a reset link is sent" } },
});
authRouter.post("/forgot-password", validateBody(forgotPasswordSchema), async (req, res) => {
  await auth.forgotPassword(req.body.email);
  res.status(202).json({ message: "If that email is registered, a reset link has been sent" });
});

registry.registerPath({
  method: "post", path: "/auth/reset-password", tags: ["Auth"], summary: "Set a new password using a reset token",
  request: { body: json(resetPasswordSchema) },
  responses: { 204: { description: "Password changed" }, 400: { description: "Invalid or expired token" } },
});
authRouter.post("/reset-password", validateBody(resetPasswordSchema), async (req, res) => {
  await auth.resetPassword(req.body);
  res.status(204).end();
});
