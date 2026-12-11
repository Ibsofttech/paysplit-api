import { Router } from "express";
import { z } from "zod";
import { and, desc, eq, gte, inArray, like, lte } from "drizzle-orm";
import { db } from "../../db";
import { accounts, auditLogs, beneficiaries, ledgerEntries, ledgerTransactions, splitRules, splitRuns, transfers } from "../../db/schema";
import { registry } from "../../docs/openapi";
import { env } from "../../config/env";
import { AppError } from "../../lib/errors";
import { formatNaira } from "../../lib/money";
import { parseId } from "../../lib/params";
import { runSplit } from "./splits.engine";

export const splitsRouter = Router();
export const transfersRouter = Router();
export const historyRouter = Router();
export const notificationsRouter = Router();
export const cronRouter = Router();

const secured = [{ bearerAuth: [] }];
const json = (schema: z.ZodType) => ({ content: { "application/json": { schema } } });
const unauth = { 401: { description: "Not authenticated" } };

// ---------- Splits ----------
registry.registerPath({
  method: "post", path: "/splits/run", tags: ["Splits"],
  summary: "Run a split now. Send a unique Idempotency-Key header: repeating it returns the original result instead of splitting again.",
  security: secured,
  request: { headers: z.object({ "Idempotency-Key": z.string().min(8).max(100) }) },
  responses: { 201: { description: "Split executed" }, 200: { description: "Already executed for this key" }, 400: { description: "Missing Idempotency-Key" }, ...unauth },
});
splitsRouter.post("/run", async (req, res) => {
  const key = req.header("Idempotency-Key");
  if (!key || key.length < 8 || key.length > 100) {
    throw new AppError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send a unique Idempotency-Key header (8-100 characters)");
  }
  const result = await runSplit(req.user!.id, { trigger: "manual", runKey: `manual:${key}` });
  res.status(result.duplicate ? 200 : 201).json({
    duplicate: result.duplicate,
    run: { ...result.run, grossDisplay: formatNaira(result.run.grossAmount) },
    allocations: result.allocations.map((a) => ({ ...a, display: formatNaira(a.amount) })),
    leftInWallet: formatNaira(result.remaining),
  });
});

registry.registerPath({
  method: "get", path: "/splits", tags: ["Splits"], summary: "Your split history", security: secured,
  responses: { 200: { description: "Split runs, newest first" }, ...unauth },
});
splitsRouter.get("/", async (req, res) => {
  const runs = await db.query.splitRuns.findMany({
    where: eq(splitRuns.userId, req.user!.id), orderBy: [desc(splitRuns.createdAt)], limit: 50,
  });
  res.json(runs.map((r) => ({ ...r, grossDisplay: formatNaira(r.grossAmount) })));
});

// ---------- Transfers & receipts ----------
const transferSelect = {
  id: transfers.id, amount: transfers.amount, status: transfers.status, reference: transfers.reference,
  failureReason: transfers.failureReason, splitRunId: transfers.splitRunId,
  beneficiaryName: beneficiaries.name, bankCode: beneficiaries.bankCode,
  createdAt: transfers.createdAt, updatedAt: transfers.updatedAt,
};

registry.registerPath({
  method: "get", path: "/transfers", tags: ["Transfers"], summary: "Your transfers", security: secured,
  responses: { 200: { description: "Transfers, newest first" }, ...unauth },
});
transfersRouter.get("/", async (req, res) => {
  const rows = await db.select(transferSelect).from(transfers)
    .innerJoin(beneficiaries, eq(transfers.beneficiaryId, beneficiaries.id))
    .where(eq(transfers.userId, req.user!.id)).orderBy(desc(transfers.createdAt)).limit(100);
  res.json(rows.map((t) => ({ ...t, display: formatNaira(t.amount) })));
});

