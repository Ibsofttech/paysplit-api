import { Router } from "express";
import { eq } from "drizzle-orm";
import { db } from "../../db";
import { users, virtualAccounts, webhookEvents, auditLogs } from "../../db/schema";
import { paystack } from "../../integrations/paystack";
import { getSystemAccount, getUserAccount, postLedgerTransaction } from "../ledger/ledger.service";

export const paystackWebhookRouter = Router();

type ChargeData = {
  reference?: string;
  amount?: number;
  currency?: string;
  customer?: { customer_code?: string };
  metadata?: { userId?: string } | null;
};

paystackWebhookRouter.post("/", async (req, res) => {
  // 1. Is this really from Paystack?
  const signature = req.header("x-paystack-signature");
  if (!req.rawBody || !paystack.isValidSignature(req.rawBody, signature)) {
    res.status(401).json({ error: { code: "INVALID_SIGNATURE", message: "Invalid signature" } });
    return;
  }

  const event = req.body as { event?: string; data?: ChargeData };

  if (event.event === "charge.success") {
    await handleChargeSuccess(event.data ?? {});
  }
  // Transfer events are added in the transfers step.

  // 2. Always 200 for events we handled or don't use, so Paystack stops retrying
  res.sendStatus(200);
});

async function handleChargeSuccess(data: ChargeData) {
  const { reference, amount, currency } = data;
  if (!reference || !Number.isSafeInteger(amount) || !amount || amount <= 0 || currency !== "NGN") {
    console.warn("Ignoring malformed charge.success", { reference });
    return;
  }

  await db.transaction(async (tx) => {
    // 3. Record the event first; the unique key makes duplicates a no-op
    const inserted = await tx.insert(webhookEvents)
      .values({ provider: "paystack", eventKey: `charge.success:${reference}`, payload: data })
      .onConflictDoNothing()
      .returning({ id: webhookEvents.id });
    if (inserted.length === 0) return; // already processed

    // 4. Whose money is it? Match the virtual account's customer, or checkout metadata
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
      return; // event stays recorded for investigation
    }

    // 5. Credit the wallet (double entry)
    const inflow = await getSystemAccount(tx, "paystack_inflow");
    const wallet = await getUserAccount(tx, userId, "wallet");
    await postLedgerTransaction(tx, {
      userId,
      kind: "payin",
      reference: `payin:${reference}`,
      description: "Salary received",
      entries: [
        { accountId: inflow.id, amount: -amount },
        { accountId: wallet.id, amount },
      ],
    });
    await tx.insert(auditLogs).values({ userId, action: "wallet.payin_received", metadata: { reference, amount } });
  });

  // The split engine will be triggered here in the next step.
}
