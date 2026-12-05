import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  EXECUTION_ITEM_STATUSES,
  SKIP_REASONS,
  SPLIT_RULE_STATUSES
} from '../config/constants.js';
import { add, assertKobo, assertPositiveKobo, percentOf, sub } from '../utils/money.js';

function createdAtMs(rule) {
  if (!rule.createdAt) {
    return 0;
  }
  return rule.createdAt instanceof Date ? rule.createdAt.getTime() : new Date(rule.createdAt).getTime();
}

/**
 * Responsibility: Purely evaluate prioritized split rules against a confirmed salary payment amount.
 * Inputs: { amount (integer kobo), rules, limits ({ perTransferKobo, dailyKobo }), recentOutflow }.
 * Outputs: { items, totalAllocated, totalWalletAllocated, totalBeneficiaryAllocated, remainder }.
 * Dependencies: config/constants.js, utils/money.js (no DB, no providers, no clock, no randomness).
 */
export function plan({ amount, rules = [], limits = {}, recentOutflow = 0 }) {
  assertKobo(amount, 'amount');
  assertKobo(recentOutflow, 'recentOutflow');

  const perTransferCap = limits.perTransferKobo ?? Number.MAX_SAFE_INTEGER;
  const dailyCap = limits.dailyKobo ?? Number.MAX_SAFE_INTEGER;
  assertKobo(perTransferCap, 'limits.perTransferKobo');
  assertKobo(dailyCap, 'limits.dailyKobo');

  // Sort deterministically: active rules only, priority 1..10 ascending, earlier createdAt breaks ties.
  const orderedRules = [...rules]
    .filter((rule) => !rule.status || rule.status === SPLIT_RULE_STATUSES.ACTIVE)
    .sort((left, right) => {
      if (left.priority !== right.priority) {
        return left.priority - right.priority;
      }
      const timeDiff = createdAtMs(left) - createdAtMs(right);
      if (timeDiff !== 0) {
        return timeDiff;
      }
      return String(left.id ?? left._id).localeCompare(String(right.id ?? right._id));
    });

  let remaining = amount;
  let totalAllocated = 0;
  let totalWalletAllocated = 0;
  let totalBeneficiaryAllocated = 0;
  let projectedDailyOutflow = recentOutflow;

  const items = [];

  for (const rule of orderedRules) {
    const requested =
      rule.allocationType === ALLOCATION_TYPES.PERCENTAGE
        ? percentOf(amount, rule.value)
        : assertPositiveKobo(rule.value, 'rule.value');

    const itemBase = {
      ruleId: String(rule.id ?? rule._id),
      ruleName: rule.name,
      destinationType: rule.destinationType,
      destinationId: String(rule.destinationId),
      destinationName: rule.destinationName ?? null,
      allocationType: rule.allocationType,
      value: rule.value,
      priority: rule.priority,
      requested
    };

    if (rule.destinationActive === false) {
      items.push({
        ...itemBase,
        allocated: 0,
        availableAtEvaluation: remaining,
        status: EXECUTION_ITEM_STATUSES.SKIPPED,
        reason: SKIP_REASONS.DESTINATION_INACTIVE
      });
      continue;
    }

    const isBeneficiary = rule.destinationType === DESTINATION_TYPES.BENEFICIARY;
    const isUnverifiedTier = perTransferCap === 0 && dailyCap === 0;
    const exceedsPerTransfer = requested > perTransferCap;
    const exceedsDaily = add(projectedDailyOutflow, requested) > dailyCap;

    if (isUnverifiedTier || (isBeneficiary && (exceedsPerTransfer || exceedsDaily))) {
      items.push({
        ...itemBase,
        allocated: 0,
        availableAtEvaluation: remaining,
        status: EXECUTION_ITEM_STATUSES.SKIPPED,
        reason: SKIP_REASONS.LIMIT_EXCEEDED
      });
      continue;
    }

    if (requested > remaining) {
      items.push({
        ...itemBase,
        allocated: 0,
        availableAtEvaluation: remaining,
        status: EXECUTION_ITEM_STATUSES.SKIPPED,
        reason: SKIP_REASONS.INSUFFICIENT_FUNDS
      });
      continue;
    }

    remaining = sub(remaining, requested);
    totalAllocated = add(totalAllocated, requested);

    if (isBeneficiary) {
      totalBeneficiaryAllocated = add(totalBeneficiaryAllocated, requested);
      projectedDailyOutflow = add(projectedDailyOutflow, requested);
    } else {
      totalWalletAllocated = add(totalWalletAllocated, requested);
    }

    items.push({
      ...itemBase,
      allocated: requested,
      availableAtEvaluation: add(remaining, requested),
      status: EXECUTION_ITEM_STATUSES.PLANNED,
      reason: null
    });
  }

  return {
    items,
    totalAllocated,
    totalWalletAllocated,
    totalBeneficiaryAllocated,
    remainder: remaining
  };
}
