import { and, desc, eq, isNull } from "drizzle-orm";
import { db } from "../../db";
import { beneficiaries, splitRules, auditLogs } from "../../db/schema";
import { AppError } from "../../lib/errors";
import { paystack } from "../../integrations/paystack";
import type { CreateBeneficiaryInput, UpdateBeneficiaryInput } from "./beneficiaries.schemas";

type Beneficiary = typeof beneficiaries.$inferSelect;

const mask = (accountNumber: string) => `******${accountNumber.slice(-4)}`;

export function toBeneficiaryDto(b: Beneficiary) {
  return {
    id: b.id,
    name: b.name,
    bankCode: b.bankCode,
    accountNumber: mask(b.accountNumber),
    createdAt: b.createdAt.toISOString(),
  };
}

// Ownership check: the record must belong to this user and not be deleted
export async function findOwnedBeneficiary(userId: string, id: string) {
  const b = await db.query.beneficiaries.findFirst({
    where: and(eq(beneficiaries.id, id), eq(beneficiaries.userId, userId), isNull(beneficiaries.deletedAt)),
  });
  if (!b) throw new AppError(404, "NOT_FOUND", "Beneficiary not found");
  return b;
}

export async function listBeneficiaries(userId: string) {
  const rows = await db.query.beneficiaries.findMany({
    where: and(eq(beneficiaries.userId, userId), isNull(beneficiaries.deletedAt)),
    orderBy: [desc(beneficiaries.createdAt)],
  });
  return rows.map(toBeneficiaryDto);
}

export async function createBeneficiary(userId: string, input: CreateBeneficiaryInput) {
  const duplicate = await db.query.beneficiaries.findFirst({
    where: and(
      eq(beneficiaries.userId, userId),
      eq(beneficiaries.accountNumber, input.accountNumber),
      eq(beneficiaries.bankCode, input.bankCode),
      isNull(beneficiaries.deletedAt),
    ),
  });
  if (duplicate) throw new AppError(409, "BENEFICIARY_EXISTS", "This account is already one of your beneficiaries");

  // Paystack verifies the account exists and returns a code used for transfers
  const recipient = await paystack.createTransferRecipient(input);

  const [created] = await db.insert(beneficiaries).values({
    userId,
    name: input.name,
    accountNumber: input.accountNumber,
    bankCode: input.bankCode,
    recipientCode: recipient.recipient_code,
  }).returning();
  if (!created) throw new Error("Beneficiary insert failed");

  await db.insert(auditLogs).values({ userId, action: "beneficiary.created", metadata: { beneficiaryId: created.id } });
  return { ...toBeneficiaryDto(created), verifiedAccountName: recipient.details.account_name };
}

export async function updateBeneficiary(userId: string, id: string, input: UpdateBeneficiaryInput) {
  await findOwnedBeneficiary(userId, id);
  const [updated] = await db.update(beneficiaries).set({ name: input.name }).where(eq(beneficiaries.id, id)).returning();
  await db.insert(auditLogs).values({ userId, action: "beneficiary.updated", metadata: { beneficiaryId: id } });
  return toBeneficiaryDto(updated!);
}

export async function deleteBeneficiary(userId: string, id: string) {
  await findOwnedBeneficiary(userId, id);
  await db.transaction(async (tx) => {
    await tx.update(beneficiaries).set({ deletedAt: new Date() }).where(eq(beneficiaries.id, id));
    await tx.update(splitRules).set({ active: false }).where(eq(splitRules.beneficiaryId, id));
    await tx.insert(auditLogs).values({ userId, action: "beneficiary.deleted", metadata: { beneficiaryId: id } });
  });
}
