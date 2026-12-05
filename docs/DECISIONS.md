# Design Decisions Log

## Phase 0 (Pre-Execution & Doc Spikes)

1. **Follow `AGENTS.md` & PRD v1.2 on split triggers:** Confirmed pay-in webhooks trigger automatic splits; `expectedPayday` is display-only and never triggers money movement.
2. **Follow `AGENTS.md` §18 cut list for PDF / International KYC / Push-SMS / Sentry:** JSON receipts and CSV statements are implemented; PDF generation, international KYC adapters, push/SMS, MFA, and Sentry are out of scope unless time permits, keeping the port/router abstractions intact.
3. **Admin authentication endpoints:** Admins use the shared `/api/v1/auth/*` endpoints (login, refresh, logout, forgot-password, reset-password, change-password) while `GET/PATCH /api/v1/admin/*` routes enforce `role === 'ADMIN'`.
4. **Paystack transfer reference format:** Paystack requires `16-50` characters matching `[a-z0-9_-]`. `<executionItemId>-a<attempt>` (27+ lowercase hex + `-a1`) satisfies this constraint.
5. **KYC provider confirmed as Dojah:** Configured `.env.development.example` with `DOJAH_APP_ID`, `DOJAH_SECRET_KEY`, `DOJAH_BASE_URL=https://sandbox.dojah.io`, and optional `DOJAH_WEBHOOK_SECRET`, and created `spikes/03-dojah.js` using Dojah's documented sandbox credentials/endpoints (testing both official demo IDs and optional real/custom IDs + selfie image).
