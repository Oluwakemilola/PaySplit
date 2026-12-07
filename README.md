# PaySplit Backend

PaySplit is an automated salary-splitting backend API built with Node.js (ES modules), Express 5, Mongoose, and MongoDB Atlas. Once a verified user's dedicated collection account receives a confirmed salary credit via Paystack webhook, PaySplit evaluates prioritized split rules and routes integer-kobo allocations across internal **Wallets** and external **Beneficiaries** backed by an immutable double-entry ledger.

## Core Design Highlights

- **Integer Kobo & `BigInt` Arithmetic:** Every monetary figure across models, pure split engine, double-entry ledger, and JSON responses uses integer kobo (`currency: "NGN"`), computed via [`utils/money.js`](utils/money.js) with deterministic floor rounding and exact conservation (`allocated + remainder === amount`).
- **Immutable Double-Entry Ledger:** [`services/ledger.js`](services/ledger.js) posts balanced journals (`DEBIT === CREDIT`) across `SYSTEM_PROVIDER_CLEARING`, `SYSTEM_PAYOUT_CLEARING`, `USER_COLLECTION`, `USER_WALLET`, and `USER_IN_FLIGHT` accounts. Balances are derived by aggregation, never stored as mutable floats/counters.
- **Two-Phase Split Execution & Crash Recovery:** [`services/execution.js`](services/execution.js) claims `SalaryPayment` atomically (`RECEIVED -> PROCESSING`), runs the pure [`services/splitEngine.js`](services/splitEngine.js), commits Transaction A (`SplitExecution`, `ExecutionItem`, wallet allocations, `PAYOUT_HOLD` journals, `Transfer(PENDING)`) before any external HTTP call, and dispatches transfers with deterministic `<executionItemId>-a<attempt>` references and verify-before-send safety.
- **Port & Adapter Isolation:** Paystack (`providers/payment/paystack.adapter.js`), Dojah (`providers/kyc/dojah.adapter.js` behind a country router), and Mailtrap SMTP (`providers/email/smtp.adapter.js`) sit behind clean ports (`providers/*`). Core services and the sweeper never import provider adapters directly.
- **Security & Observability:** Fail-fast Zod env config (`config/env.js`), Helmet, strict CORS allowlist, `req.rawBody` HMAC webhook verification, Pino redaction, AES-256-GCM BVN/NIN & account number encryption, rotating refresh tokens with reuse detection, append-only `AuditLog`, `Idempotency-Key` enforcement, and `POST /api/v1/internal/jobs/sweep` overlap locking + 4-part reconciliation.

---

## Architecture & Documentation Index

- **API Reference (OpenAPI 3.0.3):** [`docs/openapi.yaml`](docs/openapi.yaml) — served interactively at `GET /docs/`
- **Curl Examples:** [`docs/curl-examples.md`](docs/curl-examples.md)
- **System Architecture & Mermaid Diagrams:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Dependency & Tool Rationale:** [`docs/TOOL_CHOICES.md`](docs/TOOL_CHOICES.md)
- **Design Decisions Log:** [`docs/DECISIONS.md`](docs/DECISIONS.md)
- **Known Limitations & Cuts:** [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md)
- **Phase 0 Spike Findings:** [`docs/SPIKE_REPORT.md`](docs/SPIKE_REPORT.md)
- **Testing & Manual QA Guide:** [`docs/TESTING.md`](docs/TESTING.md)
- **Postman Collection & Environment:** [`docs/postman/paysplit.postman_collection.json`](docs/postman/paysplit.postman_collection.json), [`docs/postman/paysplit.postman_environment.json`](docs/postman/paysplit.postman_environment.json)
- **3–5 Minute Demo Walkthrough:** [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md)

---

## Prerequisites

- **Node.js** `>= 20` (tested on `v24.16.0`)
- **MongoDB Atlas** cluster (replica set required for multi-document ACID transactions; M0 free tier works)
- **Sandbox Accounts:** Paystack test mode (`sk_test_...`), Dojah (`DOJAH_APP_ID` + `DOJAH_SECRET_KEY`), Mailtrap Email Sandbox (`sandbox.smtp.mailtrap.io:2525`)

---

## Local Setup

1. Install pinned runtime dependencies (zero dev dependencies):

```bash
npm ci
```

2. Create your local development and test environment files from the example template (never commit `.env*.local`):

```bash
cp .env.development.example .env.development.local
cp .env.development.example .env.test.local
```

