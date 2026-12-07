# PaySplit Tool & Dependency Choices

PaySplit uses a **closed list of 13 runtime dependencies** (pinned exact versions in [`package.json`](../package.json)) and **zero `devDependencies`**. Every package below is verified as imported in runtime code by [`tests/unit/openapi-parity.test.js`](../tests/unit/openapi-parity.test.js).

## Runtime Dependencies (Closed List)

| Package | Version | What It Does | Why It Is Needed | Cost of Built-In Alternative |
|---|---|---|---|---|
| `express` | `5.3.0` | HTTP routing, middleware pipeline, Express 5 native async error forwarding | Industry-standard thin web layer for mounted resource routers and raw-body capture hooks | Writing raw `node:http` router matching, parameter parsing, CORS/helmet composition, and async error trapping would take hundreds of error-prone lines |
| `mongoose` | `9.13.2` | MongoDB ODM, schemas, unique/partial indexes, transactions (`session.withTransaction`) | Enforces schema validation, immutability hooks (`LedgerEntry`, `Journal`, `AuditLog`), and replica-set transactions cleanly | Raw `mongodb` driver lacks declarative schema constraints, index bootstrap helpers, and immutable document guards |
| `zod` | `4.6.7` | Runtime schema validation (`z.strictObject`) for env config and HTTP requests | Rejects unknown request fields at the boundary and validates `config/env.js` fail-fast on boot | Hand-rolling recursive strict object validators and structured 400 error details per endpoint adds high boilerplate and drift risk |
| `jsonwebtoken` | `9.0.3` | JWT signing and verification for short-lived access tokens (`15m`) | Handles `exp`, `iat`, `sub`/`role`/`sid` claims, algorithm pinning, and standard token errors | Manual `node:crypto` HMAC + base64url + expiry/clock-skew checks are easy to subtly misimplement |
| `bcrypt` | `6.0.0` | Password, OTP, and refresh token adaptive hashing (cost `>= 12`) | Provides native salt generation and constant-time comparison resistant to GPU cracking | `node:crypto` `scrypt` works for passwords, though `bcrypt` matches existing project conventions across auth and admin seed scripts |
| `helmet` | `8.3.0` | Security HTTP response headers (`nosniff`, frameguard, strict referrer/CSP) | Locks down default Express security posture with configurable CSP relaxation only on `/docs` | Manually setting and keeping 10+ HTTP security headers compliant across browsers |
| `cors` | `2.8.6` | Origin allowlist CORS middleware | Enforces exact `CLIENT_URLS` browser allowlist while allowing non-browser webhook/curl traffic | Manually parsing preflight `OPTIONS`, `Vary: Origin`, and credential headers per route |
| `express-rate-limit` | `8.7.5` | Sliding/fixed window IP rate limiting with standard JSON 429 handler | Protects auth, OTP, webhook, and money-moving routes against brute force and floods | Building in-memory expiry buckets, header emission, and cleanup timers from scratch |
| `dotenv` | `18.0.10` | Loads `.env.${NODE_ENV}.local` in non-production environments | Matches local dev/test multi-file `.env` workflow before Zod env validation | Manually parsing quoted/escaped `.env` files prior to booting Node |
| `nodemailer` | `10.6.3` | SMTP transport for transactional email dispatch | Sends welcome OTPs, security alerts, KYC results, receipts, and summaries through Mailtrap SMTP | Implementing raw TLS/STARTTLS SMTP socket handshakes and MIME multipart encoding in `node:net` |
| `pino` | `10.4.0` | Structured JSON logger with path-based field redaction | Emits low-overhead JSON logs correlated by `requestId` while censoring passwords, BVN/NIN, and API keys | Hand-writing recursive deep-key redaction across `JSON.stringify` streams on hot request paths |
| `swagger-ui-express` | `5.0.1` | Serves interactive Swagger UI at `/docs` | Allows frontend/mobile evaluators to inspect and test endpoints directly from the live API | Bundling and serving static Swagger UI HTML/JS/CSS assets manually |
| `yaml` | `2.9.1` | Parses [`docs/openapi.yaml`](openapi.yaml) for `/docs` and parity tests | Keeps [`docs/openapi.yaml`](openapi.yaml) human-editable in YAML without introducing a build step | Hand-parsing YAML syntax or maintaining raw multi-thousand-line JSON specs |

## Native Node.js Built-Ins (Zero Extra Packages)

Instead of adding utility packages (`axios`, `uuid`, `lodash`, `moment`, `jest`, `supertest`), PaySplit relies directly on Node.js 20+ built-ins:
- **HTTP calls to Paystack & Dojah:** global `fetch` + `AbortController` timeouts
- **IDs, AES-256-GCM encryption & HMAC verification:** `node:crypto` (`randomUUID`, `createCipheriv`, `timingSafeEqual`)
- **Automated unit & integration tests:** `node --test`, `node:assert/strict`, `--experimental-test-coverage`, and ephemeral HTTP servers with `fetch`
- **Calendar & formatting:** `Intl.NumberFormat` (`formatNGN`), pure UTC date math (`utils/dates.js`), and `BigInt` (`utils/money.js`)

## Sandboxes & Infrastructure Choices

- **MongoDB Atlas (Free M0 Cluster):** Native 3-node replica set supporting multi-document ACID transactions (`session.withTransaction`) needed for atomic journal posting and `SplitExecution` claim/commit boundaries. Separate `_test` database enforced by [`tests/helpers/db.js`](../tests/helpers/db.js).
- **Paystack Test Mode:** Handles collection accounts (`test-bank` DVA), Nigerian bank list & account resolution, recipient creation, transfers (`POST /transfer`, `GET /transfer/verify/:reference`), and HMAC-SHA512 signed webhooks.
- **Dojah (`https://sandbox.dojah.io`):** Nigeria sandbox KYC using documented BVN/NIN lookups, selfie matching, and liveness endpoints; test BVN `22222222222` and NIN `70123456789`. Requests use raw `Authorization` plus `AppId` headers. QoreID's BVN-consent and vNIN offerings require an SDK/consent flow, with undocumented result retrieval for the desired direct REST flow.
- **Mailtrap Email Sandbox (`sandbox.smtp.mailtrap.io:2525`):** Safe SMTP inbox capturing OTPs, receipts, security alerts, and reminders without real domain/DNS verification.
- **Render Free Web Service + External Cron Pinger:** Web service deploys via [`render.yaml`](../render.yaml); because free instances sleep when idle, [`jobs/sweeper.js`](../jobs/sweeper.js) exposes `POST /api/v1/internal/jobs/sweep` secured by `x-jobs-secret`.
