import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().startsWith("postgres"),
  PAYSTACK_SECRET_KEY: z.string().startsWith("sk_"),
  DOJAH_APP_ID: z.string().min(1),
  DOJAH_SECRET_KEY: z.string().min(1),
  DOJAH_BASE_URL: z.string().url().default("https://sandbox.dojah.io"),
  CRON_SECRET: z.string().min(16).optional(),
  BREVO_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().email().optional(),
});

export const env = envSchema.parse(process.env);
