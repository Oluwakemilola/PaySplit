# PaySplit Curl Examples

Replace `BASE_URL` with `http://localhost:4000` (local) or your live Render URL (`https://<your-service>.onrender.com`). All monetary amounts are integer kobo (`100` kobo = ₦1).

```bash
export BASE_URL="http://localhost:4000"
```

## 1. Ops & Swagger

```bash
curl -s "$BASE_URL/health"
curl -s "$BASE_URL/ready"
```

## 2. Signup, OTP Verify, Login & Profile

```bash
# Signup
curl -s -X POST "$BASE_URL/api/v1/auth/signup" \
  -H "Content-Type: application/json" \
  -d '{
    "firstName": "Chidi",
    "lastName": "Okafor",
    "email": "chidi@example.com",
    "password": "StrongPassword123!",
    "confirmPassword": "StrongPassword123!"
  }'

# Verify email with 6-digit OTP from Mailtrap
curl -s -X POST "$BASE_URL/api/v1/auth/verify-email" \
  -H "Content-Type: application/json" \
  -d '{"email":"chidi@example.com","otp":"123456"}'

# Login and capture accessToken (data.tokens.accessToken)
curl -s -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"chidi@example.com","password":"StrongPassword123!"}'

export TOKEN="<paste data.tokens.accessToken>"

# Complete onboarding profile (expectedPayday is display-only)
curl -s -X PATCH "$BASE_URL/api/v1/me" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "country": "NG",
    "phone": "+2348012345678",
    "employerName": "Talent Nation",
    "monthlySalary": 60000000,
    "expectedPayday": 25
  }'
```

## 3. QoreID Sandbox KYC & Dedicated Salary Account

```bash
# Submit demo BVN (95888168924) or NIN (63184876213) for Bunch Dillon
curl -s -X POST "$BASE_URL/api/v1/kyc/identity" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"idType":"BVN","idNumber":"95888168924"}'

# Submit base64 selfie image for biometric face verification
curl -s -X POST "$BASE_URL/api/v1/kyc/liveness" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"image":"data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/"}'

# Provision Paystack Dedicated Virtual Account (idempotent)
curl -s -X POST "$BASE_URL/api/v1/salary-account" \
  -H "Authorization: Bearer $TOKEN"
```

## 4. Wallets, Beneficiaries & Split Rules

```bash
# Create Wallet (target ₦1,200,000 = 120000000 kobo)
curl -s -X POST "$BASE_URL/api/v1/wallets" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Rent Savings","category":"RENT","targetAmount":120000000}'

# List supported Nigerian banks
curl -s "$BASE_URL/api/v1/banks" -H "Authorization: Bearer $TOKEN"

# Resolve and create Beneficiary
curl -s -X POST "$BASE_URL/api/v1/beneficiaries/resolve" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"accountNumber":"0001234567","bankCode":"058"}'

curl -s -X POST "$BASE_URL/api/v1/beneficiaries" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Mom","bankCode":"058","accountNumber":"0001234567","category":"FAMILY","narration":"Monthly support"}'

# Create & activate a Split Rule (10% = 1000 bp)
curl -s -X POST "$BASE_URL/api/v1/split-rules" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name":"Rent 10%","destinationType":"WALLET","destinationId":"<WALLET_ID>","allocationType":"PERCENTAGE","value":1000,"priority":1}'

curl -s -X POST "$BASE_URL/api/v1/split-rules/<RULE_ID>/activate" \
  -H "Authorization: Bearer $TOKEN"
```

## 5. Run Now, Wallet Move, Transactions & CSV Statement

```bash
# Preview and confirm Run Now
curl -s "$BASE_URL/api/v1/splits/run-now/preview" -H "Authorization: Bearer $TOKEN"

curl -s -X POST "$BASE_URL/api/v1/splits/run-now" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: 550e8400-e29b-41d4-a716-446655440000" \
  -H "Content-Type: application/json" \
  -d '{}'

# Move kobo from Wallet back to collection account
curl -s -X POST "$BASE_URL/api/v1/wallets/<WALLET_ID>/move-to-salary" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Idempotency-Key: 550e8400-e29b-41d4-a716-446655440001" \
  -H "Content-Type: application/json" \
  -d '{"amount":500000}'

# JSON receipt & CSV statement
curl -s "$BASE_URL/api/v1/transactions/<TRANSACTION_ID>/receipt" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE_URL/api/v1/statements?from=2026-01-01&to=2026-12-31&format=csv" -H "Authorization: Bearer $TOKEN"
```

## 6. Admin Test Pay-In, Reconciliation & Sweeper

```bash
export ADMIN_TOKEN="<paste admin data.tokens.accessToken>"

# Initiate real Paystack test checkout pay-in for eligible customer
curl -s -X POST "$BASE_URL/api/v1/admin/payins" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"userId":"<TARGET_USER_ID>","amount":60000000}'

# Check reconciliation mismatches
curl -s "$BASE_URL/api/v1/admin/reconciliation?status=OPEN" \
  -H "Authorization: Bearer $ADMIN_TOKEN"

# Trigger overlap-safe sweeper job (used by Render external pinger)
curl -s -X POST "$BASE_URL/api/v1/internal/jobs/sweep" \
  -H "x-jobs-secret: <JOBS_SECRET>"
```
