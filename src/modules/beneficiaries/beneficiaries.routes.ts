import { Router } from "express";
import { z } from "zod";
import { registry } from "../../docs/openapi";
import { validateBody } from "../../middleware/validate";
import { parseId } from "../../lib/params";
import { paystack } from "../../integrations/paystack";
import * as service from "./beneficiaries.service";
import { createBeneficiarySchema, updateBeneficiarySchema } from "./beneficiaries.schemas";

export const beneficiariesRouter = Router();
export const banksRouter = Router();

const secured = [{ bearerAuth: [] }];
const json = (schema: z.ZodType) => ({ content: { "application/json": { schema } } });
const idParams = z.object({ id: z.string().uuid() });
const beneficiarySchema = z.object({
  id: z.string(), name: z.string(), bankCode: z.string(), accountNumber: z.string(), createdAt: z.string(),
});

// ---------- Banks ----------
registry.registerPath({
  method: "get", path: "/banks", tags: ["Beneficiaries"], summary: "List Nigerian banks and their codes",
  security: secured,
  responses: { 200: { description: "Banks", ...json(z.array(z.object({ name: z.string(), code: z.string() }))) } },
});
banksRouter.get("/", async (_req, res) => {
  const banks = await paystack.listBanks();
  res.json(banks.map((b) => ({ name: b.name, code: b.code })));
});

// ---------- Beneficiaries ----------
registry.registerPath({
  method: "get", path: "/beneficiaries", tags: ["Beneficiaries"], summary: "List your beneficiaries",
  security: secured,
  responses: { 200: { description: "Beneficiaries", ...json(z.array(beneficiarySchema)) } },
});
beneficiariesRouter.get("/", async (req, res) => {
  res.json(await service.listBeneficiaries(req.user!.id));
});

registry.registerPath({
  method: "post", path: "/beneficiaries", tags: ["Beneficiaries"], summary: "Add a beneficiary (verified with Paystack)",
  security: secured,
  request: { body: json(createBeneficiarySchema) },
  responses: {
    201: { description: "Beneficiary added", ...json(beneficiarySchema.extend({ verifiedAccountName: z.string().nullable() })) },
    400: { description: "Invalid input" },
    409: { description: "Already a beneficiary" },
    422: { description: "Bank account could not be verified" },
  },
});
beneficiariesRouter.post("/", validateBody(createBeneficiarySchema), async (req, res) => {
  res.status(201).json(await service.createBeneficiary(req.user!.id, req.body));
});

registry.registerPath({
  method: "get", path: "/beneficiaries/{id}", tags: ["Beneficiaries"], summary: "Get one beneficiary",
  security: secured,
  request: { params: idParams },
  responses: { 200: { description: "Beneficiary", ...json(beneficiarySchema) }, 404: { description: "Not found" } },
});
beneficiariesRouter.get("/:id", async (req, res) => {
  const b = await service.findOwnedBeneficiary(req.user!.id, parseId(req.params.id));
  res.json(service.toBeneficiaryDto(b));
});

registry.registerPath({
  method: "patch", path: "/beneficiaries/{id}", tags: ["Beneficiaries"], summary: "Rename a beneficiary",
  security: secured,
  request: { params: idParams, body: json(updateBeneficiarySchema) },
  responses: { 200: { description: "Updated", ...json(beneficiarySchema) }, 404: { description: "Not found" } },
});
beneficiariesRouter.patch("/:id", validateBody(updateBeneficiarySchema), async (req, res) => {
  res.json(await service.updateBeneficiary(req.user!.id, parseId(req.params.id), req.body));
});

registry.registerPath({
  method: "delete", path: "/beneficiaries/{id}", tags: ["Beneficiaries"], summary: "Remove a beneficiary and disable rules that pay them",
  security: secured,
  request: { params: idParams },
  responses: { 204: { description: "Removed" }, 404: { description: "Not found" } },
});
beneficiariesRouter.delete("/:id", async (req, res) => {
  await service.deleteBeneficiary(req.user!.id, parseId(req.params.id));
  res.status(204).end();
});
