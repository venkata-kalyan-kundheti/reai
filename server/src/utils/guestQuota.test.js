import { describe, it, expect, beforeEach } from 'vitest';
import { consumeGuestQuota, _resetGuestQuotaForTests } from './guestQuota.js';

describe('consumeGuestQuota', () => {
  beforeEach(() => {
    _resetGuestQuotaForTests();
  });

  it('allows requests up to the limit, rejects over limit with retryAfterSec, and recovers after window', () => {
    const t0 = 1_000_000;
    consumeGuestQuota('g1', 'ask', 2, t0);
    consumeGuestQuota('g1', 'ask', 2, t0 + 1000);

    expect(() => consumeGuestQuota('g1', 'ask', 2, t0 + 2000)).toThrow(/wait \d+s/i);
    try {
      consumeGuestQuota('g1', 'ask', 2, t0 + 2000);
    } catch (err) {
      expect(err.status).toBe(429);
      expect(err.code).toBe('RATE_LIMITED');
      expect(err.retryAfterSec).toBeGreaterThan(0);
    }

    // After the 10-minute window passes, quota is available again
    consumeGuestQuota('g1', 'ask', 2, t0 + 10 * 60 * 1000 + 1);
  });

  it('prunes expired buckets when map grows large without breaking active buckets', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < 510; i++) {
      consumeGuestQuota(`old-${i}`, 'ask', 5, t0);
    }
    const later = t0 + 10 * 60 * 1000 + 5000;
    consumeGuestQuota('fresh', 'ask', 2, later);
    consumeGuestQuota('fresh', 'ask', 2, later + 100);
    expect(() => consumeGuestQuota('fresh', 'ask', 2, later + 200)).toThrow(/wait/i);
  });
});
