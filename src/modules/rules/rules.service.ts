import { and, asc, eq } from "drizzle-orm";
import { db } from "../../db";
import { splitRules, auditLogs } from "../../db/schema";
import { AppError } from "../../lib/errors";
import { formatNaira } from "../../lib/money";
import { findOwnedBeneficiary } from "../beneficiaries/beneficiaries.service";
import type { CreateRuleInput, UpdateRuleInput } from "./rules.schemas";

const FULL_PERCENT_BPS = 10_000; // 100%
type Rule = typeof splitRules.$inferSelect;

export function toRuleDto(r: Rule) {
  return {
    id: r.id,
    type: r.type,
    value: r.value,
    display: r.type === "percentage" ? `${r.value / 100}%` : formatNaira(r.value),
    destination: r.destination,
    beneficiaryId: r.beneficiaryId,
    priority: r.priority,
    active: r.active,
    createdAt: r.createdAt.toISOString(),
  };
}

// Active percentage rules may never add up to more than 100%
async function assertPercentageBudget(userId: string, addedBps: number, excludeRuleId?: string) {
  const active = await db.select({ id: splitRules.id, value: splitRules.value }).from(splitRules)
    .where(and(eq(splitRules.userId, userId), eq(splitRules.active, true), eq(splitRules.type, "percentage")));
  const used = active.filter((r) => r.id !== excludeRuleId).reduce((sum, r) => sum + r.value, 0);
  if (used + addedBps > FULL_PERCENT_BPS) {
    throw new AppError(422, "PERCENTAGE_LIMIT_EXCEEDED",
      `Active percentage rules would total ${(used + addedBps) / 100}%, which is more than 100%`);
  }
}

export async function findOwnedRule(userId: string, id: string) {
  const rule = await db.query.splitRules.findFirst({ where: and(eq(splitRules.id, id), eq(splitRules.userId, userId)) });
  if (!rule) throw new AppError(404, "NOT_FOUND", "Split rule not found");
  return rule;
}

export async function listRules(userId: string) {
  const rows = await db.query.splitRules.findMany({
    where: eq(splitRules.userId, userId),
    orderBy: [asc(splitRules.priority), asc(splitRules.createdAt)],
  });
  return rows.map(toRuleDto);
}

export async function createRule(userId: string, input: CreateRuleInput) {
  if (input.beneficiaryId) await findOwnedBeneficiary(userId, input.beneficiaryId);
  if (input.type === "percentage") await assertPercentageBudget(userId, input.value);

  const [rule] = await db.insert(splitRules).values({
    userId,
    type: input.type,
    value: input.value,
    destination: input.destination,
    beneficiaryId: input.beneficiaryId ?? null,
    priority: input.priority,
  }).returning();

  await db.insert(auditLogs).values({ userId, action: "split_rule.created", metadata: { ruleId: rule!.id } });
  return toRuleDto(rule!);
}

export async function updateRule(userId: string, id: string, input: UpdateRuleInput) {
  const rule = await findOwnedRule(userId, id);
  const value = input.value ?? rule.value;
  const active = input.active ?? rule.active;

  if (rule.type === "percentage" && value > FULL_PERCENT_BPS) {
    throw new AppError(400, "VALIDATION_ERROR", "Percentage cannot exceed 10000 basis points (100%)");
  }
  if (rule.type === "percentage" && active) await assertPercentageBudget(userId, value, rule.id);
  // A rule for a deleted beneficiary cannot be switched back on
  if (active && rule.beneficiaryId) await findOwnedBeneficiary(userId, rule.beneficiaryId);

  const [updated] = await db.update(splitRules)
    .set({ value, active, priority: input.priority ?? rule.priority })
    .where(eq(splitRules.id, rule.id))
    .returning();

  await db.insert(auditLogs).values({ userId, action: "split_rule.updated", metadata: { ruleId: id, changes: input } });
  return toRuleDto(updated!);
}

export async function deleteRule(userId: string, id: string) {
  await findOwnedRule(userId, id);
  await db.delete(splitRules).where(eq(splitRules.id, id));
  await db.insert(auditLogs).values({ userId, action: "split_rule.deleted", metadata: { ruleId: id } });
}
