import bcrypt from 'bcrypt';
import { ROLES } from '../config/constants.js';
import { loadEnv } from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../database/mongodb.js';
import { AuditLog } from '../models/AuditLog.js';
import { User } from '../models/User.js';
import { logger } from '../utils/logger.js';

async function seedAdmin() {
  const env = loadEnv();
  await connectDatabase(env.MONGODB_URI);

  const email = env.ADMIN_SEED_EMAIL.trim().toLowerCase();
  const existing = await User.findOne({ email });

  if (existing) {
    if (existing.role !== ROLES.ADMIN) {
      throw new Error(`Account ${email} already exists with role ${existing.role}; refusing overwrite`);
    }
    logger.info({ email }, 'Admin account already seeded');
    await disconnectDatabase();
    return;
  }

  const passwordHash = await bcrypt.hash(env.ADMIN_SEED_PASSWORD, 12);
  const admin = await User.create({
    firstName: 'PaySplit',
    lastName: 'Admin',
    email,
    passwordHash,
    role: ROLES.ADMIN,
    emailVerified: true
  });

  await AuditLog.create({
    actorId: admin._id,
    role: ROLES.ADMIN,
    action: 'ADMIN_SEEDED',
    entity: 'User',
    entityId: String(admin._id),
    meta: { email }
  });

  logger.info({ adminId: String(admin._id) }, 'Admin account seeded successfully');
  await disconnectDatabase();
}

seedAdmin().catch(async (err) => {
  logger.error({ err: { message: err.message } }, 'Admin seed failed');
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