Populate `.env.development.local` with your development Atlas URI, 32+ character JWT secrets, a base64 32-byte `ENCRYPTION_KEY`, Paystack (`PAYSTACK_SECRET_KEY`), Dojah (`DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, `DOJAH_BASE_URL=https://sandbox.dojah.io`), Mailtrap sandbox credentials, `JOBS_SECRET`, and `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`.

If Paystack has not enabled Dedicated Virtual Account provisioning for your business, set `MOCK_PAYSTACK_DVA=true` for a demo. This simulates customer and salary-account provisioning only; the generated account is fictional and cannot receive bank transfers. Other payment operations still use the configured Paystack provider. The default is `false`.

Set `MONGODB_URI` in `.env.test.local` to a dedicated test database whose name **ends in `_test`** (for example `.../paysplit_test?...`). The test harness in [`tests/helpers/db.js`](tests/helpers/db.js) refuses to connect or wipe data unless the database name ends with `_test`.

Generate a valid 32-byte base64 `ENCRYPTION_KEY`:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

3. Seed the initial `ADMIN` account (admins cannot self-register):

```bash
npm run seed:admin
```

4. Start the API server:

```bash
# Development (watch mode)
npm run dev

# Production
npm start
```

Open Swagger UI at `http://localhost:4000/docs` or check `GET http://localhost:4000/health` and `GET http://localhost:4000/ready`.

---

## Running Tests

```bash
# Unit suite (no database or external keys required)
npm run test:unit

# Integration & concurrency suite (requires .env.test.local with Atlas *_test URI)
npm run test:integration

# All tests (unit + integration)
npm test

# Built-in Node test coverage report
npm run test:coverage

# Dependency security audit
npm audit
```

---

## Deployment on Render (`render.yaml`)

This repository includes a Render Blueprint in [`render.yaml`](render.yaml):

1. Push the repository to GitHub/GitLab and create a **Web Service** on Render pointing to [`render.yaml`](render.yaml) (`npm ci --omit=dev`, `npm start`, `healthCheckPath: /health`).
2. Set the `sync: false` secrets in the Render dashboard (`MONGODB_URI`, `CLIENT_URLS`, `ENCRYPTION_KEY`, `PAYSTACK_SECRET_KEY`, `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, `SMTP_USER`, `SMTP_PASS`, `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD`).
   - If Paystack DVA provisioning is unavailable, optionally set `MOCK_PAYSTACK_DVA=true` in the Render dashboard for demo account provisioning only. The account is fictional and cannot receive bank transfers; leave this unset for real Paystack DVA provisioning.
3. Run `npm run seed:admin` once from the Render Shell to seed the admin account.
4. Register provider webhooks against your live domain:
   - **Paystack Webhook URL:** `https://paysplit-7w9b.onrender.com/api/v1/webhooks/paystack`
5. Configure an external cron pinger (such as cron-job.org) every 5 minutes to call:
   - `POST https://paysplit-7w9b.onrender.com/api/v1/internal/jobs/sweep`
   - Header: `x-jobs-secret: <JOBS_SECRET from Render env>`

### Post-Deploy Live Smoke Test

Run the included live smoke check script against any running or deployed instance:

```bash
npm run smoke -- https://paysplit-7w9b.onrender.com
```

Optionally pass `JOBS_SECRET` and `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` in your environment to also verify authenticated sweep trigger execution and admin stats access.

---

## How to Trigger the Demo Flow

Follow [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) for the guided flow. The Postman collection is a semi-manual aid, not a fully unattended Collection Runner: paste the email OTP from Mailtrap, configure the admin credentials, and use a fresh signup email for each run.
1. Signup -> capture OTP in Mailtrap -> verify email -> complete `PATCH /api/v1/me` profile.
2. Submit Dojah sandbox KYC (`BVN: 22222222222` or NIN: `70123456789`, plus a base64 selfie) -> `APPROVED`.
3. Provision a salary account (`POST /api/v1/salary-account`); use the optional DVA mock above if Paystack has not enabled DVA provisioning.
4. Create internal Wallet(s), resolve & save Beneficiary, create & activate prioritized Split Rules.

Demo Video Link: https://drive.google.com/file/d/1ndz4BD3DhipqvE2AFhWV5Qm_yqPL5i6L/view?usp=sharing
5. Admin triggers `POST /api/v1/admin/payins` -> complete Paystack test checkout (`authorizationUrl`) -> Paystack delivers signed `charge.success` webhook -> split executes automatically -> inspect JSON receipt, CSV statement, dashboard, and `GET /api/v1/admin/reconciliation`.
