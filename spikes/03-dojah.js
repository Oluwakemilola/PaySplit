import { loadEnv } from '../config/env.js';
import { createDojahAdapter } from '../providers/kyc/dojah.adapter.js';

const env = loadEnv();
const dojah = createDojahAdapter(env);

console.log('Running Dojah sandbox BVN/NIN identity lookup spike...');

const bvn = await dojah.startKyc({
  idType: 'BVN',
  idNumber: '22222222222'
});
console.log('BVN lookup:', bvn);

const nin = await dojah.startKyc({
  idType: 'NIN',
  idNumber: '70123456789'
});
console.log('NIN lookup:', nin);
