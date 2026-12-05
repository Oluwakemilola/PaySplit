import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config({ path: `.env.${process.env.NODE_ENV || 'development'}.local` });

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_URI is missing in .env.development.local');
  process.exit(1);
}

const spikeSchema = new mongoose.Schema({
  label: { type: String, required: true },
  amountKobo: { type: Number, required: true }
});
const SpikeLedger = mongoose.model('SpikeLedger', spikeSchema, '_phase0_spike_ledger');

async function run() {
  await mongoose.connect(uri);
  console.log('Connected to MongoDB Atlas.');

  // Clean up any leftover documents from an earlier interrupted run.
  await SpikeLedger.deleteMany({});

  // 1. Prove commit writes both documents atomically.
  const commitSession = await mongoose.startSession();
  try {
    await commitSession.withTransaction(async () => {
      await SpikeLedger.create(
        [
          { label: 'debit_clearing', amountKobo: -100000 },
          { label: 'credit_collection', amountKobo: 100000 }
        ],
        { session: commitSession, ordered: true }
      );
    });
  } finally {
    await commitSession.endSession();
  }

  const afterCommit = await SpikeLedger.countDocuments({});
  console.log(`After committed transaction, document count = ${afterCommit} (expected 2).`);

  // 2. Prove abort rolls back the first insert when the second fails.
  const abortSession = await mongoose.startSession();
  try {
    await abortSession.withTransaction(async () => {
      await SpikeLedger.create([{ label: 'should_rollback', amountKobo: 50000 }], {
        session: abortSession
      });
      throw new Error('Simulated failure mid-transaction');
    });
  } catch (err) {
    console.log(`Caught expected abort error: ${err.message}`);
  } finally {
    await abortSession.endSession();
  }

  const afterAbort = await SpikeLedger.countDocuments({});
  console.log(`After aborted transaction, document count = ${afterAbort} (expected 2).`);

  await mongoose.connection.db.dropCollection('_phase0_spike_ledger').catch(() => {});
  await mongoose.disconnect();

  if (afterCommit !== 2 || afterAbort !== 2) {
    console.error('Transaction verification failed.');
    process.exit(1);
  }
  console.log('MongoDB multi-document transaction spike passed.');
}

run().catch((err) => {
  console.error('Mongo spike error:', err.message);
  process.exit(1);
});
