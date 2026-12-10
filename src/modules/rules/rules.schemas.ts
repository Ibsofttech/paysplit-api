import { z } from "zod";

export const createRuleSchema = z.object({
  type: z.enum(["percentage", "fixed"]),
  // percentage: basis points (1000 = 10%); fixed: kobo (10000000 = ₦100,000)
  value: z.number().int().positive().max(100_000_000_000),
  destination: z.enum(["beneficiary", "savings"]),
  beneficiaryId: z.string().uuid().optional(),
  priority: z.number().int().min(0).max(1000).default(0),
})
  .refine((r) => r.type !== "percentage" || r.value <= 10_000, {
    message: "Percentage is in basis points and cannot exceed 10000 (100%)", path: ["value"],
  })
  .refine((r) => (r.destination === "beneficiary") === (r.beneficiaryId !== undefined), {
    message: "beneficiaryId is required for 'beneficiary' rules and must be omitted for 'savings'", path: ["beneficiaryId"],
  });

export const updateRuleSchema = z.object({
  value: z.number().int().positive().max(100_000_000_000).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  active: z.boolean().optional(),
}).refine((r) => Object.keys(r).length > 0, { message: "Provide at least one field to update" });

export type CreateRuleInput = z.infer<typeof createRuleSchema>;
export type UpdateRuleInput = z.infer<typeof updateRuleSchema>;
