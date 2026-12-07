# PaySplit Testing Guide

## Test Database Safety Rule

All automated integration tests must connect to a MongoDB Atlas database whose name ends with `_test` (for example `paysplit_test`). The test bootstrap (`tests/helpers/db.js`) refuses to start against any other database name and clears collections between suites.

## Automated Tests

- Unit tests (no external DB or provider keys required): `npm run test:unit`
- Integration tests (requires `.env.test.local` with `MONGODB_URI` ending in `_test`): `npm run test:integration`
- Full suite: `npm test`
- Coverage: `npm run test:coverage`

### Local KYC approval aid

For local/Postman testing only, run `npm run dev:approve-kyc -- <email>` to mark a user's identity and liveness as verified and their KYC as `APPROVED`. It writes a `DEV_KYC_APPROVED` audit entry and warns that no provider checks were performed. This command refuses to run with `NODE_ENV=production`; use it only against a development or test database.

For the Postman collection, use its signup user `chidi@example.com` (Chidi Okafor), verify the email, and complete the NG profile. The Dojah sandbox BVN is `22222222222`; the NIN is `70123456789`. Use separate newly signed-up users to exercise each ID type.

### Development-only mock salary account

If Paystack has not enabled Dedicated NUBAN, set `MOCK_PAYSTACK_DVA=true` in the active `.env.development.local` for local testing, or in the Render service's Environment settings and redeploy. Keep Render's `NODE_ENV=production`; the explicit flag enables the mock there too. Provisioning returns a deterministic account labeled `MOCK`; it is fictional and cannot receive real bank transfers. This is for demos only, not live accounts. Other payment operations still use the configured provider. Remove the flag to restore Paystack DVA provisioning.

> **Why integration suites run serially (`--test-concurrency=1`):** Every integration test file connects to the same Atlas `_test` database from `.env.test.local` and calls `clearTestDatabase()` in `beforeEach` / `after` to start from a clean slate. Running test files concurrently causes suites to wipe each other's users, sessions, and ledgers mid-flight (producing spurious `401`s, missing records, and count mismatches). Therefore `test`, `test:integration`, and `test:coverage` in `package.json` pass `--test-concurrency=1`.

## Phase 0: Running Feasibility Spikes

1. Copy `.env.development.example` to `.env.development.local` and fill in your sandbox credentials.
2. Run each spike script individually (`01-mongo-transaction.js`, `02-paystack.js`, `02b-paystack-webhook-receiver.js`, `03-dojah.js`, `04-mailtrap.js`).
3. Record observed outputs in `docs/SPIKE_REPORT.md`.

## Phase 1: Manual Scenarios (Ops & Foundation)

1. `GET /health` -> `200 OK`, `X-Request-Id` header, `data.status === "ok"`.
2. `GET /ready` -> `200 OK`, `data.database === "connected"`.
3. `GET /docs/` -> `200 OK`, renders Swagger UI.
4. `GET /api/v1/unknown` -> `404 Not Found` (`ROUTE_NOT_FOUND`).
5. `GET /health` with `Origin: https://evil.example.com` -> `403 Forbidden` (`CORS_FORBIDDEN`).

## Phase 2: Manual Scenarios (Auth, Profile, Admin RBAC)

### 1. Signup & Welcome OTP
- **Request:** `POST /api/v1/auth/signup` with `{ firstName, lastName, email, password, confirmPassword }`.
- **Expected:** `201 Created`, `data.user.emailVerified === false`. Check Mailtrap inbox for 6-digit OTP; check `AuditLog` (`AUTH_SIGNUP`) and `Notification` (`WELCOME_VERIFY`).

### 2. Verify Email (Valid & Negative OTP)
- **Request:** `POST /api/v1/auth/verify-email` with `{ email, otp }`.
- **Expected:** `200 OK`, `data.user.emailVerified === true`.
- **Negative:** Submitting an invalid OTP 5 times triggers `429 OTP_ATTEMPTS_EXCEEDED` on the 6th try; expired OTP (>10 min) returns `400 INVALID_OTP`.

### 3. Login, Lockout & Generic 401
- **Request:** `POST /api/v1/auth/login` with `{ email, password }`.
- **Expected:** `200 OK`, returns `accessToken` + `refreshToken` and creates a `Session` + `SECURITY_ALERT` notification/email.
- **Negative:** Unknown email and wrong password both return `401 INVALID_CREDENTIALS`; 5 wrong attempts lock the account (`429 ACCOUNT_LOCKED`).

