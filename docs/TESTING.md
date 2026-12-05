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
2. Run each spike script individually:
   - MongoDB Atlas transactions: `node spikes/01-mongo-transaction.js`
   - Paystack APIs: `node spikes/02-paystack.js`
   - Paystack webhook receiver: `node spikes/02b-paystack-webhook-receiver.js`
   - Dojah sandbox (demo + optional real IDs/selfie):
     - `node spikes/03-dojah.js`
     - `node spikes/03-dojah.js --bvn=<11-digits> --nin=<11-digits> --selfie=./path/to/selfie.jpg`
   - Mailtrap SMTP: `node spikes/04-mailtrap.js`
3. Record observed outputs in `docs/SPIKE_REPORT.md`.

## Phase 1: Manual Scenarios (Ops & Foundation)

### 1. Liveness Probe
- **Preconditions:** Server running (`npm run dev` or Render URL).
- **Request:** `GET /health`
- **Expected:** `200 OK`, `X-Request-Id` header present, body `{ "success": true, "message": "Service is healthy", "data": { "status": "ok", ... } }`.

### 2. Readiness Probe (Connected)
- **Preconditions:** Server connected to MongoDB Atlas.
- **Request:** `GET /ready`
- **Expected:** `200 OK`, body `{ "success": true, "message": "Service is ready", "data": { "status": "ready", "database": "connected", ... } }`.

### 3. OpenAPI / Swagger UI
- **Preconditions:** Server running.
- **Request:** `GET /docs/` in a browser.
- **Expected:** `200 OK`, renders Swagger UI loaded from `docs/openapi.yaml`.

### 4. Negative: Unknown Route
- **Request:** `GET /api/v1/unknown`
- **Expected:** `404 Not Found`, body `{ "success": false, "error": { "code": "ROUTE_NOT_FOUND", "message": "..." } }`.

### 5. Negative: Disallowed CORS Origin
- **Request:** `GET /health` with header `Origin: https://evil.example.com`
- **Expected:** `403 Forbidden`, body `{ "success": false, "error": { "code": "CORS_FORBIDDEN", "message": "..." } }`.
