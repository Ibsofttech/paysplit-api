# Tool choices

| Area | Choice | Why |
|---|---|---|
| Language | **TypeScript** (strict) | Catches mistakes before runtime, including on rare paths like refunds, which matters for money code. Strict mode forces handling of missing values. |
| Runtime | **Node.js 20+** | Built-in `fetch` and `crypto` (scrypt, HMAC) mean fewer dependencies. |
| Framework | **Express 5** | Small and well understood; v5 forwards async errors to one error handler. Chosen over NestJS to keep every part of the code understandable within a 3-day timebox. |
| Database | **PostgreSQL (Neon, free tier)** | Transactions, row locks (`FOR UPDATE`) and unique constraints are the core of the money guarantees. Neon is hosted, free, and the same DB is used locally and in production. |
| DB access | **Drizzle ORM + drizzle-kit** | Type-safe queries that stay close to SQL (transactions, `onConflictDoNothing`, `FOR UPDATE`); schema in TypeScript; versioned SQL migrations committed to the repo. |
| Validation | **Zod** | One schema per input does three jobs: validates requests, provides TypeScript types, and generates the API docs. Also validates environment variables at startup. |
| API docs | **@asteasolutions/zod-to-openapi + swagger-ui-express** | Docs are generated from the same schemas used for validation, so they can't drift from the code. Spec at `/openapi.json`, interactive UI at `/docs`. |
| Payments | **Paystack (test mode)** | Nigerian provider with dedicated virtual accounts (salary collection), transfer recipients and transfers, plus signed webhooks. |
| KYC | **Dojah (sandbox)** | Nigerian NIN/BVN lookup with selfie face match plus a liveness check, in a free sandbox with the same API shape as production. |
| Email | **Brevo (free tier)** | Transactional email API that allows a verified personal sender, so no company domain is needed. 300 emails/day free. Wrapped behind one `sendEmail` function, so switching providers touches one file. |
| Auth | **Opaque session tokens + scrypt** | Sessions in the DB can be revoked immediately (logout, password reset), unlike JWTs. Only token hashes are stored. |
| Rate limiting | **express-rate-limit** | Slows password guessing on auth routes and limits paid KYC calls. |
| Hosting | **Render (free web service)** | Long-running Node process (needed for webhooks), deploys from GitHub, health checks. Vercel was not used because its serverless model fits scheduled jobs and long-running processes less well. |
| Scheduling | **External cron → `POST /internal/cron/run-splits`** | Free-tier hosts sleep, so an in-process timer is unreliable. A secret-protected endpoint plus the `cycle:YYYY-MM` unique run key makes the monthly run safe to call any number of times. |
| Dev tooling | **tsx, tsc, Git with feature branches + PRs, conventional commits** | Fast dev reloads; type-checking before every commit; reviewable history. |
| API testing | **Swagger UI, Postman, curl + openssl** | Swagger and Postman for endpoints; curl with HMAC signing to simulate Paystack webhooks, including duplicates and failures. |
