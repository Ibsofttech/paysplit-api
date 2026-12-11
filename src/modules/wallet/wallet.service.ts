import { eq } from "drizzle-orm";
import { db } from "../../db";
import { users, virtualAccounts, auditLogs } from "../../db/schema";
import { AppError } from "../../lib/errors";
import { formatNaira } from "../../lib/money";
import { paystack } from "../../integrations/paystack";
import { getBalance, getUserAccount } from "../ledger/ledger.service";

const toMoney = (kobo: number) => ({ kobo, display: formatNaira(kobo) });

export async function getBalances(userId: string) {
  // One transaction = both balances read from the same consistent snapshot
  return db.transaction(async (tx) => {
    const wallet = await getUserAccount(tx, userId, "wallet");
    const savings = await getUserAccount(tx, userId, "savings");
    return {
      wallet: toMoney(await getBalance(tx, wallet.id)),
      savings: toMoney(await getBalance(tx, savings.id)),
    };
  });
}

function toVirtualAccountDto(va: typeof virtualAccounts.$inferSelect) {
  return { accountNumber: va.accountNumber, bankName: va.bankName, createdAt: va.createdAt.toISOString() };
}

export async function getVirtualAccount(userId: string) {
  const va = await db.query.virtualAccounts.findFirst({ where: eq(virtualAccounts.userId, userId) });
  if (!va) throw new AppError(404, "NOT_FOUND", "You don't have a collection account yet");
  return toVirtualAccountDto(va);
}

export async function createVirtualAccount(userId: string, phone: string) {
  const existing = await db.query.virtualAccounts.findFirst({ where: eq(virtualAccounts.userId, userId) });
  if (existing) throw new AppError(409, "ALREADY_EXISTS", "You already have a collection account");

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) throw new AppError(404, "NOT_FOUND", "User not found");

  const [firstName, ...rest] = user.fullName.trim().split(/\s+/);
  const customer = await paystack.createCustomer({
    email: user.email,
    firstName: firstName ?? user.fullName,
    lastName: rest.join(" ") || firstName || user.fullName,
    phone,
  });
  const dva = await paystack.createDedicatedAccount(customer.customer_code);

  const [va] = await db.insert(virtualAccounts).values({
    userId,
    accountNumber: dva.account_number,
    bankName: dva.bank.name,
    providerCustomerCode: customer.customer_code,
  }).returning();

  await db.insert(auditLogs).values({ userId, action: "wallet.virtual_account_created" });
  return toVirtualAccountDto(va!);
}