### 4. Refresh Rotation & Reuse Detection
- **Request:** `POST /api/v1/auth/refresh` with `{ refreshToken }`.
- **Expected:** `200 OK`, returns new pair. Reusing the old `refreshToken` returns `401 INVALID_REFRESH_TOKEN` and revokes the whole session family.

### 5. Profile Setup (`GET /me` & `PATCH /me`)
- **Preconditions:** Verified email (`emailVerified: true`).
- **Request:** `PATCH /api/v1/me` with `{ country: "NG", phone: "+2348012345678", employerName: "Talent Nation", monthlySalary: 60000000, expectedPayday: 25 }`.
- **Expected:** `200 OK`, `onboarding.profileCompleted === true`, `eligibility.nextStep === "COMPLETE_KYC"`, `nextExpectedPayday` formatted `YYYY-MM-DD`.
- **Negative:** Unverified user gets `403 EMAIL_NOT_VERIFIED`.

### 6. Admin Seed & Role Guard
- **Seed command:** `npm run seed:admin`
- **Negative:** Customer calling `GET /api/v1/admin/stats` receives `403 FORBIDDEN`. Seeded admin receives `200 OK`.

## Phase 3: Manual Scenarios (KYC & Dedicated Salary Account)

- **Dojah Sandbox Test Data:** BVN `22222222222` or NIN `70123456789`, using `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, and `DOJAH_BASE_URL=https://sandbox.dojah.io`. The Postman collection's sample user is Chidi Okafor (`chidi@example.com`); sign up and verify this user before KYC. Use a separate new user to test both ID types because each user has one KYC record.

### 1. Negative: Provision Salary Account Before KYC
- **Request:** `POST /api/v1/salary-account` as an email-verified user with `kycStatus !== APPROVED`.
- **Expected:** `403 Forbidden`, `error.code === "KYC_NOT_APPROVED"`.

### 2. Submit Identity (BVN or NIN)
- **Request:** `POST /api/v1/kyc/identity` with `{ "idType": "BVN", "idNumber": "22222222222" }` (or NIN `70123456789`).
- **Expected:** `200 OK`, BVN `data.idNumberMasked === "*******2222"`, `data.status === "IN_PROGRESS"`. Verify `KycRecord.idNumberEncrypted` is encrypted in MongoDB and raw ID is absent from logs and `AuditLog`. Provider 4xx/5xx responses return `502 KYC_PROVIDER_ERROR`; only an explicit selfie/liveness mismatch is a failed KYC result.

### 3. Submit Liveness Selfie
- **Request:** `POST /api/v1/kyc/liveness` with `{ "image": "data:image/jpeg;base64,..." }`.
- **Expected:** `200 OK`, `data.status === "APPROVED"` after both selfie match and liveness pass. Check Mailtrap for `KYC_RESULT` email and `GET /api/v1/me` for `eligibility.canTransact === true`.

### 4. Idempotent Collection Account Provisioning
- **Request:** `POST /api/v1/salary-account` twice consecutively.
- **Expected:** First returns `201 Created` (`accountNumber`, `bankName`, `accountName`); second returns `200 OK` with the exact same account details without calling Paystack a second time.

## Phase 4: Manual Scenarios (Wallets, Beneficiaries, Split Rules)

### 1. Create Wallet & Check Detail
- **Request:** `POST /api/v1/wallets` with `{ "name": "Rent", "category": "RENT", "targetAmount": 120000000 }`.
- **Expected:** `201 Created`, `availableBalance: 0`, `targetProgress.percentage: 0`, `linkedRule: null`.

### 2. List Banks, Resolve & Create Beneficiary
- **Requests:** `GET /api/v1/banks`, `POST /api/v1/beneficiaries/resolve`, `POST /api/v1/beneficiaries`.
- **Expected:** `accountNumberMasked` (`******4567`) returned; raw account number never returned in list or audit logs.

### 3. One Rule Per Destination (`409` Conflict)
- **Request:** Create two `POST /api/v1/split-rules` payloads targeting the same `destinationId`.
- **Expected:** First returns `201 Created` (`status: "DRAFT"`). Second returns `409 Conflict` with `error.code === "RULE_ALREADY_EXISTS"` and `error.details.existingRuleId`.

