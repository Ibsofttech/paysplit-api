import { Router } from "express";
import { eq } from "drizzle-orm";
import { db } from "../../db";
import { auditLogs, users, virtualAccounts, webhookEvents } from "../../db/schema";
import { paystack } from "../../integrations/paystack";
import { getSystemAccount, getUserAccount, postLedgerTransaction } from "../ledger/ledger.service";
import { markTransferFailed, markTransferSucceeded } from "../transfers/transfers.service";
import { runSplit } from "../splits/splits.engine";

export const paystackWebhookRouter = Router();

type ChargeData = {
  reference?: string;
  amount?: number;
  currency?: string;
  customer?: { customer_code?: string };
  metadata?: { userId?: string } | null;
};

paystackWebhookRouter.post("/", async (req, res) => {
  const signature = req.header("x-paystack-signature");
  if (!req.rawBody || !paystack.isValidSignature(req.rawBody, signature)) {
    res.status(401).json({ error: { code: "INVALID_SIGNATURE", message: "Invalid signature" } });
    return;
  }

  const event = req.body as { event?: string; data?: Record<string, any> };
  const data = event.data ?? {};
  let credited: { userId: string; amount: number; reference: string } | null = null;

  if (event.event === "charge.success") {
    credited = await handleChargeSuccess(data as ChargeData);
  } else if (event.event?.startsWith("transfer.") && typeof data.reference === "string") {
    await db.insert(webhookEvents)
      .values({ provider: "paystack", eventKey: `${event.event}:${data.reference}`, payload: data })
      .onConflictDoNothing();
    if (event.event === "transfer.success") await markTransferSucceeded(data.reference);
    if (event.event === "transfer.failed") await markTransferFailed(data.reference, String(data.reason ?? "Transfer failed"));
    if (event.event === "transfer.reversed") await markTransferFailed(data.reference, "Transfer reversed by bank", "reversed");
  }

  // Acknowledge fast, then do the slower split work
  res.sendStatus(200);

  if (credited) {
    try {
      await runSplit(credited.userId, { trigger: "payin", runKey: `payin:${credited.reference}`, amount: credited.amount });
    } catch (err) {
      console.error("Split after pay-in failed; the scheduled run will pick up the balance", err);
    }
  }
});

async function handleChargeSuccess(data: ChargeData) {
  const { reference, amount, currency } = data;
  if (!reference || !amount || !Number.isSafeInteger(amount) || amount <= 0 || currency !== "NGN") {
    console.warn("Ignoring malformed charge.success", { reference });
    return null;
  }

  return db.transaction(async (tx) => {
    const inserted = await tx.insert(webhookEvents)
      .values({ provider: "paystack", eventKey: `charge.success:${reference}`, payload: data })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (inserted.length === 0) return null; // duplicate delivery

    let userId: string | undefined;
    const customerCode = data.customer?.customer_code;
    if (customerCode) {
      const va = await tx.query.virtualAccounts.findFirst({ where: eq(virtualAccounts.providerCustomerCode, customerCode) });
      userId = va?.userId;
    }
    if (!userId && data.metadata?.userId) {
      const user = await tx.query.users.findFirst({ where: eq(users.id, data.metadata.userId) });
      userId = user?.id;
    }
    if (!userId) {
      console.warn("charge.success for unknown customer", { reference });
      return null;
    }

    const inflow = await getSystemAccount(tx, "paystack_inflow");
    const wallet = await getUserAccount(tx, userId, "wallet");
    await postLedgerTransaction(tx, {
      userId, kind: "payin", reference: `payin:${reference}`, description: "Salary received",
      entries: [{ accountId: inflow.id, amount: -amount }, { accountId: wallet.id, amount }],
    });
    await tx.insert(auditLogs).values({ userId, action: "wallet.payin_received", metadata: { reference, amount } });
    return { userId, amount, reference };
  });
}
