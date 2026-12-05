import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}.local` });

const secretKey = process.env.PAYSTACK_SECRET_KEY;
const baseUrl = (process.env.PAYSTACK_BASE_URL || 'https://api.paystack.co').replace(/\/$/, '');

if (!secretKey || !secretKey.startsWith('sk_test_')) {
  console.error('PAYSTACK_SECRET_KEY must be set to a Paystack test key (sk_test_...).');
  process.exit(1);
}

async function paystackRequest(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const payload = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, payload };
}

async function run() {
  console.log('1. Fetching DVA available providers...');
  const providersRes = await paystackRequest('GET', '/dedicated_account/available_providers');
  console.log('GET /dedicated_account/available_providers =>', providersRes.status, providersRes.payload);

  console.log('\n2. Creating test customer...');
  const uniqueEmail = `spike.${Date.now()}@paysplit.local`;
  const customerRes = await paystackRequest('POST', '/customer', {
    email: uniqueEmail,
    first_name: 'Spike',
    last_name: 'Tester',
    phone: '+2348000000001'
  });
  console.log('POST /customer =>', customerRes.status, customerRes.payload?.message);
  const customerCode = customerRes.payload?.data?.customer_code;
  if (!customerCode) {
    throw new Error(`Customer creation failed: ${JSON.stringify(customerRes.payload)}`);
  }
  console.log('Customer code:', customerCode);

  console.log('\n3. Creating dedicated virtual account (test-bank)...');
  const dvaRes = await paystackRequest('POST', '/dedicated_account', {
    customer: customerCode,
    preferred_bank: 'test-bank'
  });
  console.log('POST /dedicated_account =>', dvaRes.status, dvaRes.payload);

  console.log('\n4. Listing Nigerian banks...');
  const banksRes = await paystackRequest('GET', '/bank?country=nigeria');
  const banks = Array.isArray(banksRes.payload?.data) ? banksRes.payload.data : [];
  console.log(`GET /bank?country=nigeria => ${banksRes.status}, count = ${banks.length}`);
  if (banks.length > 0) {
    console.log('Sample bank:', { name: banks[0].name, code: banks[0].code });
  }

  console.log('\n5. Resolving test account number (0001234567, bank 058)...');
  const resolveRes = await paystackRequest('GET', '/bank/resolve?account_number=0001234567&bank_code=058');
  console.log('GET /bank/resolve =>', resolveRes.status, resolveRes.payload);

  console.log('\n6. Creating transfer recipient...');
  const recipientRes = await paystackRequest('POST', '/transferrecipient', {
    type: 'nuban',
    name: 'Spike Beneficiary',
    account_number: '0001234567',
    bank_code: '058',
    currency: 'NGN'
  });
  console.log('POST /transferrecipient =>', recipientRes.status, recipientRes.payload?.message);
  const recipientCode = recipientRes.payload?.data?.recipient_code;
  console.log('Recipient code:', recipientCode);

  if (recipientCode) {
    // Paystack requires transfer references to be 16-50 chars matching [a-z0-9_-].
    const transferRef = `spikeref_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    console.log(`\n7. Initiating test transfer (ref=${transferRef}, len=${transferRef.length})...`);
    const transferRes = await paystackRequest('POST', '/transfer', {
      source: 'balance',
      amount: 100000,
      recipient: recipientCode,
      reference: transferRef,
      reason: 'Phase 0 spike transfer test'
    });
    console.log('POST /transfer =>', transferRes.status, transferRes.payload);

    console.log(`\n8. Verifying transfer by reference (${transferRef})...`);
    const verifyRes = await paystackRequest('GET', `/transfer/verify/${transferRef}`);
    console.log('GET /transfer/verify/:reference =>', verifyRes.status, verifyRes.payload);
  }
}

run().catch((err) => {
  console.error('Paystack spike error:', err.message);
  process.exit(1);
});
