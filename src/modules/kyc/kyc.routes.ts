import { Router } from "express";
import { z } from "zod";
import { registry } from "../../docs/openapi";
import { validateBody } from "../../middleware/validate";
import * as service from "./kyc.service";
import { verifyKycSchema } from "./kyc.schemas";

export const kycRouter = Router();

const secured = [{ bearerAuth: [] }];
const json = (schema: z.ZodType) => ({ content: { "application/json": { schema } } });
const statusSchema = z.object({
  kycStatus: z.enum(["unverified", "pending", "verified", "failed"]),
  tier: z.string(), payouts: z.boolean(), payoutLimitPerSplit: z.string(),
});

registry.registerPath({
  method: "get", path: "/kyc/status", tags: ["KYC"], summary: "Your verification status and limits",
  security: secured,
  responses: { 200: { description: "Status", ...json(statusSchema) }, 401: { description: "Not authenticated" } },
});
kycRouter.get("/status", async (req, res) => {
  res.json(await service.getKycStatus(req.user!.id));
});

registry.registerPath({
  method: "post", path: "/kyc/verify", tags: ["KYC"],
  summary: "Verify identity with NIN or BVN + a selfie (Dojah liveness + face match). Sandbox: NIN 70123456789, BVN 22222222222.",
  security: secured,
  request: { body: json(verifyKycSchema) },
  responses: {
    200: { description: "Verification result", ...json(statusSchema.extend({ checks: z.object({ liveness: z.boolean(), faceMatch: z.boolean(), confidence: z.number().nullable() }) })) },
    400: { description: "Invalid input" },
    401: { description: "Not authenticated" },
    409: { description: "Already verified" },
    422: { description: "Provider rejected the request" },
    502: { description: "Provider unavailable, retry" },
  },
});
kycRouter.post("/verify", validateBody(verifyKycSchema), async (req, res) => {
  res.json(await service.verifyIdentity(req.user!.id, req.body));
});
