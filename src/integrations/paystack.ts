import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../config/env";
import { AppError } from "../lib/errors";

const BASE_URL = "https://api.paystack.co";
const isTestMode = env.PAYSTACK_SECRET_KEY.startsWith("sk_test_");
type PaystackResponse<T> = { status: boolean; message: string; data: T };

async function request<T>(path: string, options: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method: options.method ?? "GET",
      headers: { Authorization: `Bearer ${env.PAYSTACK_SECRET_KEY}`, "Content-Type": "application/json" },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppError(502, "PROVIDER_UNAVAILABLE", "Payment provider is unavailable, please retry");
  }

  const json = (await res.json().catch(() => null)) as PaystackResponse<T> | null;
  if (res.ok && json?.status) return json.data;

  if (res.status === 401) {
    console.error("Paystack rejected our API key: check PAYSTACK_SECRET_KEY");
    throw new AppError(502, "PROVIDER_UNAVAILABLE", "Payment provider is unavailable, please retry");
  }
  if (res.status >= 400 && res.status < 500) {
    throw new AppError(422, "PROVIDER_REJECTED", json?.message ?? "Payment provider rejected the request");
  }
  throw new AppError(502, "PROVIDER_UNAVAILABLE", "Payment provider is unavailable, please retry");
}

export const paystack = {
  listBanks: () =>
    request<Array<{ name: string; code: string }>>("/bank?country=nigeria&currency=NGN&perPage=100"),

  createTransferRecipient: (input: { name: string; accountNumber: string; bankCode: string }) =>
    request<{ recipient_code: string; details: { account_name: string | null } }>("/transferrecipient", {
      method: "POST",
      body: { type: "nuban", name: input.name, account_number: input.accountNumber, bank_code: input.bankCode, currency: "NGN" },
    }),

  createCustomer: (input: { email: string; firstName: string; lastName: string; phone: string }) =>
    request<{ customer_code: string }>("/customer", {
      method: "POST",
      body: { email: input.email, first_name: input.firstName, last_name: input.lastName, phone: input.phone },
    }),

  createDedicatedAccount: (customerCode: string) =>
    request<{ account_number: string; account_name: string; bank: { name: string } }>("/dedicated_account", {
      method: "POST",
      body: { customer: customerCode, preferred_bank: isTestMode ? "test-bank" : "wema-bank" },
    }),

  initiateTransfer: (input: { amount: number; recipient: string; reference: string; reason: string }) =>
    request<{ transfer_code: string; status: string; reference: string }>("/transfer", {
      method: "POST",
      body: { source: "balance", currency: "NGN", amount: input.amount, recipient: input.recipient, reference: input.reference, reason: input.reason },
    }),

  isValidSignature(rawBody: Buffer, signature: string | undefined): boolean {
    if (!signature) return false;
    const expected = createHmac("sha512", env.PAYSTACK_SECRET_KEY).update(rawBody).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(signature);
    return a.length === b.length && timingSafeEqual(a, b);
  },
};
