import { z } from "zod";

export const createBeneficiarySchema = z.object({
  name: z.string().trim().min(1).max(60),
  accountNumber: z.string().regex(/^\d{10}$/, "Account number must be exactly 10 digits"),
  bankCode: z.string().regex(/^[0-9A-Za-z]{3,10}$/, "Invalid bank code"),
});

// Only the label can change; bank details are fixed (see design notes)
export const updateBeneficiarySchema = z.object({
  name: z.string().trim().min(1).max(60),
});

export type CreateBeneficiaryInput = z.infer<typeof createBeneficiarySchema>;
export type UpdateBeneficiaryInput = z.infer<typeof updateBeneficiarySchema>;
