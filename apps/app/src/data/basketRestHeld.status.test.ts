import { describe, expect, it } from 'vitest';
import { borrowerClaimableStatus } from './basketRestHeld';

// Codex #4824 r9 — the app mirrors LibCloseoutFreeze.borrowerClaimableStatus.
describe('borrowerClaimableStatus', () => {
  it('is true on every status the borrower claim runs on', () => {
    for (const s of ['repaid', 'defaulted', 'liquidated', 'internal_matched']) {
      expect(borrowerClaimableStatus(s)).toBe(true);
    }
  });
  it('is false elsewhere', () => {
    for (const s of ['active', 'settled', 'fallback_pending', undefined, null]) {
      expect(borrowerClaimableStatus(s)).toBe(false);
    }
  });
});
