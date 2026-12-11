import { z } from "zod";

export const verifyKycSchema = z.object({
  idType: z.enum(["nin", "bvn"]),
  idNumber: z.string().regex(/^\d{11}$/, "NIN and BVN are exactly 11 digits"),
  selfieImage: z.string().min(100, "selfieImage must be a Base64-encoded JPEG").max(6_000_000),
});

export type VerifyKycInput = z.infer<typeof verifyKycSchema>;
