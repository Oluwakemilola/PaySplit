# PaySplit 3–5 Minute Demo Script

This script doubles as an end-to-end manual walkthrough of PaySplit using Swagger UI (`/docs`), Postman (`docs/postman/`), or `curl` (`docs/curl-examples.md`), demonstrating money correctness, security isolation, real provider integration, idempotency, and reconciliation.

## Before the Demo

1. Ensure the server is running (Render live URL or `npm run dev` on `http://localhost:4000`) and `npm run seed:admin` has been executed.
2. Have **Mailtrap Inbox** open, plus the seeded **Admin** credentials and Postman environment ready.

---

## Walkthrough (Target Time: 4 Minutes)

### 1. Ops Readiness & Unauthenticated Guard (20s)
- Call `GET /health` and `GET /ready` -> `200 OK`, `database: "connected"`, security headers + `X-Request-Id` present.
- Show `GET /api/v1/me` without a bearer token returns standard error envelope `401 UNAUTHORIZED`.

### 2. Customer Onboarding: Signup -> OTP -> Profile -> KYC -> Dedicated Collection Account (60s)
- `POST /api/v1/auth/signup` -> `201 Created`; open Mailtrap Inbox and copy the 6-digit verification OTP (raw OTP is never stored in DB or logs).
- `POST /api/v1/auth/verify-email` -> `200 OK`, then `POST /api/v1/auth/login` -> copy `accessToken`.
- `PATCH /api/v1/me` with `country: "NG"`, Nigerian phone, employer, `monthlySalary: 60000000` (₦600,000), `expectedPayday: 25` -> `GET /api/v1/me` shows `eligibility.nextStep === "COMPLETE_KYC"`.
- Show defense-in-depth KYC gate: `POST /api/v1/salary-account` before KYC returns `403 KYC_NOT_APPROVED`.
- Complete KYC with QoreID sandbox:
  - `POST /api/v1/kyc/identity` (`idType: "BVN"`, `idNumber: "95888168924"`, user `Bunch Dillon`) -> response shows only `idNumberMasked: "*******8924"`.
  - `POST /api/v1/kyc/liveness` (`base64` selfie) -> `status: "APPROVED"`, Mailtrap receives `KYC_RESULT`.
- `POST /api/v1/salary-account` twice -> first returns `201 Created` (Paystack `test-bank` DVA), second returns `200 OK` with identical account details (idempotent).

### 3. Destinations & Prioritized Split Rules (45s)
- `POST /api/v1/wallets` -> create `"Rent Savings"` (`category: "RENT"`, `targetAmount: 120000000`).
- `GET /api/v1/banks` -> `POST /api/v1/beneficiaries` -> masked account `******4567` returned.
- `POST /api/v1/split-rules`:
  1. Wallet rule: `PERCENTAGE`, `1000` bp (`10%`), `priority: 1` -> `DRAFT`, then `POST /api/v1/split-rules/:id/activate`.
  2. Show one-rule-per-destination safety: second rule targeting the same wallet returns `409 RULE_ALREADY_EXISTS` with `details.existingRuleId`.
  3. Beneficiary rule: `FIXED`, `10000000` kobo (₦100,000), `priority: 2` -> activate.

### 4. Admin Pay-In -> Real Signed Webhook -> Auto Split & Settlement (60s)
- Log in as seeded Admin (`POST /api/v1/auth/login`).
- Confirm customer cannot access admin routes (`GET /api/v1/admin/stats` with customer token -> `403 FORBIDDEN`).
- Trigger `POST /api/v1/admin/payins` for the customer (`amount: 60000000`) -> `201 Created` (`status: "PENDING"`), returning Paystack `authorizationUrl`.
- Open `authorizationUrl` in browser and complete Paystack test checkout.
- Paystack fires `charge.success` (`x-paystack-signature`) to `POST /api/v1/webhooks/paystack`.
- Inspect `GET /api/v1/splits` and `GET /api/v1/splits/:id`:
  - Total salary `60000000` kobo (`ADMIN_TEST`).
  - `10%` (`6000000` kobo) credited to `"Rent Savings"` Wallet (`SUCCESS`).
  - `10000000` kobo held and sent to Paystack Transfer for Beneficiary (`SUCCESS` after `transfer.success` webhook).
  - Unallocated remainder (`44000000` kobo) stays in `USER_COLLECTION`.

### 5. Idempotency, Reversal & Reconciliation Proof (45s)
- Replay the exact webhook or send invalid `x-paystack-signature` -> invalid signature returns `401 INVALID_WEBHOOK_SIGNATURE`; duplicate valid `eventId` returns `200 { duplicate: true }` with zero extra ledger journals.
- Show `transfer.failed` behavior (or integration demo): `PAYOUT_REVERSAL` restores `USER_COLLECTION` without mutating the original `PAYOUT_HOLD` journal; manual retry (`POST /api/v1/splits/items/:itemId/retry` with `Idempotency-Key`) creates `<itemId>-a2`.
- Inspect customer read views & admin reconciliation:
  - `GET /api/v1/transactions/:id/receipt` (JSON receipt)
  - `GET /api/v1/statements?from=2026-01-01&to=2026-12-31&format=csv` (period totals reconcile to exact journals)
  - `GET /api/v1/dashboard` (expected payday labeled `"Expected (not confirmed)"`, internal wallet allocations excluded from income)
  - `POST /api/v1/internal/jobs/sweep` (with `x-jobs-secret`) followed by `GET /api/v1/admin/reconciliation` -> 0 open mismatches (`DEBIT === CREDIT`).
