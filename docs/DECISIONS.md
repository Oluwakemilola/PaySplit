# Design Decisions Log

## Phase 0 (Pre-Execution & Doc Spikes)

1. **Follow `AGENTS.md` & PRD v1.2 on split triggers:** Confirmed pay-in webhooks trigger automatic splits; `expectedPayday` is display-only and never triggers money movement.
2. **Follow `AGENTS.md` §18 cut list for PDF / International KYC / Push-SMS / Sentry:** JSON receipts and CSV statements are implemented; PDF generation, international KYC adapters, push/SMS, MFA, and Sentry are out of scope unless time permits, keeping the port/router abstractions intact.
3. **Admin authentication endpoints:** Admins use the shared `/api/v1/auth/*` endpoints (login, refresh, logout, forgot-password, reset-password, change-password) while `GET/PATCH /api/v1/admin/*` routes enforce `role === 'ADMIN'`.
4. **Paystack transfer reference format:** Paystack requires `16-50` characters matching `[a-z0-9_-]`. `<executionItemId>-a<attempt>` (27+ lowercase hex + `-a1`) satisfies this constraint.
5. **KYC provider confirmed as Dojah:** Configured `.env.development.example` with `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, `DOJAH_BASE_URL=https://sandbox.dojah.io`, and created `spikes/03-dojah.js` using Dojah's documented sandbox credentials/endpoints.

## Phase 1 (Foundation)

6. **`config/env.js` explicit `loadEnv()` / `validateEnv()` separation:** `index.js` calls `loadEnv()` at boot and fails fast on missing or invalid variables. `createApp({ env })` accepts injected config so unit tests can exercise HTTP routes and middleware without requiring live Atlas/provider secrets, while production startup still enforces strict boot validation.
7. **Express 5 read-only `req.query` handling in `middlewares/validate.js`:** Express 5 exposes `req.query` as a getter-only property; `validate` stores parsed `params`, `query`, and `body` on `req.validated` and updates `req.body` only.
8. **CSP relaxation scoped strictly to `/docs`:** Global `helmet()` keeps strict Content-Security-Policy on all API routes while `/docs` relaxes CSP so Swagger UI assets render cleanly in browsers.
9. **Raw body capture for webhooks:** `express.json({ verify })` captures raw bytes into `req.rawBody` from Phase 1 onward so Paystack (`HMAC-SHA512`) and Dojah (`HMAC-SHA256`) signature checks never rely on re-serialized JSON.

## Phase 2 (Auth, Users, Audit, Notifications)

10. **Session-backed JWT access verification:** `authenticate` verifies both the JWT signature (`JWT_ACCESS_SECRET`) and that the backing `Session` (`sid`) has `revokedAt === null`. This guarantees `logout`, `reset-password`, `change-password`, and refresh reuse detection immediately invalidate active access tokens.
11. **Refresh token rotation with family revocation:** Every refresh atomically revokes the used `Session` and creates a successor in the same `familyId`. Presenting an already-revoked refresh token revokes the entire session family.
12. **Passwords are never trimmed:** `validators/auth.js` and `services/auth.js` avoid `.trim()` on password inputs so spaces remain part of the credential as required by `AGENTS.md` §11.
13. **Notification deduplication at DB level:** `Notification` enforces a unique compound index on `(userId, event, refId)`. Replays return `{ deduplicated: true }` without sending duplicate emails.

## Phase 3 (KYC, Eligibility, Collection Account)

14. **Dojah liveness via REST `POST /api/v1/ml/liveness`:** Both BVN and NIN users submit a base64 selfie through `POST /api/v1/kyc/liveness`; the provider adapter requires its documented selfie-match and liveness checks to pass synchronously.
15. **JSON body limit increased to `2mb`:** Base64 selfie images on `POST /api/v1/kyc/liveness` exceed `100kb`; raised `LIMITS.BODY_LIMIT` to `'2mb'` while enforcing `2_000_000` char max in `validators/kyc.js`.
16. **Defense-in-depth KYC checks:** `requireKycApproved` guards restricted routes and `services/salaryAccount.js` re-checks `user.kycStatus === 'APPROVED'` inside the service layer.
17. **Paystack test-mode DVA bank slug:** When `PAYSTACK_SECRET_KEY` starts with `sk_test_`, `paystack.adapter.js` defaults `preferred_bank` to `'test-bank'`, otherwise `'titan-paystack'`.

## Phase 4 (Wallets, Beneficiaries, Split Rules)

18. **Lazy transfer recipient creation (`AGENTS.md` §16.5):** `Beneficiary` validates account ownership via `resolveAccount` at creation/update and encrypts the account number with AES-256-GCM; Paystack recipient creation is deferred until first payout, and editing bank details clears `providerRecipientCode`.
19. **Soft-delete cascade from destination to linked rule:** Deleting an empty Wallet or Beneficiary with no pending activity soft-deletes (`deletedAt`) the destination and any linked non-deleted `SplitRule` so orphaned active rules never execute while execution history remains intact.
20. **Cross-user access returns `404`:** All Wallet, Beneficiary, and SplitRule queries scope by `{ _id, userId, deletedAt: null }`, returning `404` rather than `403` to prevent ID enumeration.

