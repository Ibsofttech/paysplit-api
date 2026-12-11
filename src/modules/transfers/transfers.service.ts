import { and, eq, inArray } from "drizzle-orm";
import { db } from "../../db";
import { auditLogs, beneficiaries, splitRuns, transfers } from "../../db/schema";
import { AppError } from "../../lib/errors";
import { formatNaira } from "../../lib/money";
import { notify } from "../../lib/notify";
import { paystack } from "../../integrations/paystack";
import { getSystemAccount, getUserAccount, postLedgerTransaction } from "../ledger/ledger.service";

export async function initiateTransfer(transferId: string) {
  const transfer = await db.query.transfers.findFirst({ where: eq(transfers.id, transferId) });
  if (!transfer || transfer.status !== "pending") return;

  const beneficiary = await db.query.beneficiaries.findFirst({ where: eq(beneficiaries.id, transfer.beneficiaryId) });
  if (!beneficiary?.recipientCode) {
    await markTransferFailed(transfer.reference, "Beneficiary has no Paystack recipient");
    return;
  }

  try {
    const result = await paystack.initiateTransfer({
      amount: transfer.amount,
      recipient: beneficiary.recipientCode,
      reference: transfer.reference,
      reason: `PaySplit to ${beneficiary.name}`,
    });
    await db.update(transfers).set({ providerTransferCode: result.transfer_code, updatedAt: new Date() })
      .where(eq(transfers.id, transfer.id));

    if (result.status === "success") await markTransferSucceeded(transfer.reference);
    else if (result.status === "failed") await markTransferFailed(transfer.reference, "Rejected by provider");
    else if (result.status === "otp") console.warn("Paystack requires OTP for transfers: disable transfer OTP in Paystack settings");
    // "pending": the final result arrives by webhook
  } catch (err) {
    if (err instanceof AppError && err.code === "PROVIDER_REJECTED") {
      await markTransferFailed(transfer.reference, err.message);
    } else {
      // Outcome unknown (timeout/outage). Stay pending: a retry with the SAME reference can never pay twice.
      console.error("Transfer outcome unknown, left pending:", transfer.reference);
    }
  }
}

export async function markTransferSucceeded(reference: string) {
  // Atomic state change: only a pending transfer can become successful
  const [t] = await db.update(transfers).set({ status: "success", updatedAt: new Date() })
    .where(and(eq(transfers.reference, reference), eq(transfers.status, "pending")))
    .returning();
  if (!t) return;
  await db.insert(auditLogs).values({ userId: t.userId, action: "transfer.succeeded", metadata: { reference, amount: t.amount } });
  await notify(t.userId, "transfer.succeeded", `Transfer of ${formatNaira(t.amount)} completed`);
}

export async function markTransferFailed(reference: string, reason: string, status: "failed" | "reversed" = "failed") {
  const allowedFrom: Array<"pending" | "success"> = status === "reversed" ? ["pending", "success"] : ["pending"];

  const t = await db.transaction(async (tx) => {
    const [t] = await tx.update(transfers).set({ status, failureReason: reason, updatedAt: new Date() })
      .where(and(eq(transfers.reference, reference), inArray(transfers.status, allowedFrom)))
      .returning();
    if (!t) return null;

    // Refund the wallet. The unique reference means it can never be refunded twice.
    const wallet = await getUserAccount(tx, t.userId, "wallet");
    const payouts = await getSystemAccount(tx, "payouts");
    await postLedgerTransaction(tx, {
      userId: t.userId,
      kind: "reversal",
      reference: `reversal:${reference}`,
      description: `Refund: ${reason}`,
      entries: [
        { accountId: payouts.id, amount: -t.amount },
        { accountId: wallet.id, amount: t.amount },
      ],
    });
    if (t.splitRunId) await tx.update(splitRuns).set({ status: "partially_failed" }).where(eq(splitRuns.id, t.splitRunId));
    await tx.insert(auditLogs).values({ userId: t.userId, action: `transfer.${status}`, metadata: { reference, reason } });
    return t;
  });

  if (t) await notify(t.userId, "transfer.failed", `Transfer of ${formatNaira(t.amount)} failed and was returned to your wallet`);
}
