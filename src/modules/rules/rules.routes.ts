import { Router } from "express";
import { z } from "zod";
import { registry } from "../../docs/openapi";
import { validateBody } from "../../middleware/validate";
import { parseId } from "../../lib/params";
import * as service from "./rules.service";
import { createRuleSchema, updateRuleSchema } from "./rules.schemas";

export const rulesRouter = Router();

const secured = [{ bearerAuth: [] }];
const json = (schema: z.ZodType) => ({ content: { "application/json": { schema } } });
const idParams = z.object({ id: z.string().uuid() });
const ruleSchema = z.object({
  id: z.string(), type: z.enum(["percentage", "fixed"]), value: z.number(), display: z.string(),
  destination: z.enum(["beneficiary", "savings"]), beneficiaryId: z.string().nullable(),
  priority: z.number(), active: z.boolean(), createdAt: z.string(),
});

registry.registerPath({
  method: "get", path: "/split-rules", tags: ["Split rules"], summary: "List your split rules (in execution order)",
  security: secured,
  responses: { 200: { description: "Rules", ...json(z.array(ruleSchema)) } },
});
rulesRouter.get("/", async (req, res) => {
  res.json(await service.listRules(req.user!.id));
});

registry.registerPath({
  method: "post", path: "/split-rules", tags: ["Split rules"],
  summary: "Create a rule. Percentage values are basis points (1000 = 10%); fixed values are kobo.",
  security: secured,
  request: { body: json(createRuleSchema) },
  responses: {
    201: { description: "Rule created", ...json(ruleSchema) },
    400: { description: "Invalid input" },
    404: { description: "Beneficiary not found" },
    422: { description: "Percentages would exceed 100%" },
  },
});
rulesRouter.post("/", validateBody(createRuleSchema), async (req, res) => {
  res.status(201).json(await service.createRule(req.user!.id, req.body));
});

registry.registerPath({
  method: "get", path: "/split-rules/{id}", tags: ["Split rules"], summary: "Get one rule",
  security: secured,
  request: { params: idParams },
  responses: { 200: { description: "Rule", ...json(ruleSchema) }, 404: { description: "Not found" } },
});
rulesRouter.get("/:id", async (req, res) => {
  res.json(service.toRuleDto(await service.findOwnedRule(req.user!.id, parseId(req.params.id))));
});

registry.registerPath({
  method: "patch", path: "/split-rules/{id}", tags: ["Split rules"], summary: "Change a rule's value, priority or active state",
  security: secured,
  request: { params: idParams, body: json(updateRuleSchema) },
  responses: {
    200: { description: "Updated", ...json(ruleSchema) },
    404: { description: "Not found" },
    422: { description: "Percentages would exceed 100%" },
  },
});
rulesRouter.patch("/:id", validateBody(updateRuleSchema), async (req, res) => {
  res.json(await service.updateRule(req.user!.id, parseId(req.params.id), req.body));
});

registry.registerPath({
  method: "delete", path: "/split-rules/{id}", tags: ["Split rules"], summary: "Delete a rule",
  security: secured,
  request: { params: idParams },
  responses: { 204: { description: "Deleted" }, 404: { description: "Not found" } },
});
rulesRouter.delete("/:id", async (req, res) => {
  await service.deleteRule(req.user!.id, parseId(req.params.id));
  res.status(204).end();
});
