import { Router } from "express";
import { z } from "zod";
import { registry } from "../../docs/openapi";
import { validateBody } from "../../middleware/validate";
import * as service from "./wallet.service";

export const walletRouter = Router();

const secured = [{ bearerAuth: [] }];
const json = (schema: z.ZodType) => ({ content: { "application/json": { schema } } });
const money = z.object({ kobo: z.number(), display: z.string() });
const virtualAccountSchema = z.object({ accountNumber: z.string(), bankName: z.string(), createdAt: z.string() });
const createVirtualAccountSchema = z.object({
  phone: z.string().regex(/^(\+234|0)\d{10}$/, "Use a Nigerian number, e.g. 08012345678 or +2348012345678"),
});

registry.registerPath({
  method: "get", path: "/wallet/balances", tags: ["Wallet"], summary: "Wallet and savings balances",
  security: secured,
  responses: { 200: { description: "Balances", ...json(z.object({ wallet: money, savings: money })) }, 401: { description: "Not authenticated" } },
});
walletRouter.get("/balances", async (req, res) => {
  res.json(await service.getBalances(req.user!.id));
});

registry.registerPath({
  method: "get", path: "/wallet/virtual-account", tags: ["Wallet"], summary: "Your salary collection account",
  security: secured,
  responses: { 200: { description: "Collection account", ...json(virtualAccountSchema) }, 401: { description: "Not authenticated" }, 404: { description: "Not created yet" } },
});
walletRouter.get("/virtual-account", async (req, res) => {
  res.json(await service.getVirtualAccount(req.user!.id));
});

registry.registerPath({
  method: "post", path: "/wallet/virtual-account", tags: ["Wallet"], summary: "Create your salary collection account (Paystack dedicated account)",
  security: secured,
  request: { body: json(createVirtualAccountSchema) },
  responses: {
    201: { description: "Created", ...json(virtualAccountSchema) },
    401: { description: "Not authenticated" },
    409: { description: "Already exists" },
    422: { description: "Provider rejected the request" },
  },
});
walletRouter.post("/virtual-account", validateBody(createVirtualAccountSchema), async (req, res) => {
  res.status(201).json(await service.createVirtualAccount(req.user!.id, req.body.phone));
});
