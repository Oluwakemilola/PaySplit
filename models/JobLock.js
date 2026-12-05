import mongoose from 'mongoose';

const jobLockSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, unique: true },
    ownerId: { type: String, required: true },
    acquiredAt: { type: Date, required: true },
    lockedUntil: { type: Date, required: true }
  },
  { versionKey: false }
);

export const JobLock = mongoose.models.JobLock || mongoose.model('JobLock', jobLockSchema);
