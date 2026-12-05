# PaySplit System Architecture

PaySplit separates HTTP transport, business logic, double-entry accounting, pure allocation math, and external provider integrations behind strict module boundaries.

## Layering & Dependency Rules

1. **Routes (`routes/`) & Middlewares (`middlewares/`):** Apply auth (`authenticate`, `requireRole`, `requireEmailVerified`, `requireKycApproved`), rate limiting, `Idempotency-Key` replay/conflict handling, `req.rawBody` HMAC signature verification, and Zod `validate(...)` strict schemas.
2. **Controllers (`controllers/`):** Thin adapters extracting validated params/body/query and request metadata, invoking a service, and formatting responses via `utils/response.js`. Zero DB calls or business rules live in controllers.
3. **Services (`services/`):** Own business rules, eligibility defense-in-depth checks, MongoDB transactions, audit logging, and notification dispatch.
   - `services/splitEngine.js` is **strictly pure**: imports only `config/constants.js` and `utils/money.js` (no DB, no clocks, no network, no randomness).
   - `services/ledger.js` is **provider-free**: imports only Mongoose models and `utils/money.js`.
4. **Providers & Ports (`providers/`):** `PaymentProvider` (`providers/payment/paystack.adapter.js`), `VerificationProvider` (`providers/kyc/index.js` region router -> `qoreid.adapter.js`), and `EmailProvider` (`providers/email/smtp.adapter.js`). Core services (`execution.js`, `transfer.js`, `paystackWebhook.js`, `jobs/sweeper.js`) receive provider ports via dependency injection and **never** import concrete adapters.
5. **Automated Boundary Enforcement:** [`tests/unit/split-engine.test.js`](../tests/unit/split-engine.test.js), [`tests/unit/execution-transfer.test.js`](../tests/unit/execution-transfer.test.js), and [`tests/unit/sweeper-security.test.js`](../tests/unit/sweeper-security.test.js) assert these dependency boundaries automatically.

---

## Double-Entry Ledger Model

Every kobo movement is an immutable balanced `Journal` paired with two or more `LedgerEntry` documents where `sum(DEBIT) === sum(CREDIT)`. Account balances are derived via aggregation (`CREDIT - DEBIT`) and never stored as mutable fields.

| Ledger Account Type | Purpose |
|---|---|
| `SYSTEM_PROVIDER_CLEARING` | System contra account for confirmed inbound salary credits |
| `SYSTEM_PAYOUT_CLEARING` | System contra account for settled external beneficiary payouts |
| `USER_COLLECTION` | User's unallocated confirmed salary balance in their collection account |
| `USER_WALLET` | User's per-wallet savings bucket balance (`walletId` scoped) |
| `USER_IN_FLIGHT` | Temporary hold account for `PENDING`/`PROCESSING`/`UNCERTAIN` external transfers |

| Journal Type | Debit Account | Credit Account | Idempotent Reference |
|---|---|---|---|
| `PAY_IN` | `SYSTEM_PROVIDER_CLEARING` | `USER_COLLECTION` | `payin:<salaryPaymentId>` |
| `WALLET_ALLOCATION` | `USER_COLLECTION` | `USER_WALLET` | `alloc:<executionItemId>` |
| `PAYOUT_HOLD` | `USER_COLLECTION` | `USER_IN_FLIGHT` | `hold:<executionItemId>` |
| `PAYOUT_SETTLE` | `USER_IN_FLIGHT` | `SYSTEM_PAYOUT_CLEARING` | `settle:<transferId>` |
| `PAYOUT_REVERSAL` | `USER_IN_FLIGHT` | `USER_COLLECTION` | `reverse:<transferId>` |
| `WALLET_TO_SALARY` | `USER_WALLET` | `USER_COLLECTION` | `w2s:<walletId>:<idempotencyKey>` |

---

## Critical Flows

### 1. Pay-In Webhook -> Split Execution -> External Transfer Settlement

