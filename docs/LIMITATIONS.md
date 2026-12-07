# PaySplit Known Limitations, Cuts & Assumptions

This document records deliberate scope cuts (from `AGENTS.md` §18), sandbox constraints verified in [`docs/SPIKE_REPORT.md`](SPIKE_REPORT.md), and items awaiting live environment keys.

## Live Verification Status (Requires User Secrets & Deploy Target)

The local-only `npm run dev:approve-kyc -- <email>` command is a test aid that marks identity and liveness verified and records an audit entry; it does not perform real checks and refuses production.

1. **Integration Test Execution (`npm run test:integration`):** All 9 integration suites (`tests/integration/*.test.js`) are written and syntax-verified, covering replica-set ACID transactions, 5x concurrent webhooks, 2x simultaneous Run Now, crash recovery via `jobs/sweeper.js`, reconciliation corruption detection, and cross-user isolation. Because `.env.test.local` (with an Atlas `*_test` `MONGODB_URI`) is intentionally left for you to supply outside version control, those Atlas integration suites have not yet been executed against a live cluster.
2. **Live Sandbox Spikes (`spikes/*.js`):** Adapter request/response shapes were built directly against official provider documentation (recorded in [`docs/SPIKE_REPORT.md`](SPIKE_REPORT.md)), and verified in unit suites with fake ports/HTTP mocks. Live runs against provider sandboxes and `sandbox.smtp.mailtrap.io` still require running the spike scripts against `.env.development.local`.
3. **Render Deployment & External Cron Pinger:** The live service at `https://paysplit-7w9b.onrender.com` responds successfully to `/health`. Provider webhook registration and external pinger setup have not been verified.
4. **Local Git History Since Phase 4:** Phases 0–3 are committed on `master` (through `53e1b10`). Phases 4–10 changes remain uncommitted in the working tree due to `.git/index.lock` OneDrive directory permission restrictions in the tool sandbox; commit locally before pushing to GitHub/Render.

---

## Intentional Scope Cuts (`AGENTS.md` §18 Order)

| Cut Item | Status | Notes |
|---|---|---|
| **International KYC Adapters** | Cut (Router Kept) | Only Nigeria (`Dojah`) is implemented; `providers/kyc/index.js` validates region support (`NG`) cleanly so additional country adapters plug in without modifying `services/kyc.js` |
| **Multi-Factor Authentication (MFA / TOTP)** | Cut | Email OTP verification + 15m JWT access + rotating session-backed refresh tokens + account lockout provide core auth security |
| **Push / SMS Notifications** | Cut | Notifications use MongoDB `Notification` records + Mailtrap SMTP transactional emails with unique `(userId, event, refId)` deduplication |
| **PDF Statements & Receipts** | Cut | Receipts return structured JSON (`GET /api/v1/transactions/:id/receipt`); statements export RFC-4180 formula-neutralized CSV (`GET /api/v1/statements?format=csv`) |
| **Sentry Error Tracking** | Cut | Structured Pino JSON logs with `X-Request-Id` correlation and centralized `errorHandler` |
| **Account Closure & Admin Profile Extras** | Cut / Minimal | Soft-delete is implemented for Wallets, Beneficiaries, and SplitRules; Admins have `PATCH /api/v1/admin/me` only |
| **Wallet-to-Salary Move** | **Included** | `POST /api/v1/wallets/:id/move-to-salary` was included in Phase 9 with `requireKycApproved`, `Idempotency-Key`, atomic balance guard, and `WALLET_TO_SALARY` journal |

---

## Documented Sandbox & Domain Assumptions (`AGENTS.md` §16)

1. **Admin Test Pay-In Mechanism (`POST /api/v1/admin/payins`):** Paystack exposes no public REST endpoint to credit a dedicated virtual account directly. `POST /api/v1/admin/payins` therefore initializes a Paystack transaction (`POST /transaction/initialize`) with `metadata.source = "ADMIN_TEST"` and returns `authorizationUrl`. Completing Paystack's test checkout emits a real HMAC-SHA512 signed `charge.success` webhook to `POST /api/v1/webhooks/paystack`.
2. **NGN Single Currency:** All money math, ledger accounts, limits, and formatting (`formatNGN`) operate in integer Nigerian kobo (`currency: "NGN"`).
3. **Every Collection Credit Counts as Salary:** Any confirmed Paystack credit targeting an active `SalaryAccount` creates a `SalaryPayment` (`PROVIDER` or `ADMIN_TEST`) and triggers rule evaluation.
4. **Dojah REST KYC:** `POST /api/v1/kyc/liveness` sends the selfie to the documented BVN/NIN selfie-match endpoint and `POST /api/v1/ml/liveness`; both must pass. Dojah's hosted-widget webhooks are not used by this synchronous REST integration.
5. **Lazy Provider Recipient Creation:** Beneficiary bank accounts are resolved via `GET /bank/resolve` at save time; Paystack transfer recipients (`POST /transferrecipient`) are created lazily on first payout and cached in `Beneficiary.recipientCode`.
6. **Expected Payday Is Display-Only:** `User.expectedPayday` drives dashboard/reminder scheduling (`getNextExpectedPayday`) and never auto-triggers a split.
7. **Mock Salary Accounts:** Explicitly setting `MOCK_PAYSTACK_DVA=true` replaces customer and Dedicated NUBAN creation, including on Render. The generated `MOCK` account is fictional and cannot receive real bank transfers; use it for demos only. Other payment operations still use the configured provider.
