import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ALLOCATION_TYPES,
  DESTINATION_TYPES,
  EXECUTION_ITEM_STATUSES,
  SKIP_REASONS,
  SPLIT_RULE_STATUSES
} from '../../config/constants.js';
import { plan } from '../../services/splitEngine.js';

const VERIFIED_LIMITS = {
  perTransferKobo: 50_000_000,
  dailyKobo: 200_000_000
};

describe('Phase 5: Pure splitEngine & architecture dependency rules', () => {
  const tableCases = [
    {
      name: 'Brief canonical example: 600,000 NGN with 10% + 100k + 50k + 200k',
      input: {
        amount: 60_000_000,
        limits: VERIFIED_LIMITS,
        rules: [
          {
            id: 'r1',
            name: 'Tithe',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b1',
            allocationType: ALLOCATION_TYPES.PERCENTAGE,
            value: 1000,
            priority: 1,
            status: SPLIT_RULE_STATUSES.ACTIVE,
            createdAt: new Date('2026-01-01T00:00:00Z')
          },
          {
            id: 'r2',
            name: 'Mother',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b2',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 10_000_000,
            priority: 2,
            status: SPLIT_RULE_STATUSES.ACTIVE,
            createdAt: new Date('2026-01-01T00:01:00Z')
          },
          {
            id: 'r3',
            name: 'Brother',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b3',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 5_000_000,
            priority: 3,
            status: SPLIT_RULE_STATUSES.ACTIVE,
            createdAt: new Date('2026-01-01T00:02:00Z')
          },
          {
            id: 'r4',
            name: 'Savings',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 20_000_000,
            priority: 4,
            status: SPLIT_RULE_STATUSES.ACTIVE,
            createdAt: new Date('2026-01-01T00:03:00Z')
          }
        ]
      },
      expected: {
        totalAllocated: 41_000_000,
        totalWalletAllocated: 20_000_000,
        totalBeneficiaryAllocated: 21_000_000,
        remainder: 19_000_000,
        statuses: ['PLANNED', 'PLANNED', 'PLANNED', 'PLANNED']
      }
    },
    {
      name: 'Insufficient funds skips large rule and continues to smaller subsequent rule',
      input: {
        amount: 30_000_000,
        limits: VERIFIED_LIMITS,
        rules: [
          {
            id: 'r1',
            name: 'Rent',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 20_000_000,
            priority: 1,
            status: SPLIT_RULE_STATUSES.ACTIVE
          },
          {
            id: 'r2',
            name: 'Too Big',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w2',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 15_000_000,
            priority: 2,
            status: SPLIT_RULE_STATUSES.ACTIVE
          },
          {
            id: 'r3',
            name: 'Data',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 5_000_000,
            priority: 3,
            status: SPLIT_RULE_STATUSES.ACTIVE
          }
        ]
      },
      expected: {
        totalAllocated: 25_000_000,
        totalWalletAllocated: 20_000_000,
        totalBeneficiaryAllocated: 5_000_000,
        remainder: 5_000_000,
        statuses: ['PLANNED', 'SKIPPED', 'PLANNED'],
        reasons: [null, SKIP_REASONS.INSUFFICIENT_FUNDS, null]
      }
    },
    {
      name: 'Equal priority tie-breaks by earlier createdAt, then id',
      input: {
        amount: 10_000_000,
        limits: VERIFIED_LIMITS,
        rules: [
          {
            id: 'r-late',
            name: 'Later',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 7_000_000,
            priority: 1,
            createdAt: '2026-01-02T00:00:00Z'
          },
          {
            id: 'r-early',
            name: 'Earlier',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w2',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 7_000_000,
            priority: 1,
            createdAt: '2026-01-01T00:00:00Z'
          }
        ]
      },
      expected: {
        totalAllocated: 7_000_000,
        remainder: 3_000_000,
        orderIds: ['r-early', 'r-late'],
        statuses: ['PLANNED', 'SKIPPED']
      }
    },
    {
      name: 'Percentage base stays on original amount even after fixed allocations',
      input: {
        amount: 10_000_000,
        limits: VERIFIED_LIMITS,
        rules: [
          {
            id: 'r1',
            name: 'Fixed Half',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 5_000_000,
            priority: 1
          },
          {
            id: 'r2',
            name: 'Percent 25%',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w2',
            allocationType: ALLOCATION_TYPES.PERCENTAGE,
            value: 2500,
            priority: 2
          }
        ]
      },
      expected: {
        totalAllocated: 7_500_000,
        remainder: 2_500_000,
        statuses: ['PLANNED', 'PLANNED']
      }
    },
    {
      name: 'Rounding dust floors and stays in remainder (33.33% x 3 on 100 kobo)',
      input: {
        amount: 100,
        limits: VERIFIED_LIMITS,
        rules: [
          {
            id: 'r1',
            name: 'Third 1',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.PERCENTAGE,
            value: 3333,
            priority: 1
          },
          {
            id: 'r2',
            name: 'Third 2',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w2',
            allocationType: ALLOCATION_TYPES.PERCENTAGE,
            value: 3333,
            priority: 2
          },
          {
            id: 'r3',
            name: 'Third 3',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w3',
            allocationType: ALLOCATION_TYPES.PERCENTAGE,
            value: 3333,
            priority: 3
          }
        ]
      },
      expected: {
        totalAllocated: 99,
        remainder: 1,
        statuses: ['PLANNED', 'PLANNED', 'PLANNED']
      }
    },
    {
      name: 'Tier per-transfer and daily limits skip beneficiary payouts with LIMIT_EXCEEDED',
      input: {
        amount: 100_000_000,
        limits: { perTransferKobo: 20_000_000, dailyKobo: 30_000_000 },
        recentOutflow: 15_000_000,
        rules: [
          {
            id: 'r1',
            name: 'Over per-transfer cap',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 25_000_000,
            priority: 1
          },
          {
            id: 'r2',
            name: 'Fits both caps (15m + 10m <= 30m)',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b2',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 10_000_000,
            priority: 2
          },
          {
            id: 'r3',
            name: 'Exceeds remaining daily cap (25m + 10m > 30m)',
            destinationType: DESTINATION_TYPES.BENEFICIARY,
            destinationId: 'b3',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 10_000_000,
            priority: 3
          },
          {
            id: 'r4',
            name: 'Internal wallet unaffected by payout cap',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 40_000_000,
            priority: 4
          }
        ]
      },
      expected: {
        totalAllocated: 50_000_000,
        totalBeneficiaryAllocated: 10_000_000,
        totalWalletAllocated: 40_000_000,
        remainder: 50_000_000,
        statuses: ['SKIPPED', 'PLANNED', 'SKIPPED', 'PLANNED'],
        reasons: [SKIP_REASONS.LIMIT_EXCEEDED, null, SKIP_REASONS.LIMIT_EXCEEDED, null]
      }
    },
    {
      name: 'Zero rules keeps full amount as remainder',
      input: {
        amount: 50_000_000,
        limits: VERIFIED_LIMITS,
        rules: []
      },
      expected: {
        totalAllocated: 0,
        remainder: 50_000_000,
        statuses: []
      }
    },
    {
      name: 'Unverified tier (0 caps), inactive destination, and paused rules handled cleanly',
      input: {
        amount: 10_000_000,
        limits: { perTransferKobo: 0, dailyKobo: 0 },
        rules: [
          {
            id: 'r1',
            name: 'Draft ignored',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 1_000_000,
            priority: 1,
            status: SPLIT_RULE_STATUSES.DRAFT
          },
          {
            id: 'r2',
            name: 'Inactive destination',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w2',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 1_000_000,
            priority: 2,
            status: SPLIT_RULE_STATUSES.ACTIVE,
            destinationActive: false
          },
          {
            id: 'r3',
            name: 'Blocked by unverified cap',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w3',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 1_000_000,
            priority: 3,
            status: SPLIT_RULE_STATUSES.ACTIVE
          }
        ]
      },
      expected: {
        totalAllocated: 0,
        remainder: 10_000_000,
        statuses: ['SKIPPED', 'SKIPPED'],
        reasons: [SKIP_REASONS.DESTINATION_INACTIVE, SKIP_REASONS.LIMIT_EXCEEDED]
      }
    },
    {
      name: 'Defaults omitted parameters and tie-breaks using _id when createdAt is missing',
      input: {
        amount: 5_000_000,
        rules: [
          {
            _id: 'rule-b',
            name: 'Second by ID',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w2',
            destinationName: 'Vault B',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 3_000_000,
            priority: 1
          },
          {
            _id: 'rule-a',
            name: 'First by ID',
            destinationType: DESTINATION_TYPES.WALLET,
            destinationId: 'w1',
            destinationName: 'Vault A',
            allocationType: ALLOCATION_TYPES.FIXED,
            value: 3_000_000,
            priority: 1
          }
        ]
      },
      expected: {
        totalAllocated: 3_000_000,
        remainder: 2_000_000,
        orderIds: ['rule-a', 'rule-b'],
        statuses: ['PLANNED', 'SKIPPED'],
        reasons: [null, SKIP_REASONS.INSUFFICIENT_FUNDS]
      }
    }
  ];

  for (const tc of tableCases) {
    it(tc.name, () => {
      const result = plan(tc.input);
      assert.equal(result.totalAllocated, tc.expected.totalAllocated);
      assert.equal(result.remainder, tc.expected.remainder);
      assert.equal(result.totalAllocated + result.remainder, tc.input.amount);
      if (tc.expected.totalWalletAllocated !== undefined) {
        assert.equal(result.totalWalletAllocated, tc.expected.totalWalletAllocated);
      }
      if (tc.expected.totalBeneficiaryAllocated !== undefined) {
        assert.equal(result.totalBeneficiaryAllocated, tc.expected.totalBeneficiaryAllocated);
      }
      assert.deepEqual(
        result.items.map((item) => item.status),
        tc.expected.statuses
      );
      if (tc.expected.reasons) {
        assert.deepEqual(
          result.items.map((item) => item.reason),
          tc.expected.reasons
        );
      }
      if (tc.expected.orderIds) {
        assert.deepEqual(
          result.items.map((item) => item.ruleId),
          tc.expected.orderIds
        );
      }
    });
  }

  it('satisfies allocated + remainder === amount across 200 deterministic property cases', () => {
    let seed = 1337;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let i = 0; i < 200; i += 1) {
      const amount = Math.floor(nextRand() * 100_000_000);
      const ruleCount = Math.floor(nextRand() * 8);
      const rules = [];
      let remainingBps = 10000;

      for (let r = 0; r < ruleCount; r += 1) {
        const isPct = nextRand() > 0.5 && remainingBps > 0;
        let value;
        if (isPct) {
          value = Math.max(1, Math.min(remainingBps, Math.floor(nextRand() * 4000) + 1));
          remainingBps -= value;
        } else {
          value = Math.floor(nextRand() * 40_000_000) + 1;
        }

        rules.push({
          id: `prop-${i}-${r}`,
          name: `Rule ${r}`,
          destinationType: nextRand() > 0.5 ? DESTINATION_TYPES.WALLET : DESTINATION_TYPES.BENEFICIARY,
          destinationId: `dest-${r}`,
          allocationType: isPct ? ALLOCATION_TYPES.PERCENTAGE : ALLOCATION_TYPES.FIXED,
          value,
          priority: Math.floor(nextRand() * 10) + 1,
          status: SPLIT_RULE_STATUSES.ACTIVE,
          createdAt: new Date(1700000000000 + r * 1000)
        });
      }

      const result = plan({
        amount,
        rules,
        limits: VERIFIED_LIMITS,
        recentOutflow: Math.floor(nextRand() * 50_000_000)
      });

      assert.equal(result.totalAllocated + result.remainder, amount);
      assert.ok(result.totalAllocated >= 0);
      assert.ok(result.remainder >= 0);
      for (const item of result.items) {
        if (item.status === EXECUTION_ITEM_STATUSES.PLANNED) {
          assert.equal(item.allocated, item.requested);
        } else {
          assert.equal(item.allocated, 0);
        }
      }
    }
  });

  it('handles plan({ amount }) with all optional parameters omitted', () => {
    const result = plan({ amount: 1_000_000 });
    assert.deepEqual(result, {
      items: [],
      totalAllocated: 0,
      totalWalletAllocated: 0,
      totalBeneficiaryAllocated: 0,
      remainder: 1_000_000
    });
  });

  it('enforces architecture dependency rules on splitEngine.js and ledger.js', () => {
    const engineSource = fs.readFileSync(
      path.resolve(process.cwd(), 'services/splitEngine.js'),
      'utf8'
    );
    const engineImports = [...engineSource.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.deepEqual(engineImports.sort(), ['../config/constants.js', '../utils/money.js']);

    const ledgerSource = fs.readFileSync(
      path.resolve(process.cwd(), 'services/ledger.js'),
      'utf8'
    );
    const ledgerImports = [...ledgerSource.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
    assert.equal(
      ledgerImports.some((imp) => imp.includes('providers/')),
      false
    );
  });
});
