import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { add, assertKobo, assertPositiveKobo, formatNGN, percentOf, sub } from '../../utils/money.js';

describe('utils/money', () => {
  describe('assertKobo & assertPositiveKobo', () => {
    it('accepts zero and positive safe integers', () => {
      assert.equal(assertKobo(0), 0);
      assert.equal(assertKobo(60_000_000), 60_000_000);
      assert.equal(assertKobo(Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
      assert.equal(assertPositiveKobo(1), 1);
    });

    it('rejects floats, NaN, Infinity, negatives, unsafe integers, and non-numbers', () => {
      const invalid = [
        1.5,
        0.01,
        NaN,
        Infinity,
        -Infinity,
        -1,
        -100,
        Number.MAX_SAFE_INTEGER + 1,
        '100',
        null,
        undefined,
        100n
      ];
      for (const value of invalid) {
        assert.throws(() => assertKobo(value), RangeError);
      }
      assert.throws(() => assertPositiveKobo(0), RangeError);
    });
  });

  describe('add & sub', () => {
    it('adds and subtracts integer kobo accurately', () => {
      assert.equal(add(150_000, 50_000), 200_000);
      assert.equal(sub(200_000, 50_000), 150_000);
      assert.equal(sub(50_000, 50_000), 0);
    });

    it('throws on addition overflow past MAX_SAFE_INTEGER', () => {
      assert.throws(() => add(Number.MAX_SAFE_INTEGER, 1), RangeError);
    });

    it('throws when subtraction would go negative', () => {
      assert.throws(() => sub(100, 101), RangeError);
    });
  });

  describe('percentOf', () => {
    it('floors sub-kobo remainders deterministically', () => {
      assert.equal(percentOf(100, 3333), 33);
      assert.equal(percentOf(1000, 3333), 333);
      assert.equal(percentOf(99, 100), 0);
      assert.equal(percentOf(60_000_000, 1000), 6_000_000);
      assert.equal(percentOf(123_456_789, 0), 0);
      assert.equal(percentOf(123_456_789, 10000), 123_456_789);
    });

    it('avoids 53-bit float precision loss on large safe amounts', () => {
      // 900_719_925_474_099 is close to MAX_SAFE_INTEGER / 10, where float multiply overflows 53 bits.
      const largeAmount = 900_719_925_474_099;
      const expected = Number((BigInt(largeAmount) * 3333n) / 10000n);
      assert.equal(percentOf(largeAmount, 3333), expected);
    });

    it('rejects invalid basis points or invalid amounts', () => {
      assert.throws(() => percentOf(1000, -1), RangeError);
      assert.throws(() => percentOf(1000, 10001), RangeError);
      assert.throws(() => percentOf(1000, 12.5), RangeError);
      assert.throws(() => percentOf(100.5, 500), RangeError);
    });
  });

  describe('formatNGN', () => {
    it('formats integer kobo values cleanly for display', () => {
      assert.equal(formatNGN(0), 'NGN 0.00');
      assert.equal(formatNGN(60_000_000), 'NGN 600,000.00');
      assert.equal(formatNGN(-505), '-NGN 5.05');
    });

    it('rejects non-integer inputs', () => {
      assert.throws(() => formatNGN(12.34), RangeError);
      assert.throws(() => formatNGN(NaN), RangeError);
    });
  });
});