registry.registerPath({
  method: "get", path: "/transfers/{id}/receipt", tags: ["Transfers"], summary: "Receipt for one transfer", security: secured,
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: { 200: { description: "Receipt" }, 404: { description: "Not found" }, ...unauth },
});
transfersRouter.get("/:id/receipt", async (req, res) => {
  const [t] = await db.select(transferSelect).from(transfers)
    .innerJoin(beneficiaries, eq(transfers.beneficiaryId, beneficiaries.id))
    .where(and(eq(transfers.id, parseId(req.params.id)), eq(transfers.userId, req.user!.id)));
  if (!t) throw new AppError(404, "NOT_FOUND", "Transfer not found");
  res.json({ receiptFor: "PaySplit transfer", ...t, display: formatNaira(t.amount) });
});

// ---------- Transaction history & statement ----------
const statementQuery = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

registry.registerPath({
  method: "get", path: "/history/transactions", tags: ["History"],
  summary: "Ledger history for your wallet and savings. Add ?from=2026-12-01&to=2026-12-31 for a statement.",
  security: secured,
  request: { query: statementQuery },
  responses: { 200: { description: "Entries and period totals" }, ...unauth },
});
historyRouter.get("/transactions", async (req, res) => {
  const parsed = statementQuery.safeParse(req.query);
  if (!parsed.success) throw new AppError(400, "VALIDATION_ERROR", "from/to must be valid dates");
  const { from, to } = parsed.data;

  const userAccounts = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.userId, req.user!.id));
  const accountIds = userAccounts.map((a) => a.id);
  if (accountIds.length === 0) { res.json({ entries: [], totals: {} }); return; }

  const rows = await db.select({
    amount: ledgerEntries.amount, account: accounts.type, kind: ledgerTransactions.kind,
    reference: ledgerTransactions.reference, description: ledgerTransactions.description, createdAt: ledgerEntries.createdAt,
  }).from(ledgerEntries)
    .innerJoin(ledgerTransactions, eq(ledgerEntries.transactionId, ledgerTransactions.id))
    .innerJoin(accounts, eq(ledgerEntries.accountId, accounts.id))
    .where(and(
      inArray(ledgerEntries.accountId, accountIds),
      from ? gte(ledgerEntries.createdAt, from) : undefined,
      to ? lte(ledgerEntries.createdAt, to) : undefined,
    ))
    .orderBy(desc(ledgerEntries.createdAt)).limit(500);

  const moneyIn = rows.filter((r) => r.amount > 0).reduce((s, r) => s + r.amount, 0);
  const moneyOut = rows.filter((r) => r.amount < 0).reduce((s, r) => s - r.amount, 0);
  res.json({
    period: { from: from ?? null, to: to ?? null },
    totals: { in: formatNaira(moneyIn), out: formatNaira(moneyOut) },
    entries: rows.map((r) => ({ ...r, display: formatNaira(r.amount) })),
  });
});

// ---------- Notifications ----------
registry.registerPath({
  method: "get", path: "/notifications", tags: ["Notifications"], summary: "Your notifications", security: secured,
  responses: { 200: { description: "Notifications, newest first" }, ...unauth },
});
notificationsRouter.get("/", async (req, res) => {
  const rows = await db.select({ type: auditLogs.action, metadata: auditLogs.metadata, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, req.user!.id), like(auditLogs.action, "notification.%")))
    .orderBy(desc(auditLogs.createdAt)).limit(50);
  res.json(rows.map((n) => ({ type: n.type.replace("notification.", ""), ...(n.metadata as object), createdAt: n.createdAt })));
});

// ---------- Scheduled pay-cycle run (called by an external cron) ----------
cronRouter.post("/run-splits", async (req, res) => {
  if (!env.CRON_SECRET || req.header("x-cron-secret") !== env.CRON_SECRET) {
    throw new AppError(401, "UNAUTHENTICATED", "Invalid cron secret");
  }
  const cycle = new Date().toISOString().slice(0, 7); // monthly pay cycle, e.g. "2026-12"
  const owners = await db.selectDistinct({ userId: splitRules.userId }).from(splitRules).where(eq(splitRules.active, true));

  let ran = 0;
  for (const { userId } of owners) {
    try {
      const r = await runSplit(userId, { trigger: "auto", runKey: `cycle:${cycle}` });
      if (!r.duplicate) ran++;
    } catch (err) {
      console.error("Scheduled split failed for user", userId, err);
    }
  }
  res.json({ cycle, users: owners.length, ran });
});
