import { loadEnv } from '../config/env.js';
import { createQoreidAdapter } from '../providers/kyc/qoreid.adapter.js';

const env = loadEnv();
const qoreid = createQoreidAdapter(env);

console.log('Running QoreID sandbox BVN/NIN & face verification spike...');

const bvn = await qoreid.startKyc({
  idType: 'BVN',
  idNumber: '95888168924',
  user: { firstName: 'Bunch', lastName: 'Dillon' }
});
console.log('BVN verify:', bvn);

const nin = await qoreid.startKyc({
  idType: 'NIN',
  idNumber: '63184876213',
  user: { firstName: 'Bunch', lastName: 'Dillon' }
});
console.log('NIN verify:', nin);
