import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}.local` });

const appId = process.env.DOJAH_APP_ID;
const secretKey = process.env.DOJAH_SECRET_KEY;
const baseUrl = (process.env.DOJAH_BASE_URL || 'https://sandbox.dojah.io').replace(/\/$/, '');

if (!appId || !secretKey) {
  console.error('DOJAH_APP_ID and DOJAH_SECRET_KEY are required in .env.development.local');
  process.exit(1);
}

// Official Dojah sandbox test identifiers.
const DEMO_BVN = '22222222222';
const DEMO_NIN = '70123456789';

// Minimal 1x1 JPEG bytes so the liveness endpoint shape can be probed when no selfie file is passed.
const FALLBACK_TINY_JPEG_BASE64 =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

function maskId(value) {
  const str = String(value || '');
  if (str.length <= 4) {
    return '****';
  }
  return `${'*'.repeat(str.length - 4)}${str.slice(-4)}`;
}

function parseArg(flag) {
  const prefix = `--${flag}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

async function dojahRequest(method, endpoint, body) {
  // Dojah expects the raw secret key in Authorization (without a Bearer prefix) plus AppId.
  const res = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      AppId: appId,
      Authorization: secretKey,
      'Content-Type': 'application/json'
    },
    body: body ? JSON.stringify(body) : undefined
  });

  const payload = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, payload };
}

function summarizeEntity(payload) {
  const entity = payload?.entity;
  if (!entity || typeof entity !== 'object') {
    return { keys: Object.keys(payload || {}), error: payload?.error };
  }
  return {
    entityKeys: Object.keys(entity),
    hasImage: Boolean(entity.image),
    hasFirstName: Boolean(entity.first_name || entity.firstname),
    hasLastName: Boolean(entity.last_name || entity.lastname)
  };
}

async function run() {
  console.log(`Testing Dojah at ${baseUrl}`);

  console.log(`\n1. Demo BVN lookup (${maskId(DEMO_BVN)})...`);
  const demoBvnRes = await dojahRequest('GET', `/api/v1/kyc/bvn?bvn=${DEMO_BVN}`);
  console.log('GET /api/v1/kyc/bvn (demo) =>', demoBvnRes.status, summarizeEntity(demoBvnRes.payload));

  console.log(`\n2. Demo NIN lookup (${maskId(DEMO_NIN)})...`);
  const demoNinRes = await dojahRequest('GET', `/api/v1/kyc/nin?nin=${DEMO_NIN}`);
  console.log('GET /api/v1/kyc/nin (demo) =>', demoNinRes.status, summarizeEntity(demoNinRes.payload));

  const realBvn = parseArg('bvn') || process.env.SPIKE_REAL_BVN;
  if (realBvn) {
    console.log(`\n3a. Real/custom BVN lookup (${maskId(realBvn)})...`);
    const realBvnRes = await dojahRequest('GET', `/api/v1/kyc/bvn?bvn=${encodeURIComponent(realBvn)}`);
    console.log('GET /api/v1/kyc/bvn (real) =>', realBvnRes.status, summarizeEntity(realBvnRes.payload));
  } else {
    console.log('\n3a. Real/custom BVN skipped (pass --bvn=<11-digits> or SPIKE_REAL_BVN to test against live/sandbox).');
  }

  const realNin = parseArg('nin') || process.env.SPIKE_REAL_NIN;
  if (realNin) {
    console.log(`\n3b. Real/custom NIN lookup (${maskId(realNin)})...`);
    const realNinRes = await dojahRequest('GET', `/api/v1/kyc/nin?nin=${encodeURIComponent(realNin)}`);
    console.log('GET /api/v1/kyc/nin (real) =>', realNinRes.status, summarizeEntity(realNinRes.payload));
  } else {
    console.log('3b. Real/custom NIN skipped (pass --nin=<11-digits> or SPIKE_REAL_NIN to test).');
  }

  const selfiePath = parseArg('selfie') || process.env.SPIKE_SELFIE_PATH;
  let selfieDataUri = FALLBACK_TINY_JPEG_BASE64;
  if (selfiePath) {
    const absPath = path.resolve(selfiePath);
    const base64 = fs.readFileSync(absPath).toString('base64');
    selfieDataUri = `data:image/jpeg;base64,${base64}`;
    console.log(`\n4. Standalone liveness check using file ${path.basename(absPath)}...`);
  } else {
    console.log('\n4. Standalone liveness check using minimal fallback JPEG (pass --selfie=<file.jpg> for a real selfie)...');
  }

  const livenessRes = await dojahRequest('POST', '/api/v1/ml/liveness', {
    image: selfieDataUri
  });
  console.log('POST /api/v1/ml/liveness =>', livenessRes.status, {
    keys: Object.keys(livenessRes.payload || {}),
    entityKeys: livenessRes.payload?.entity ? Object.keys(livenessRes.payload.entity) : undefined,
    error: livenessRes.payload?.error
  });

  if (selfiePath) {
    const targetBvn = realBvn || DEMO_BVN;
    const rawBase64 = selfieDataUri.replace(/^data:image\/\w+;base64,/, '');
    console.log(`\n5. BVN selfie match check (${maskId(targetBvn)})...`);
    const matchRes = await dojahRequest('POST', '/api/v1/kyc/bvn/verify', {
      bvn: targetBvn,
      selfie_image: rawBase64,
      threshold: 90
    });
    console.log('POST /api/v1/kyc/bvn/verify =>', matchRes.status, {
      keys: Object.keys(matchRes.payload || {}),
      entityKeys: matchRes.payload?.entity ? Object.keys(matchRes.payload.entity) : undefined,
      error: matchRes.payload?.error
    });
  }
}

run().catch((err) => {
  console.error('Dojah spike error:', err.message);
  process.exit(1);
});
