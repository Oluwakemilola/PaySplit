# PaySplit Testing Guide

## Test Database Safety Rule

All automated integration tests must connect to a MongoDB Atlas database whose name ends with `_test` (for example `paysplit_test`). The test bootstrap (`tests/helpers/db.js`) refuses to start against any other database name and clears collections between suites.

## Automated Tests

- Unit tests (no external DB or provider keys required): `npm run test:unit`
- Integration tests (requires `.env.test.local` with `MONGODB_URI` ending in `_test`): `npm run test:integration`
- Full suite: `npm test`
- Coverage: `npm run test:coverage`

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

- **Dojah Sandbox Test Data:** BVN `22222222222`, NIN `70123456789` (with `DOJAH_BASE_URL=https://sandbox.dojah.io`).

### 1. Negative: Provision Salary Account Before KYC
- **Request:** `POST /api/v1/salary-account` as an email-verified user with `kycStatus !== APPROVED`.
- **Expected:** `403 Forbidden`, `error.code === "KYC_NOT_APPROVED"`.

### 2. Submit Identity (BVN or NIN)
- **Request:** `POST /api/v1/kyc/identity` with `{ "idType": "BVN", "idNumber": "22222222222" }`.
- **Expected:** `200 OK`, `data.idNumberMasked === "*******2222"`, `data.status === "IN_PROGRESS"`. Verify `KycRecord.idNumberEncrypted` is encrypted in MongoDB and raw BVN is absent from logs and `AuditLog`.

### 3. Submit Liveness Selfie
- **Request:** `POST /api/v1/kyc/liveness` with `{ "image": "data:image/jpeg;base64,..." }`.
- **Expected:** `200 OK`, `data.status === "APPROVED"`. Check Mailtrap for `KYC_RESULT` email and `GET /api/v1/me` for `eligibility.canTransact === true`.

### 4. Idempotent Collection Account Provisioning
- **Request:** `POST /api/v1/salary-account` twice consecutively.
- **Expected:** First returns `201 Created` (`accountNumber`, `bankName`, `accountName`); second returns `200 OK` with the exact same account details without calling Paystack a second time.
