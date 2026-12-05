# PaySplit Testing Guide

## Test Database Safety Rule

All automated integration tests must connect to a MongoDB Atlas database whose name ends with `_test` (for example `paysplit_test`). The test bootstrap refuses to start against any other database name.

## Phase 0: Running Feasibility Spikes

1. Copy `.env.development.example` to `.env.development.local` and fill in your sandbox credentials.
2. Run `npm install`.
3. Run each spike script individually:
   - MongoDB Atlas transactions: `node spikes/01-mongo-transaction.js`
   - Paystack APIs: `node spikes/02-paystack.js`
   - Paystack webhook receiver (use a tunnel to `http://localhost:4000/webhooks/paystack`): `node spikes/02b-paystack-webhook-receiver.js`
   - Mailtrap SMTP: `node spikes/04-mailtrap.js`
4. Record observed outputs in `docs/SPIKE_REPORT.md`.
