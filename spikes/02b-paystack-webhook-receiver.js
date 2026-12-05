import crypto from 'node:crypto';
import http from 'node:http';
import dotenv from 'dotenv';

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}.local` });

const secretKey = process.env.PAYSTACK_SECRET_KEY;
const port = Number(process.env.PORT || 4000);

if (!secretKey) {
  console.error('PAYSTACK_SECRET_KEY is missing in .env.development.local');
  process.exit(1);
}

// Paystack signs raw request bytes with HMAC-SHA512 using the secret key.
function verifyPaystackSignature(rawBody, signatureHeader) {
  if (!signatureHeader || typeof signatureHeader !== 'string') {
    return false;
  }

  // Handle legacy x-paystack-signature (hex) and modern Paystack-Signature (t=...,v1=...).
  let candidateHex = signatureHeader.trim();
  if (candidateHex.includes('v1=')) {
    const v1Part = candidateHex
      .split(',')
      .map((part) => part.trim())
      .find((part) => part.startsWith('v1='));
    candidateHex = v1Part ? v1Part.slice(3) : '';
  }

  const expectedHex = crypto.createHmac('sha512', secretKey).update(rawBody).digest('hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const candidateBuf = Buffer.from(candidateHex, 'hex');

  if (expectedBuf.length === 0 || expectedBuf.length !== candidateBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, candidateBuf);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/webhooks/paystack') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, message: 'Paystack spike webhook listener active' }));
    return;
  }

  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const rawBody = Buffer.concat(chunks);
    const sig = req.headers['x-paystack-signature'] || req.headers['paystack-signature'];
    const valid = verifyPaystackSignature(rawBody, sig);

    if (!valid) {
      console.warn('Rejected webhook with invalid signature.');
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid signature' }));
      return;
    }

    const parsed = JSON.parse(rawBody.toString('utf8'));
    console.log('Verified Paystack webhook:', {
      event: parsed.event,
      reference: parsed.data?.reference,
      status: parsed.data?.status,
      channel: parsed.data?.channel
    });

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});

server.listen(port, () => {
  console.log(`Paystack webhook spike listening on http://localhost:${port}/webhooks/paystack`);
});