```mermaid
sequenceDiagram
    participant PS as Paystack Webhook
    participant WH as Webhook Middleware & Service
    participant DB as MongoDB Atlas (Tx)
    participant EX as Execution Service & Pure SplitEngine
    participant TR as Transfer Service
    participant SW as Sweeper Job

    PS->>WH: POST /api/v1/webhooks/paystack (rawBody + x-paystack-signature)
    WH->>WH: HMAC-SHA512 timingSafeEqual over req.rawBody
    WH->>DB: Insert WebhookEvent (unique provider+eventId)
    Note right of WH: Duplicate eventId returns 200 duplicate immediately
    WH->>DB: Tx: Create SalaryPayment(RECEIVED) + Journal(PAY_IN)
    WH->>EX: executeForPayment(salaryPaymentId, AUTO)
    EX->>DB: Atomic claim RECEIVED -> PROCESSING
    EX->>EX: pure splitEngine.plan({ amount, rules, limits, recentOutflow })
    EX->>DB: Tx A: SplitExecution + ExecutionItems + WALLET_ALLOCATION + PAYOUT_HOLD + Transfer(PENDING)
    EX->>DB: Mark SalaryPayment(PROCESSED)
    Note right of EX: HTTP calls always happen AFTER Transaction A commits
    EX->>TR: dispatchTransfer(transferId)
    TR->>PS: GET /transfer/verify/:reference (verify before send)
    alt Not recorded yet
        TR->>PS: POST /transfer (reference = executionItemId-a1)
    end
    alt Timeout / Unknown network result
        TR->>DB: Mark Transfer(UNCERTAIN)
        SW->>PS: Verify by reference & settle/re-send safely
    else Webhook transfer.success
        PS->>WH: charge/transfer.success
        WH->>TR: handleTransferWebhook -> verifyTransfer -> Tx: Journal(PAYOUT_SETTLE) + SUCCESS
    else Webhook transfer.failed or reversed
        PS->>WH: transfer.failed / transfer.reversed
        WH->>TR: handleTransferWebhook -> Tx: Journal(PAYOUT_REVERSAL) + Item(FAILED)
    end
```

### 2. Ledger Fund Conservation Graph

```mermaid
flowchart LR
    SPC["SYSTEM_PROVIDER_CLEARING"] -->|"PAY_IN (payin:id)"| UC["USER_COLLECTION"]
    UC -->|"WALLET_ALLOCATION (alloc:itemId)"| UW["USER_WALLET"]
    UW -->|"WALLET_TO_SALARY (w2s:walletId:key)"| UC
    UC -->|"PAYOUT_HOLD (hold:itemId)"| UIF["USER_IN_FLIGHT"]
    UIF -->|"PAYOUT_SETTLE (settle:transferId)"| SOC["SYSTEM_PAYOUT_CLEARING"]
    UIF -->|"PAYOUT_REVERSAL (reverse:transferId)"| UC
```

### 3. Transfer & SalaryPayment State Machines (Non-Regressing)

```mermaid
stateDiagram-v2
    [*] --> PENDING: "Transaction A committed (hold journal posted)"
    PENDING --> PROCESSING: "Provider accepted transfer"
    PENDING --> UNCERTAIN: "Timeout or crash before response"
    PROCESSING --> UNCERTAIN: "Ambiguous verify response"
    UNCERTAIN --> PROCESSING: "Sweeper verify confirms active"
    UNCERTAIN --> SUCCESS: "Verified succeeded (PAYOUT_SETTLE)"
    UNCERTAIN --> FAILED: "Verified failed (PAYOUT_REVERSAL)"
    PROCESSING --> SUCCESS: "Verified transfer.success (PAYOUT_SETTLE)"
    PROCESSING --> FAILED: "Verified transfer.failed (PAYOUT_REVERSAL)"
    PROCESSING --> REVERSED: "Verified transfer.reversed (PAYOUT_REVERSAL)"
    SUCCESS --> [*]: "Terminal (webhooks cannot regress)"
    FAILED --> [*]: "Terminal (user retry spawns new attempt a2)"
    REVERSED --> [*]: "Terminal"
```

---

## Failure, Concurrency & Crash Recovery Guarantees

- **Concurrent Identical Webhooks / Run Now Calls:** Protected by unique `(provider, eventId)` on `WebhookEvent`, unique `providerReference` on `SalaryPayment`, atomic `findOneAndUpdate({ _id, status: 'RECEIVED' }, { $set: { status: 'PROCESSING' } })`, unique `salaryPaymentId` on `SplitExecution`, and unique `(userId, key, route)` on `IdempotencyKey`.
- **Crash Between Transaction A and Provider Transfer Call:** Leaves `Transfer(PENDING)` safely backed by `USER_IN_FLIGHT` hold. On the next run, `jobs/sweeper.js` acquires `JobLock`, verifies each stale `PENDING`/`PROCESSING`/`UNCERTAIN` transfer at the provider, and either adopts provider status or dispatches with the same `<itemId>-a<attempt>` reference.
- **Automated 4-Part Reconciliation (`runReconciliation`):** Checks (a) global `DEBIT === CREDIT`, (b) zero negative user account balances, (c) every `SUCCESS` transfer has a `PAYOUT_SETTLE` journal and matches provider status, and (d) every `PROCESSED` payment's item allocations + remainder === payment amount, persisting anomalies in `ReconciliationIssue` for `GET /api/v1/admin/reconciliation`.