## Phase 5 (Double-Entry Ledger & Pure Split Engine)

21. **Model-level immutability guards on `Journal` and `LedgerEntry`:** Mongoose pre-hooks reject `updateOne`, `updateMany`, `findOneAndUpdate`, `replaceOne`, `deleteOne`, `deleteMany`, and `findOneAndDelete` so ledger history is strictly append-only; corrections must be new reversing journals.
22. **Deterministic journal references for idempotent replays:** Every journal uses a deterministic unique `reference` (`payin:<id>`, `alloc:<itemId>`, `hold:<itemId>`, `settle:<transferId>`, `reverse:<transferId>`). Calling `postJournal` again with an existing reference returns `{ journal, replayed: true }` as a no-op.
23. **Tier caps apply to external Beneficiary disbursements:** Verified tier `perTransferKobo` and rolling-24h `dailyKobo` caps constrain external payouts (`BENEFICIARY`), while `UNVERIFIED` tier (`0` caps) blocks all disbursements. Internal savings `WALLET` allocations are unaffected for verified users.

## Phase 6 (Pay-In, Execution, Transfers, Webhooks)

24. **Strict two-phase commit boundary (Transaction A vs provider HTTP):** `SplitExecution`, `ExecutionItem`s, `WALLET_ALLOCATION` journals, `PAYOUT_HOLD` journals, and `Transfer(PENDING)` records commit atomically in Transaction A before any external Paystack HTTP request is sent, preventing long-held Mongo locks and enabling crash recovery.
25. **Immediate duplicate webhook short-circuit:** `WebhookEvent` enforces unique `(provider, eventId)`. Duplicate key `11000` returns `200 { acknowledged: true, duplicate: true }` immediately rather than racing into `SalaryPayment` creation; interrupted `RECEIVED`/`FAILED` events are recovered by the Phase 9 sweeper.
26. **Verify-before-send & non-regressing terminal transfer states:** `dispatchTransfer` always calls `verifyTransfer(reference)` before `initiateTransfer`, and `handleTransferWebhook` verifies with Paystack and refuses transitions out of terminal `SUCCESS`, `FAILED`, or `REVERSED`.

## Phase 7 (Read APIs, Receipts, Statements, Dashboard)

27. **Transaction projection excludes internal `PAYOUT_SETTLE` duplicates:** `GET /transactions` projects `PAYOUT_HOLD` journals with live status derived from the linked `Transfer` (`PENDING | SUCCESS | FAILED | REVERSED | UNCERTAIN`), while `PAYOUT_REVERSAL` appears as a distinct `REVERSAL` row so failed payouts show both the failed transfer and the restored credit.
28. **CSV formula neutralization:** `escapeCsvCell` prefixes leading `=`, `+`, `-`, or `@` characters with a single quote before RFC-4180 quoting to prevent spreadsheet formula injection in exported statements.

## Phase 8 (Admin Operations & Test Pay-Ins)

29. **Webhook-driven `POST /admin/payins` via Paystack `POST /transaction/initialize`:** Because Paystack provides no public REST API to credit a DVA directly, `POST /admin/payins` creates a `PENDING` `AdminPayinRun` and initializes a Paystack test transaction with `metadata: { source: "ADMIN_TEST", adminPayinRunId, salaryAccountId, userId, adminId }`. Completing the Paystack test checkout (or Demo Bank simulator) fires the real signed `charge.success` webhook into `POST /webhooks/paystack`, creating a `SalaryPayment` marked `ADMIN_TEST` and updating the run to `PROCESSED`.
30. **Admin stats isolate live vs. test salary totals:** `GET /admin/stats` separates `totalConfirmedSalaryKobo` (`PROVIDER`) from `adminTestSalaryKobo` (`ADMIN_TEST`) so test runs never inflate live customer volume metrics.

## Phase 9 (Sweeper, Reconciliation & Hardening)

