# PaySplit API

PaySplit automatically splits an incoming salary into savings and transfers to other people, based on rules the user defines. This repository is the backend: a documented REST API plus the split engine, ledger, KYC, email notifications, scheduling and payment integration behind it.

- **Live API:** https://paysplit-api-yxkb.onrender.com
- **Interactive docs (Swagger):** https://paysplit-api-yxkb.onrender.com/docs
- **OpenAPI spec:** https://paysplit-api-yxkb.onrender.com/openapi.json (copy in `docs/openapi.json`)
- **Tool choices:** `docs/TOOL_CHOICES.md`
- **Demo video:** _link coming soon_

> The free host sleeps after ~15 minutes idle. The first request can take up to a minute; open https://paysplit-api-yxkb.onrender.com/health first.

## How it works

1. A user signs up, verifies their identity (KYC), and gets a **dedicated virtual account** (Paystack) to receive salary.
2. Salary arrives → Paystack sends a signed `charge.success` **webhook** → the wallet is credited in the ledger.
3. The pay-in triggers the **split engine**: rules run in priority order, moving money to **savings** (internal) or to **beneficiaries** (Paystack transfers).
4. Paystack reports each transfer's outcome by webhook; failures are **refunded to the wallet**.
5. Splits also run on a **monthly pay cycle** (external cron) and on a **manual trigger**.
6. Key events (split completed, transfer succeeded or failed, KYC result) create a **notification** and send a **transactional email**.

## Design decisions

### Money
- All amounts are **integer kobo** (`bigint`); percentages are **basis points** (1000 = 10%). No floating point anywhere.
- Percentage allocations are **rounded down** to the kobo; leftover kobo stay in the wallet, so the engine never allocates more than it received.
- Rules run in priority order and each takes `min(wanted, remaining)`; active percentage rules can never total more than 100%.

### Double-entry ledger
- Every movement is a `ledger_transaction` with entries that **must sum to zero**, enforced in one function (`postLedgerTransaction`). Money cannot be created or lost.
- Balances are **computed** as the sum of entries, never stored. Entries are never edited or deleted; corrections are new reversal transactions.
- System accounts (`paystack_inflow`, `payouts`) are the other side of external money movements.

### Never twice
| Risk | Protection |
|---|---|
| Duplicate webhook delivery | `webhook_events` unique `(provider, event_key)`, inserted in the same DB transaction as the credit |
| Split runs twice for a cycle | `split_runs` unique `(user_id, run_key)`; run key is `cycle:YYYY-MM`, `payin:<ref>` or `manual:<Idempotency-Key>` |
| Concurrent splits for one user | `SELECT ... FOR UPDATE` lock on the user's wallet row |
| Beneficiary paid twice | Unique transfer `reference` sent to Paystack; an unknown outcome stays `pending` and is safe to retry with the same reference |
| Transfer status race (API vs webhook) | Conditional update `WHERE status = 'pending'`: only one transition wins |
| Refund applied twice | Unique ledger reference `reversal:<ref>` |

Money is **reserved** in the ledger (wallet → payouts) inside the DB transaction; the Paystack call happens **after commit**, so no DB transaction is held open during a network call.

### KYC and limits
- `POST /kyc/verify` with **NIN or BVN + selfie** → Dojah **liveness check** + **face match** against the ID photo. Both must pass.
- Personal data is minimised: only the last 4 digits of the ID and the check results are stored; the selfie is never stored.
- **Tier 0 (unverified):** splits to savings only, no payouts.
- **Tier 1 (verified):** payouts up to **₦5,000,000 per split run**.

### Notifications and email
- Every key event goes through one function (`src/lib/notify.ts`): it stores the notification (`GET /notifications`) and sends a transactional email via **Brevo**.
- Emails sent: password-reset code, split completed, transfer succeeded, transfer failed (money returned), KYC result.
- **Email is a side effect:** the sender never throws. A failed email is logged and can never block or undo a money movement.

### Security
- Passwords hashed with **scrypt** + per-user salt; constant-time comparison.
- **Opaque session tokens**: only a SHA-256 hash is stored; sessions are revocable (logout; password reset revokes all).
- Password-reset codes are emailed, expire after 30 minutes, work once, and are stored only as a hash.
- Every query is scoped to the authenticated user (prevents IDOR); other users' records return **404**, not 403.
- Webhooks verified with **HMAC-SHA512** over the raw body.
- Inputs validated with **Zod**; consistent error shape `{ error: { code, message } }`; 503 when the database is unreachable, 413 for oversized bodies.
- Rate limiting on auth and KYC routes; request body size limits.
- **Audit log** for sensitive actions (login, failed login, password reset, KYC result, beneficiary and rule changes, pay-ins, splits, transfers).
- Beneficiary bank details cannot be edited (only renamed): changing a payout destination requires delete + re-add, both audited.
- Account numbers are masked in responses. Secrets only in environment variables, validated at startup (fail fast).

