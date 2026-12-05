import path from 'node:path';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../../database/mongodb.js';

export function assertTestDatabaseUri(uri) {
  if (!uri || typeof uri !== 'string') {
    throw new Error('MONGODB_URI is required for integration tests and must end with _test');
  }

  let dbName = '';
  try {
    const parsed = new URL(uri);
    dbName = parsed.pathname.replace(/^\//, '').split('/')[0];
  } catch {
    throw new Error('MONGODB_URI could not be parsed as a valid MongoDB connection URL');
  }

  // Refuse to touch any database whose name does not end in _test so dev/prod data is never wiped.
  if (!dbName.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests against database "${dbName || '(empty)'}". Database name must end with "_test".`
    );
  }

  return dbName;
}

export function loadTestEnv() {
  dotenv.config({ path: path.resolve(process.cwd(), '.env.test.local') });
}

export async function connectTestDatabase() {
  loadTestEnv();
  const uri = process.env.MONGODB_URI;
  assertTestDatabaseUri(uri);
  return connectDatabase(uri);
}

export async function clearTestDatabase() {
  if (mongoose.connection.readyState !== 1) {
    return;
  }
  const dbName = mongoose.connection.name;
  if (!dbName.endsWith('_test')) {
    throw new Error(`Refusing to wipe non-test database "${dbName}"`);
  }
  const collections = await mongoose.connection.db.collections();
  for (const collection of collections) {
    await collection.deleteMany({});
  }
}

export async function disconnectTestDatabase() {
  await disconnectDatabase();
}