### 4. Rule Activation Validation & KYC Gate
- **Negative (unverified KYC):** `POST /api/v1/split-rules/:id/activate` -> `403 KYC_NOT_APPROVED`.
- **Negative (>100%):** Activate two percentage rules totaling `11000` bp -> `422 PERCENTAGE_LIMIT_EXCEEDED`.
- **Warning (exceeds `monthlySalary`):** Activate rules totaling above user's `monthlySalary` -> `200 OK` with non-blocking `warnings: [{ code: "EXCEEDS_DECLARED_SALARY", ... }]`.

### 5. Cross-User Isolation (`404`) & History-Preserving Delete
- **Negative:** User B requests `GET/PATCH/DELETE` on User A's wallet, beneficiary, or split rule -> `404` on every route.
- **Delete rule:** `DELETE /api/v1/split-rules/:id` sets `deletedAt` in MongoDB without removing historical rows and allows creating a new rule for that destination.

## Phase 5: Pure Split Engine & Double-Entry Ledger Checks

- **Engine unit suite (100% branch coverage):** `node --test --experimental-test-coverage "tests/unit/split-engine.test.js"`
- **Ledger unit suite (unbalanced rejection, replay idempotency, immutability, trial balance):** `node --test "tests/unit/ledger.test.js"`
- **Wallet ledger-derived balance integration:** `node --test "tests/integration/ledger.test.js"` (verifies `GET /api/v1/wallets/:id` derives `availableBalance`, `totalAllocated`, and `targetProgress` from `LedgerEntry` aggregations).

## Phase 6: Manual & Integration Scenarios (Pay-In, Execution, Transfers, Webhooks)

### 1. Invalid Webhook Signature (`401`)
- **Request:** `POST /api/v1/webhooks/paystack` with tampered `x-paystack-signature`.
- **Expected:** `401 INVALID_WEBHOOK_SIGNATURE`. No `WebhookEvent` or `SalaryPayment` created.

### 2. Pay-In Webhook -> Auto Split -> Payout Hold & Settle
- **Request:** Send signed Paystack `charge.success` webhook targeting user's collection `accountNumber`.
- **Expected:** `200 OK`; `SalaryPayment` (`PROCESSED`), `SplitExecution` (`1` per payment), `Journal(PAY_IN)`, `Journal(WALLET_ALLOCATION)`, and `Journal(PAYOUT_HOLD)` + `Transfer` (`<itemId>-a1`) created. Sending the exact same webhook again returns `200 { duplicate: true }` with zero extra journals.

### 3. Transfer Failed Reversal & Manual Retry (`a2`)
- **Flow:** Deliver signed `transfer.failed` webhook (confirmed via `verifyTransfer`).
- **Expected:** `PAYOUT_REVERSAL` journal restores `USER_COLLECTION` balance without modifying the original hold journal; `ExecutionItem` becomes `FAILED`. Calling `POST /api/v1/splits/items/:itemId/retry` with `Idempotency-Key` creates attempt `a2` (`<itemId>-a2`) and dispatches.

### 4. Run Now Idempotency & Concurrency
- **Negative:** `POST /api/v1/splits/run-now` without `Idempotency-Key` -> `400 IDEMPOTENCY_KEY_REQUIRED`. Reusing the same key with a different body -> `409 IDEMPOTENCY_KEY_REUSED`.
- **Automated concurrency suite (Atlas replica set):** `node --test "tests/integration/execution-webhooks.test.js"` verifies 5x concurrent webhooks, 2x simultaneous Run Now, timeout-then-verify, out-of-order transfer webhook non-regression, and reversal/retry.

## Phase 7: Manual Scenarios (Transactions, Receipts, Statements, Dashboard, Notifications, Export)

### 1. Transactions Filter & JSON Receipt
- **Requests:** `GET /api/v1/transactions?type=SALARY_RECEIVED&status=SUCCESS`, then `GET /api/v1/transactions/:id/receipt`.
- **Expected:** `200 OK`; receipt includes `receiptNumber`, `formattedAmount`, `source`, `destination`. Pending/failed transfers return `422 RECEIPT_NOT_AVAILABLE`. Cross-user access returns `404`.

### 2. CSV Statement Reconciliation
- **Request:** `GET /api/v1/statements?from=2026-01-01&to=2026-12-31&format=csv`.
- **Expected:** `200 OK` (`text/csv`); summary lines (`SALARY_RECEIVED`, `WALLET_ALLOCATIONS`, `BENEFICIARY_TRANSFERS_SETTLED`, `REVERSALS`, `NET_COLLECTION_CHANGE`) equal the exact sum of journals in MongoDB for that period.

