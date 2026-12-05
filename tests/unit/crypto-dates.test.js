import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { describe, it } from 'node:test';
import {
  constantTimeEqual,
  decryptSensitive,
  encryptSensitive,
  generateNumericOtp,
  maskLast4,
  sha256Hex
} from '../../utils/crypto.js';
import { getNextExpectedPayday } from '../../utils/dates.js';
import { parsePagination } from '../../utils/pagination.js';

describe('utils/crypto, utils/dates, utils/pagination', () => {
  it('encrypts and decrypts sensitive strings with AES-256-GCM and detects tampering', () => {
    const key = crypto.randomBytes(32).toString('base64');
    const ciphertext1 = encryptSensitive('22222222222', key);
    const ciphertext2 = encryptSensitive('22222222222', key);

    assert.notEqual(ciphertext1, ciphertext2);
    assert.equal(decryptSensitive(ciphertext1, key), '22222222222');

    const tampered = `${ciphertext1.slice(0, -2)}AA`;
    assert.throws(() => decryptSensitive(tampered, key));
  });

  it('masks sensitive identifiers and generates 6-digit OTPs', () => {
    assert.equal(maskLast4('22222221234'), '*******1234');
    assert.equal(maskLast4('1234'), '****');
    const otp = generateNumericOtp(6);
    assert.match(otp, /^\d{6}$/);
    assert.equal(constantTimeEqual(sha256Hex('abc'), sha256Hex('abc')), true);
    assert.equal(constantTimeEqual(sha256Hex('abc'), sha256Hex('abd')), false);
  });

  it('calculates February-safe and month-end-safe expected paydays', () => {
    // Non-leap February clamps day 31 to Feb 28.
    assert.equal(getNextExpectedPayday(31, new Date('2025-02-10T00:00:00Z')), '2025-02-28');
    // Leap February clamps day 31 to Feb 29.
    assert.equal(getNextExpectedPayday(31, new Date('2024-02-10T00:00:00Z')), '2024-02-29');
    // 30-day month clamps day 31 to April 30.
    assert.equal(getNextExpectedPayday(31, new Date('2026-04-05T00:00:00Z')), '2026-04-30');
    // Past day in current month rolls over to next month.
    assert.equal(getNextExpectedPayday(15, new Date('2026-01-20T00:00:00Z')), '2026-02-15');
    // December rollover advances the year.
    assert.equal(getNextExpectedPayday(10, new Date('2026-12-20T00:00:00Z')), '2027-01-10');
    assert.equal(getNextExpectedPayday(0), null);
    assert.equal(getNextExpectedPayday(32), null);
  });

  it('parses and clamps pagination parameters', () => {
    assert.deepEqual(parsePagination({}), { page: 1, limit: 20, skip: 0 });
    assert.deepEqual(parsePagination({ page: '3', limit: '500' }), { page: 3, limit: 100, skip: 200 });
    assert.deepEqual(parsePagination({ page: '-1', limit: '0' }), { page: 1, limit: 20, skip: 0 });
  });
});
