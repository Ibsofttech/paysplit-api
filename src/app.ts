import express from "express";
import swaggerUi from "swagger-ui-express";
import { z } from "zod";
import { rateLimit } from "express-rate-limit";
import { registry, generateOpenApiDocument } from "./docs/openapi";
import { authRouter } from "./modules/auth/auth.routes";
import { beneficiariesRouter, banksRouter } from "./modules/beneficiaries/beneficiaries.routes";
import { rulesRouter } from "./modules/rules/rules.routes";
import { requireAuth } from "./middleware/requireAuth";
import { errorHandler } from "./middleware/errorHandler";
import { walletRouter } from "./modules/wallet/wallet.routes";
import { paystackWebhookRouter } from "./modules/webhooks/paystack.webhook";
import { kycRouter } from "./modules/kyc/kyc.routes";
import { splitsRouter, transfersRouter, historyRouter, notificationsRouter, cronRouter } from "./modules/splits/splits.routes";


const app = express();

app.use("/kyc", express.json({ limit: "6mb" }))
app.use("/kyc", rateLimit({ windowMs: 60 * 60 * 1000, limit: 10 }), requireAuth, kycRouter);
app.set("trust proxy", 1);
app.use("/splits", requireAuth, splitsRouter);
app.use("/transfers", requireAuth, transfersRouter);
app.use("/history", requireAuth, historyRouter);
app.use("/notifications", requireAuth, notificationsRouter);
app.use("/internal/cron", cronRouter); // protected by x-cron-secret, not user login
app.use(express.json({
  limit: "100kb",
  verify: (req, _res, buf) => {
    (req as express.Request).rawBody = buf; // needed to check webhook signatures
  },
}));
app.use("/wallet", requireAuth, walletRouter);
app.use("/webhooks/paystack", paystackWebhookRouter); // no requireAuth: Paystack proves itself with the signature

// ---------- System ----------
registry.registerPath({
  method: "get", path: "/health", tags: ["System"], summary: "Check that the API is running",
  responses: { 200: { description: "API is up", content: { "application/json": { schema: z.object({ status: z.string() }) } } } },
});
app.get("/health", (_req, res) => {
  res.json({ status: "ok" });
});

// ---------- Feature routes ----------
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 50 });
app.use("/auth", authLimiter, authRouter);

// Everything below requires a logged-in user
app.use("/banks", requireAuth, banksRouter);
app.use("/beneficiaries", requireAuth, beneficiariesRouter);
app.use("/split-rules", requireAuth, rulesRouter);

// ---------- Docs (after all routes) ----------
const openApiDoc = generateOpenApiDocument();
app.get("/openapi.json", (_req, res) => {
  res.json(openApiDoc);
});
app.use("/docs", swaggerUi.serve, swaggerUi.setup(openApiDoc));

// ---------- Errors (always last) ----------
app.use(errorHandler);

export default app;