### 3. Dashboard & Analytics
- **Requests:** `GET /api/v1/dashboard`, `GET /api/v1/analytics/cashflow`, `GET /api/v1/analytics/allocation`.
- **Expected:** `200 OK`; `periodSummary.salaryReceived` counts only `PAY_IN` journals (never internal allocations), `totalBeneficiaryTransferred` counts only settled payouts, and `expectedSchedule` is labelled `"Expected (not confirmed)"`.

### 4. Notifications & Data Export
- **Requests:** `GET /api/v1/notifications`, `PATCH /api/v1/notifications/:id/read`, `POST /api/v1/notifications/read-all`, `GET /api/v1/me/export`.
- **Expected:** `200 OK`; export omits password hashes, OTPs, and encrypted BVN/account blobs.

## Phase 8: Manual Scenarios (Admin & Test Pay-In)

### 1. Admin Stats & User Search
- **Requests:** `GET /api/v1/admin/stats`, `GET /api/v1/admin/users?q=ada&kycStatus=APPROVED`.
- **Expected:** `200 OK`; each user includes `payinEligibility: { eligible, reason }`.

### 2. Negative: Admin Pay-In to Ineligible User (`422`)
- **Request:** `POST /api/v1/admin/payins` targeting a user without approved KYC or active salary account.
- **Expected:** `422 TARGET_USER_INELIGIBLE` with `error.details.reason`.

### 3. Eligible Admin Pay-In -> Real Webhook -> `ADMIN_TEST` Split
- **Step 1:** `POST /api/v1/admin/payins` with `{ "userId": "<eligibleUserId>", "amount": 60000000 }`.
- **Expected:** `201 Created`, `data.status === "PENDING"`, `authorizationUrl` returned, `AuditLog` (`ADMIN_PAYIN_INITIATED`) recorded.
- **Step 2:** Complete the Paystack test checkout at `authorizationUrl` (fires signed `charge.success` webhook to `POST /api/v1/webhooks/paystack`).
- **Expected:** `GET /api/v1/admin/payins/:id` transitions from `PENDING` to `PROCESSED`, linked `SalaryPayment` has `source: "ADMIN_TEST"`, and split execution items match customer split logic.

## Phase 9: Sweeper, Reconciliation & Hardening

### 1. Security & Sweeper Unit Suite
- **Command:** `npm run test:unit` (includes `tests/unit/sweeper-security.test.js` covering distributed lock overlap, all reconciliation issue types, reminder/summary deduplication, Helmet/CORS/log-redaction headers, `x-jobs-secret` constant-time guard, and full private-route 401 matrix).

### 2. Crash Recovery & Reconciliation Integration Suite
- **Command:** `node --test "tests/integration/sweeper-security.test.js"` (requires `.env.test.local` with Atlas `_test` URI).
- **Verified scenarios:** Crash between Transaction A (`PENDING` transfer) and provider HTTP call -> `POST /api/v1/internal/jobs/sweep` recovers and settles exactly `1` payout; concurrent sweeper invocations run under `JobLock` without duplicate side effects; deliberate ledger imbalance surfaces via `GET /api/v1/admin/reconciliation`; `POST /api/v1/wallets/:id/move-to-salary` moves kobo back to `USER_COLLECTION` with idempotency.

### 3. Dependency Vulnerability Audit
- **Command:** `npm audit` -> 0 vulnerabilities.

## Phase 10: Final Documentation, Route Parity & Live Smoke Verification

### 1. OpenAPI Route Parity & Dependency Import Test
- **Suite:** [`tests/unit/openapi-parity.test.js`](../tests/unit/openapi-parity.test.js)
- **Verified checks:** Every mounted Express route method + path matches `docs/openapi.yaml` with zero undocumented or stale operations, and all 13 runtime packages in `package.json` (`0` `devDependencies`) are imported in application code.

### 2. Live Deployment Smoke Check
- **Command:** `npm run smoke -- https://paysplit-7w9b.onrender.com` (runs [`scripts/smokeTest.js`](../scripts/smokeTest.js))
- **Verified checks:** `GET /health` (`200`), `GET /ready` (`200`, `database === "connected"`), `GET /docs/` (`200` Swagger UI), unauthenticated `GET /api/v1/me` (`401`), invalid `x-paystack-signature` (`401 INVALID_WEBHOOK_SIGNATURE`), invalid `x-jobs-secret` (`401`), plus optional authenticated `POST /api/v1/internal/jobs/sweep` and admin login/stats/reconciliation checks when `JOBS_SECRET` / `ADMIN_SEED_*` are provided.