31. **Expiring `JobLock` + HTTP-triggered sweeper (`POST /internal/jobs/sweep`):** Rather than running an in-process timer inside the Express web dyno (which duplicates across horizontally scaled instances or sleeps on Render free tier), `jobs/sweeper.js` acquires an atomic expiring lock in `JobLock` and exposes `POST /api/v1/internal/jobs/sweep` guarded by constant-time `x-jobs-secret` validation (`JOBS_SECRET`).
32. **Sweeper preserves port/adapter isolation and non-negative settlement invariant:** `createSweeperJob` receives `paymentProvider` through constructor injection and never imports Paystack directly. It recovers stuck `WebhookEvent` rows, incomplete `SalaryPayment` rows, and stale `PENDING`/`PROCESSING`/`UNCERTAIN` transfers by verifying with the provider before dispatching or finalizing, while `runReconciliation` verifies global double-entry trial balance (`DEBIT === CREDIT`), zero negative user balances, settled payout journal integrity, provider transfer alignment, and `SalaryPayment` vs `SplitExecution` totals, recording anomalies in `ReconciliationIssue`.
33. **Wallet-to-salary internal reversal via balanced ledger transfer:** `POST /wallets/:id/move-to-salary` requires approved KYC and `Idempotency-Key`, checks the derived wallet balance via an atomic debit/credit boundary (`postWalletToSalary`), and returns funds from `WALLET` back to `USER_COLLECTION` without altering historical allocation records.

## Phase 10 (Documentation, Route Parity & Deployment Readiness)

34. **Automated Express-to-OpenAPI route parity check:** [`tests/unit/openapi-parity.test.js`](../tests/unit/openapi-parity.test.js) parses `docs/openapi.yaml` and verifies every route defined under `routes/` is documented (with zero stale spec entries) and every runtime package in `package.json` is imported.
35. **Standalone live smoke runner (`scripts/smokeTest.js`):** Added `npm run smoke -- <baseUrl>` using built-in `fetch` and `node:assert/strict` (zero extra dependencies) so any Render or staging deploy can verify `/health`, `/ready`, `/docs/`, auth guards, webhook signature rejection, jobs secret protection, and optional admin/sweeper endpoints in one command.

## Historical KYC Provider Switch: Dojah -> QoreID (Superseded)

36. **QoreID-only with no Dojah fallback (`providers/kyc/qoreid.adapter.js`):** Replaced `providers/kyc/dojah.adapter.js` and all `DOJAH_*` env/config keys with `createQoreidAdapter` (`QOREID_CLIENT_ID`, `QOREID_SECRET`, `QOREID_BASE_URL=https://api.qoreid.com`). Rather than commenting out Dojah (forbidden by `AGENTS.md` §0.2) or adding an automatic Dojah fallback, `dojah.adapter.js` was removed cleanly because: (a) PaySplit's `VerificationProvider` port (`providers/kyc/index.js`) keeps swapping back cheap and git commit history (`53e1b10`) preserves the full Dojah adapter; (b) multi-vendor fallback across two KYC steps risks inconsistent `idNumber` biometric matching and audit fragmentation; and (c) eliminating unused `DOJAH_*` config avoids unnecessary secret management.
37. **QoreID OAuth token caching, face-verification binding, and webhook signing (`x-verifyme-signature`):** `createQoreidAdapter` exchanges `POST /token` (`{ clientId, secret }`) for cached Bearer tokens, maps BVN/NIN verification via `POST /v1/ng/identities/bvn-basic/{idNumber}` and `POST /v1/ng/identities/nin/{idNumber}`, and binds `POST /api/v1/kyc/liveness` to `POST /v1/ng/identities/face-verification/bvn` or `/nin` using the decrypted `idNumber` + `photoBase64`. Per official QoreID/VerifyMe docs, no separate `QOREID_WEBHOOK_SECRET` exists: webhooks arrive with `x-verifyme-signature` signed via HMAC-SHA512 using `QOREID_SECRET`.
38. **Serial integration test execution (`--test-concurrency=1`):** All suites in `tests/integration/*.test.js` share the single `_test` database configured in `.env.test.local` (`tests/helpers/db.js`) and wipe collections in `beforeEach`/`after`. Running suites in parallel with Node's default file concurrency causes cross-suite wipes, invalidating active sessions (`401`) and skewing document counts. Keeping `--test-concurrency=1` on `test`, `test:integration`, and `test:coverage` in `package.json` guarantees deterministic test isolation without creating multiple Atlas test databases.
39. **Sequential ledger queries inside MongoDB transactions (`services/ledger.js`):** MongoDB replica-set `ClientSession` transactions allow only one active command at a time (`Only servers in a sharded cluster can start a new transaction at the active transaction number`). `services/ledger.js` runs `ensureAccount` and `getUserAccountBalances` queries sequentially whenever a `session` is passed while keeping `Promise.all` concurrency on sessionless read paths.
40. **Current KYC provider is Dojah Sandbox:** Replaced QoreID's adapter with documented Dojah REST lookups, selfie verification, and liveness calls. QoreID's BVN-consent and vNIN products require an SDK/consent flow, and their result retrieval is undocumented for the direct REST integration needed here. Dojah supports synchronous BVN/NIN checks and returns explicit selfie-match and liveness outcomes. QoreID configuration and KYC webhook handling were removed; KYC provider 4xx/5xx responses surface as `502 KYC_PROVIDER_ERROR`, while only explicit mismatches are marked failed.
