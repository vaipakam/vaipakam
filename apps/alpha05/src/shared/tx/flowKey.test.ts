import { describe, expect, it } from 'vitest';
import { giveKey } from '../give/GiveLoan';
import { flowKey, type FlowScope } from './flowKey';
import { sameReview } from './useReviewRefresh';

const A = '0x00000000000000000000000000000000000000aa' as const;
const B = '0x00000000000000000000000000000000000000BB' as const;
const D1 = '0x00000000000000000000000000000000000000d1' as const;
const D2 = '0x00000000000000000000000000000000000000d2' as const;
const at = (chainId: number, diamond: FlowScope['diamond'], account: FlowScope['account']): FlowScope => ({ chainId, diamond, account });

describe('flowKey', () => {
  it('gives one loan number its own key on each network, Diamond and wallet', () => {
    const scopes = [at(84532, D1, A), at(421614, D1, A), at(84532, D1, B), at(421614, D1, B), at(84532, D2, A), at(84532, D1, null)];
    expect(new Set(scopes.map((s) => flowKey('position.repay', s, 7n))).size).toBe(scopes.length);
    expect(flowKey('position.repay', at(84532, D1, A), 7n)).not.toBe(flowKey('position.repay', at(84532, D1, A), 8n));
  });
  it('reads an address the same in either case', () => {
    expect(flowKey('x', at(1, D1, B), 7n)).toBe(flowKey('x', at(1, D1, B.toLowerCase() as typeof A), 7n));
  });
  it('keeps a step sent on one network out of the other network’s loan with the same number', () => {
    expect(giveKey(at(84532, D1, A), 7n)).not.toBe(giveKey(at(421614, D2, A), 7n));
  });
});

describe('sameReview', () => {
  const o = { sameSubject: (a: { id: bigint }, b: { id: bigint }) => a.id === b.id };
  it('is never the same review for another wallet or network', () => {
    expect(sameReview<{ id: bigint; identity?: string }>(o, { id: 7n, identity: '1:a' }, { id: 7n, identity: '1:a' })).toBe(true);
    expect(sameReview<{ id: bigint; identity?: string }>(o, { id: 7n, identity: '1:a' }, { id: 7n, identity: '2:a' })).toBe(false);
  });
});
