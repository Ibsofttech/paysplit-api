import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().startsWith("postgres"),
  PAYSTACK_SECRET_KEY: z.string().startsWith("sk_"),
});

export const env = envSchema.parse(process.env);
