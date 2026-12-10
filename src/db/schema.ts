import {
  pgTable, pgEnum, uuid, text, bigint, integer, boolean,
  timestamp, jsonb, uniqueIndex, index,
} from "drizzle-orm/pg-core";

// ---------- Enums: fixed lists of allowed values ----------
export const kycStatus = pgEnum("kyc_status", ["unverified", "pending", "verified", "failed"]);
export const accountType = pgEnum("account_type", ["wallet", "savings", "system"]);
export const ruleType = pgEnum("rule_type", ["percentage", "fixed"]);
export const destinationType = pgEnum("destination_type", ["beneficiary", "savings"]);
export const splitStatus = pgEnum("split_status", ["running", "completed", "partially_failed", "failed"]);
export const transferStatus = pgEnum("transfer_status", ["pending", "success", "failed", "reversed"]);

const createdAt = timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const money = (name: string) => bigint(name, { mode: "number" });

// ---------- Users ----------
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  kycStatus: kycStatus("kyc_status").notNull().default("unverified"),
  createdAt,
});

// ---------- Ledger ----------
export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id), // null = system account
  type: accountType("type").notNull(),
  name: text("name").notNull(),
  createdAt,
});

export const ledgerTransactions = pgTable("ledger_transactions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id),
  kind: text("kind").notNull(), // payin | split | transfer | reversal
  reference: text("reference").notNull().unique(),
  description: text("description"),
  createdAt,
});

export const ledgerEntries = pgTable("ledger_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  transactionId: uuid("transaction_id").notNull().references(() => ledgerTransactions.id),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  amount: money("amount").notNull(), // + credit, - debit
  createdAt,
}, (t) => [index("ledger_entries_account_idx").on(t.accountId)]);

// ---------- Payments ----------
export const virtualAccounts = pgTable("virtual_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().unique().references(() => users.id),
  accountNumber: text("account_number").notNull().unique(),
  bankName: text("bank_name").notNull(),
  providerCustomerCode: text("provider_customer_code").notNull(),
  createdAt,
});

export const beneficiaries = pgTable("beneficiaries", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  bankCode: text("bank_code").notNull(),
  accountNumber: text("account_number").notNull(),
  recipientCode: text("recipient_code"),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
  createdAt,
});

export const splitRules = pgTable("split_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  type: ruleType("type").notNull(),
  value: money("value").notNull(), // percentage: basis points (10% = 1000); fixed: kobo
  destination: destinationType("destination").notNull(),
  beneficiaryId: uuid("beneficiary_id").references(() => beneficiaries.id),
  priority: integer("priority").notNull().default(0),
  active: boolean("active").notNull().default(true),
  createdAt,
});

export const splitRuns = pgTable("split_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  runKey: text("run_key").notNull(), // e.g. "cycle:2026-12" or "payin:<ref>"
  trigger: text("trigger").notNull(), // auto | manual | payin
  grossAmount: money("gross_amount").notNull(),
  status: splitStatus("status").notNull().default("running"),
  createdAt,
}, (t) => [uniqueIndex("split_runs_user_run_key").on(t.userId, t.runKey)]);

export const transfers = pgTable("transfers", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  splitRunId: uuid("split_run_id").references(() => splitRuns.id),
  beneficiaryId: uuid("beneficiary_id").notNull().references(() => beneficiaries.id),
  amount: money("amount").notNull(),
  reference: text("reference").notNull().unique(),
  status: transferStatus("status").notNull().default("pending"),
  providerTransferCode: text("provider_transfer_code"),
  failureReason: text("failure_reason"),
  createdAt,
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

// ---------- Safety & audit ----------
export const webhookEvents = pgTable("webhook_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  eventKey: text("event_key").notNull(),
  payload: jsonb("payload").notNull(),
  createdAt,
}, (t) => [uniqueIndex("webhook_events_provider_key").on(t.provider, t.eventKey)]);

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").references(() => users.id),
  action: text("action").notNull(),
  metadata: jsonb("metadata"),
  ip: text("ip"),
  createdAt,
});
export const sessions = pgTable("sessions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
  createdAt,
});

export const passwordResets = pgTable("password_resets", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt,
});
