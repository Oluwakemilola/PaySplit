import { LIMITS } from '../config/constants.js';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function assertKobo(amount, label = 'amount') {
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer in kobo`);
  }
  return amount;
}

export function assertPositiveKobo(amount, label = 'amount') {
  assertKobo(amount, label);
  if (amount <= 0) {
    throw new RangeError(`${label} must be greater than zero kobo`);
  }
  return amount;
}

export function add(a, b) {
  assertKobo(a, 'left operand');
  assertKobo(b, 'right operand');
  const sum = BigInt(a) + BigInt(b);
  if (sum > MAX_SAFE_BIGINT) {
    throw new RangeError('Money addition exceeded MAX_SAFE_INTEGER');
  }
  return Number(sum);
}

export function sub(a, b) {
  assertKobo(a, 'left operand');
  assertKobo(b, 'right operand');
  if (b > a) {
    throw new RangeError('Money subtraction would result in a negative amount');
  }
  return a - b;
}

export function percentOf(amount, basisPoints) {
  assertKobo(amount, 'amount');
  if (
    typeof basisPoints !== 'number' ||
    !Number.isSafeInteger(basisPoints) ||
    basisPoints < 0 ||
    basisPoints > LIMITS.BPS_TOTAL
  ) {
    throw new RangeError(`basisPoints must be an integer between 0 and ${LIMITS.BPS_TOTAL}`);
  }

  // BigInt avoids 53-bit precision loss when multiplying large kobo amounts by basis points before flooring.
  const result = (BigInt(amount) * BigInt(basisPoints)) / BigInt(LIMITS.BPS_TOTAL);
  if (result > MAX_SAFE_BIGINT) {
    throw new RangeError('percentOf result exceeded MAX_SAFE_INTEGER');
  }
  return Number(result);
}

export function formatNGN(kobo) {
  if (typeof kobo !== 'number' || !Number.isSafeInteger(kobo)) {
    throw new RangeError('kobo must be a safe integer');
  }
  const sign = kobo < 0 ? '-' : '';
  const abs = BigInt(Math.abs(kobo));
  const naira = abs / 100n;
  const minor = abs % 100n;
  const formattedNaira = new Intl.NumberFormat('en-NG').format(naira);
  return `${sign}NGN ${formattedNaira}.${minor.toString().padStart(2, '0')}`;
}
