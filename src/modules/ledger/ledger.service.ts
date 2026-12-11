import { and, eq, sql } from "drizzle-orm";
import { db } from "../../db";
import { accounts, ledgerEntries, ledgerTransactions } from "../../db/schema";

// The type of the "tx" object inside db.transaction(async (tx) => ...)
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type SystemAccountName = "paystack_inflow" | "payouts";

export async function getSystemAccount(tx: Tx, name: SystemAccountName) {
  const existing = await tx.query.accounts.findFirst({
    where: and(eq(accounts.type, "system"), eq(accounts.name, name)),
  });
  if (existing) return existing;
  const [created] = await tx.insert(accounts).values({ type: "system", name }).returning();
  return created!;
}

export async function getUserAccount(tx: Tx, userId: string, type: "wallet" | "savings") {
  const account = await tx.query.accounts.findFirst({
    where: and(eq(accounts.userId, userId), eq(accounts.type, type)),
  });
  if (!account) throw new Error(`User ${userId} has no ${type} account`);
  return account;
}

// The one place money moves. Entries must sum to zero: nothing created, nothing lost.
export async function postLedgerTransaction(tx: Tx, input: {
  userId: string | null;
  kind: string;
  reference: string;
  description?: string;
  entries: Array<{ accountId: string; amount: number }>;
}) {
  if (input.entries.length < 2) throw new Error("A ledger transaction needs at least two entries");
  if (input.entries.some((e) => !Number.isSafeInteger(e.amount) || e.amount === 0)) {
    throw new Error(`Invalid amount in ledger transaction ${input.reference}`);
  }
  const total = input.entries.reduce((sum, e) => sum + e.amount, 0);
  if (total !== 0) throw new Error(`Unbalanced ledger transaction ${input.reference}: off by ${total}`);

  const [txn] = await tx.insert(ledgerTransactions).values({
    userId: input.userId,
    kind: input.kind,
    reference: input.reference,
    description: input.description ?? null,
  }).returning();

  await tx.insert(ledgerEntries).values(
    input.entries.map((e) => ({ transactionId: txn!.id, accountId: e.accountId, amount: e.amount })),
  );
  return txn!;
}

// A balance is never stored: it is the sum of all entries for the account
export async function getBalance(tx: Tx, accountId: string): Promise<number> {
  const [row] = await tx
    .select({ balance: sql<string>`coalesce(sum(${ledgerEntries.amount}), 0)` })
    .from(ledgerEntries)
    .where(eq(ledgerEntries.accountId, accountId));
  return Number(row?.balance ?? 0);
}
