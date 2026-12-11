import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db";
import { accounts, auditLogs, beneficiaries, splitRules, splitRuns, transfers, users } from "../../db/schema";
import { formatNaira } from "../../lib/money";
import { notify } from "../../lib/notify";
import { getBalance, getSystemAccount, getUserAccount, postLedgerTransaction } from "../ledger/ledger.service";
import { initiateTransfer } from "../transfers/transfers.service";

// Tier limits: unverified = savings only; verified = payouts up to ₦5,000,000 per split
export const VERIFIED_PAYOUT_LIMIT_PER_RUN = 500_000_000; // kobo

export type SplitTrigger = "payin" | "manual" | "auto";

export type Allocation = {
  ruleId: string;
  destination: "beneficiary" | "savings";
  amount: number;
  status: "allocated" | "skipped";
  reason: string | null;
  transferId: string | null;
};

export async function runSplit(userId: string, opts: { trigger: SplitTrigger; runKey: string; amount?: number }) {
  const result = await db.transaction(async (tx) => {
    const wallet = await getUserAccount(tx, userId, "wallet");

    // Lock this user's wallet: concurrent splits for the same user wait their turn
    await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, wallet.id)).for("update");

    const balance = await getBalance(tx, wallet.id);
    const gross = Math.max(0, Math.min(opts.amount ?? balance, balance));

    // Idempotency: unique (user_id, run_key) means a cycle can only ever run once
    const [run] = await tx.insert(splitRuns)
      .values({ userId, runKey: opts.runKey, trigger: opts.trigger, grossAmount: gross })
      .onConflictDoNothing()
      .returning();
    if (!run) {
      const existing = await tx.query.splitRuns.findFirst({
        where: and(eq(splitRuns.userId, userId), eq(splitRuns.runKey, opts.runKey)),
      });
      return { run: existing!, allocations: [] as Allocation[], remaining: 0, duplicate: true, transferIds: [] as string[] };
    }

    const user = await tx.query.users.findFirst({ where: eq(users.id, userId) });
    const canDisburse = user?.kycStatus === "verified";
    const rules = await tx.query.splitRules.findMany({
      where: and(eq(splitRules.userId, userId), eq(splitRules.active, true)),
      orderBy: [asc(splitRules.priority), asc(splitRules.createdAt)],
    });
    const savings = await getUserAccount(tx, userId, "savings");
    const payouts = await getSystemAccount(tx, "payouts");

    let remaining = gross;
    let paidOut = 0;
    const allocations: Allocation[] = [];
    const transferIds: string[] = [];
    const skip = (ruleId: string, destination: Allocation["destination"], reason: string) =>
      allocations.push({ ruleId, destination, amount: 0, status: "skipped", reason, transferId: null });

    for (const rule of rules) {
      // Round DOWN to the kobo: we can never allocate more than arrived
      const wanted = rule.type === "percentage" ? Math.floor((gross * rule.value) / 10_000) : rule.value;
      const amount = Math.min(wanted, remaining);
      if (amount <= 0) { skip(rule.id, rule.destination, "insufficient_funds"); continue; }

      if (rule.destination === "savings") {
        await postLedgerTransaction(tx, {
          userId, kind: "savings", reference: `split:${run.id}:${rule.id}`, description: "Split to savings",
          entries: [{ accountId: wallet.id, amount: -amount }, { accountId: savings.id, amount }],
        });
        remaining -= amount;
        allocations.push({ ruleId: rule.id, destination: "savings", amount, status: "allocated", reason: null, transferId: null });
        continue;
      }

      if (!canDisburse) { skip(rule.id, "beneficiary", "kyc_required"); continue; }
      if (paidOut + amount > VERIFIED_PAYOUT_LIMIT_PER_RUN) { skip(rule.id, "beneficiary", "tier_limit_exceeded"); continue; }

      const beneficiary = rule.beneficiaryId
        ? await tx.query.beneficiaries.findFirst({ where: eq(beneficiaries.id, rule.beneficiaryId) })
        : undefined;
      if (!beneficiary || beneficiary.deletedAt || !beneficiary.recipientCode) {
        skip(rule.id, "beneficiary", "beneficiary_unavailable");
        continue;
      }

      // Reserve the money now (wallet -> payouts); Paystack is called after commit
      const reference = `tr_${randomUUID().replace(/-/g, "")}`;
      const [transfer] = await tx.insert(transfers)
        .values({ userId, splitRunId: run.id, beneficiaryId: beneficiary.id, amount, reference })
        .returning();
      await postLedgerTransaction(tx, {
        userId, kind: "transfer", reference: `transfer:${reference}`, description: `Transfer to ${beneficiary.name}`,
        entries: [{ accountId: wallet.id, amount: -amount }, { accountId: payouts.id, amount }],
      });
      remaining -= amount;
      paidOut += amount;
      transferIds.push(transfer!.id);
      allocations.push({ ruleId: rule.id, destination: "beneficiary", amount, status: "allocated", reason: null, transferId: transfer!.id });
    }

    const status = allocations.some((a) => a.status === "skipped") ? "partially_failed" : "completed";
    const [updated] = await tx.update(splitRuns).set({ status }).where(eq(splitRuns.id, run.id)).returning();
    await tx.insert(auditLogs).values({
      userId, action: "split.run", metadata: { runId: run.id, trigger: opts.trigger, gross, remaining },
    });
    return { run: updated!, allocations, remaining, duplicate: false, transferIds };
  });

  // Network calls only after the transaction has committed
  for (const id of result.transferIds) await initiateTransfer(id);
  if (!result.duplicate) {
    await notify(userId, "split.completed", `Split of ${formatNaira(result.run.grossAmount)} processed`);
  }
  return result;
}