## Endpoints (summary)

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/signup`, `/auth/login`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password`, `GET /auth/me` |
| KYC | `POST /kyc/verify`, `GET /kyc/status` |
| Wallet | `GET /wallet/balances`, `GET/POST /wallet/virtual-account` |
| Beneficiaries | `GET /banks`, `GET/POST /beneficiaries`, `GET/PATCH/DELETE /beneficiaries/{id}` |
| Split rules | `GET/POST /split-rules`, `GET/PATCH/DELETE /split-rules/{id}` |
| Splits | `POST /splits/run` (requires `Idempotency-Key` header), `GET /splits` |
| Transfers | `GET /transfers`, `GET /transfers/{id}/receipt` |
| History | `GET /history/transactions?from=&to=` (statement with period totals) |
| Notifications | `GET /notifications` |
| Webhooks | `POST /webhooks/paystack` (signature-verified) |
| Scheduler | `POST /internal/cron/run-splits` (`x-cron-secret` header) |

Full request/response details: https://paysplit-api-yxkb.onrender.com/docs

## Try it on the live API

1. Open https://paysplit-api-yxkb.onrender.com/docs.
2. **POST /auth/signup** with your email and an 8+ character password, then click **Authorize** and paste the returned `token`.
3. **POST /beneficiaries** with Paystack's test account: `{ "name": "Mum", "accountNumber": "1000000001", "bankCode": "057" }`.
4. **POST /split-rules**: `{ "type": "fixed", "value": 20000000, "destination": "savings" }` (₦200,000), then a 10% rule for Mum: `{ "type": "percentage", "value": 1000, "destination": "beneficiary", "beneficiaryId": "<Mum's id>" }`.
5. **POST /auth/forgot-password** with your email to receive a real reset-code email.

Salary pay-ins arrive as Paystack webhooks signed with the server's secret key, so they can't be sent from outside; the demo video shows one end to end, and the command below runs it locally with your own sandbox key.

## Run locally

Requirements: Node 20+, a PostgreSQL database (Neon free tier used), Paystack and Dojah sandbox accounts, and optionally a Brevo account for email.

```bash
git clone https://github.com/ibsofttech/paysplit-api.git
cd paysplit-api
npm install
cp .env.example .env      # fill in the values
npm run db:migrate
npm run dev               # http://localhost:3000/docs
```

| Script | Purpose |
|---|---|
| `npm run dev` | Run with auto-restart |
| `npm run typecheck` | Type-check without building |
| `npm run build` / `npm start` | Compile to `dist/` and run |
| `npm run db:generate` / `db:migrate` | Create / apply migrations |

Without `BREVO_API_KEY` and `EMAIL_FROM`, the app still runs; emails are logged instead of sent.

### Simulate a pay-in

```bash
export $(grep PAYSTACK_SECRET_KEY .env)
USER_ID=<your user id from GET /auth/me>
BODY='{"event":"charge.success","data":{"reference":"demo-001","amount":60000000,"currency":"NGN","metadata":{"userId":"'$USER_ID'"}}}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha512 -hmac "$PAYSTACK_SECRET_KEY" | awk '{print $NF}')
curl -X POST http://localhost:3000/webhooks/paystack -H "Content-Type: application/json" -H "x-paystack-signature: $SIG" -d "$BODY"
```

Use a new `reference` each time; repeating one is treated as a duplicate and ignored (that's the protection working).

### Sandbox test data
- Paystack transfer recipient: account `1000000001`, bank code `057` (Zenith)
- Dojah: NIN `70123456789`, BVN `22222222222`

## Known limitations (honest status)

- **KYC uses Dojah's sandbox**, which returns mock data; live mode only needs live keys and `DOJAH_BASE_URL=https://api.dojah.io`.
- **Email sender** is a verified personal address on Brevo's free tier (300 emails/day); production would use a company domain.
- **Statements** are JSON (entries + period totals), not PDF.
- **No automated test suite yet**; flows were tested manually via Swagger, curl, and signed webhook simulation.
- The percentage-budget check on rule creation is not locked against concurrent requests; the engine still caps allocations at the available amount.
- Free hosting sleeps when idle; Paystack retries webhooks, and the monthly cron catches any balance not split after a pay-in.
