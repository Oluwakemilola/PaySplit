# Phase 0: Feasibility Spike Report

> Status: **Preliminary (Doc-Verified, Pending Live Sandbox Execution)**
> All spike scripts are ready in `spikes/`. Populate `.env.development.local` (from `.env.development.example`) and run each script to record live sandbox outputs below before locking Phase 3 and Phase 8 designs.

---

## 1. MongoDB Atlas (Multi-Document Transactions)

- **Status:** Pending live run (`node spikes/01-mongo-transaction.js`)
- **What it tests:** Connects via `mongoose` to the Atlas replica set and verifies both `withTransaction` commit (2 documents persisted) and mid-transaction abort/rollback (0 new documents persisted).
- **Doc link:** https://www.mongodb.com/docs/manual/core/transactions/
- **Changes forced on `AGENTS.md`:** None expected; Atlas M0 free tier supports replica-set multi-document transactions.

---

## 2. Paystack Test Mode

- **Status:** Doc-verified; pending live run (`node spikes/02-paystack.js`, `node spikes/02b-paystack-webhook-receiver.js`)
- **Official Doc Links & Endpoints:**
  - Create Customer: `POST /customer` — https://paystack.com/docs/api/customer/
  - Available DVA Providers: `GET /dedicated_account/available_providers` — https://paystack.com/docs/api/dedicated-virtual-account/
  - Create Dedicated Virtual Account: `POST /dedicated_account` (`preferred_bank: "test-bank"` in test mode) — https://paystack.com/docs/payments/dedicated-virtual-accounts/
  - List Banks: `GET /bank?country=nigeria` — https://paystack.com/docs/api/miscellaneous/
  - Resolve Account Number: `GET /bank/resolve?account_number=...&bank_code=...` — https://paystack.com/docs/api/verification/
  - Create Transfer Recipient: `POST /transferrecipient` (`type: "nuban"`, `currency: "NGN"`) — https://paystack.com/docs/api/transfer-recipient/
  - Initiate Transfer: `POST /transfer` — https://paystack.com/docs/api/transfer/
  - Verify Transfer: `GET /transfer/verify/:reference` — https://paystack.com/docs/api/transfer/
  - Webhooks: HMAC-SHA512 over raw bytes (`x-paystack-signature` / `Paystack-Signature`) — https://paystack.com/docs/payments/webhooks/

### Critical Doc Findings (Must Be Confirmed in Live Run)

1. **Transfer reference rules:**
   - Length: **16 to 50 characters**
   - Allowed characters: lowercase `a-z`, digits `0-9`, underscores (`_`), dashes (`-`).
   - Impact on `AGENTS.md` §7: `ExecutionItem` Mongo `_id` is 24 lowercase hex characters; `<executionItemId>-a<attempt>` is 27+ chars and uses only `[a-z0-9-]`, which satisfies Paystack's rules.
2. **Test mode transfer behavior:**
   - Test mode transfers (`sk_test_...`) return `status: "success"` (`domain: "test"`) automatically unless OTP/failure conditions apply. Must confirm during live run whether an invalid recipient/account or dashboard setting can trigger `failed` / `reversed` in test mode.
3. **Simulating a Pay-In to a Dedicated Virtual Account (`POST /admin/payins` impact):**
   - Paystack's documentation provides a test bank (`preferred_bank: "test-bank"`) and a **Demo Bank utility / dashboard simulator** (Demo Bank account `1230001644`, PIN `0000`), which fires a real `charge.success` webhook (`channel: "dedicated_nuban"`).
   - **Important:** Paystack does **not** document a public REST API endpoint for an external backend to directly trigger a simulated bank transfer into a DVA.
   - **Options for `POST /admin/payins` (awaiting author decision after live spike):**
     - **Option A (Checkout-backed provider event):** `POST /admin/payins` initializes a Paystack transaction via `POST /transaction/initialize` (or `POST /charge` test bank) with `metadata: { source: "ADMIN_TEST", salaryAccountId, userId }` and returns an authorization URL / reference; completing the test payment fires a genuine Paystack `charge.success` webhook into `POST /webhooks/paystack`.
     - **Option B (Two-step dashboard DVA simulator):** `POST /admin/payins` creates a `PENDING` admin pay-in intent/log and displays the user's `test-bank` DVA account number so the admin triggers the transfer from Paystack's Demo Bank simulator, which then fires `charge.success` (`dedicated_nuban`) to `POST /webhooks/paystack`.
     - **Option C (Wait for live spike confirmation):** Verify first with `sk_test_` whether `POST /dedicated_account` succeeds on the author's Paystack account (some Paystack accounts require business compliance activation even for test DVA endpoints).

---

## 3. Dojah Sandbox (KYC: BVN, NIN, Liveness)

- **Status:** Doc-verified; pending live run (`node spikes/03-dojah.js`)
- **Base URLs & Auth Headers:**
  - Sandbox Base URL: `https://sandbox.dojah.io` (Production: `https://api.dojah.io`)
  - Headers: `AppId: <DOJAH_APP_ID>` and `Authorization: <DOJAH_SECRET_KEY>` (**raw key, no `Bearer` prefix**)
- **Official Sandbox Test Data:**
  - Demo BVN: `22222222222`
  - Demo NIN: `70123456789`
- **Endpoints & Doc Links:**
  - BVN Lookup: `GET /api/v1/kyc/bvn?bvn=22222222222` — https://docs.dojah.io/docs/bvn-lookup
  - NIN Lookup: `GET /api/v1/kyc/nin?nin=70123456789` — https://docs.dojah.io/docs/nin-lookup
  - Standalone Liveness Check (REST API taking base64 image): `POST /api/v1/ml/liveness` (`{ image: "data:image/jpeg;base64,..." }`) — https://docs.dojah.io/docs/liveness-check
  - BVN + Selfie Biometric Match (REST API taking base64 image): `POST /api/v1/kyc/bvn/verify` (`{ bvn, selfie_image, threshold }`) — https://docs.dojah.io/docs/bvn-selfie-verification
  - Widget / Webhook Flow: `POST /api/v1/webhook/subscribe` (`service: "kyc_widget"`), webhook signed via `x-dojah-signature` (HMAC-SHA256) — https://docs.dojah.io/docs/webhooks
- **Key Doc Findings (`AGENTS.md` §16.1 confirmation):**
  - Dojah supports **both** a direct REST API taking a base64 selfie image (`POST /api/v1/ml/liveness` and `POST /api/v1/kyc/bvn/verify`) **and** the EasyOnboard widget + webhook flow (`x-dojah-signature`).
  - **Pending live test:** Verify in `sandbox.dojah.io` whether `POST /api/v1/ml/liveness` and `POST /api/v1/kyc/bvn/verify` return mock responses in sandbox mode or require `api.dojah.io` (live wallet) with a real selfie/BVN, and record the exact JSON response shapes once executed.

---

## 4. Mailtrap Email Sandbox

- **Status:** Doc-verified; pending live run (`node spikes/04-mailtrap.js`)
- **Official Doc Link:** https://mailtrap.io/sending/domains (Email Sandbox SMTP: `sandbox.smtp.mailtrap.io`, port `2525`)
- **Changes forced on `AGENTS.md`:** None.
