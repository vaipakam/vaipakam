import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, getAddress, type AbiEvent, type Log } from 'viem';
import { carriesPayoutStep, measurePayoutStep, parsePayoutStep, PAYOUT_STEP_LIFETIME, payoutStep, payoutStepBlockers, payoutStepCall, payoutStepChanged, payoutStepParams, payoutStepReceipt, SAFETY, stepFits, type PayoutStepReview, type SignedPayoutStep } from './payoutStep';
import type { PendingPayout } from './queue';

type Hex = `0x${string}`;
const DIAMOND = getAddress('0x00000000000000000000000000000000000000d1');
const OTHER = getAddress('0x00000000000000000000000000000000000000e2');
const SIGNER = getAddress('0x00000000000000000000000000000000000000a1');
const ACCOUNT = getAddress('0x00000000000000000000000000000000000000a2');
const TO = getAddress('0x00000000000000000000000000000000000000a3');
const TOKEN = getAddress('0x00000000000000000000000000000000000000c0');
const SIG = `0x${'ab'.repeat(65)}` as Hex;
const NOW = 1_800_000_000;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const payout: PendingPayout = { user: ACCOUNT, state: 1, kind: 0, asset: TOKEN, tokenId: 0n, amount: 100n, leastArrives: 98n, recipient: TO, releaseAt: NOW, cosigned: false, needsCosign: true, releaseCancels: false, limit: null };
const at = { chainId: 84532, diamond: DIAMOND, now: NOW, nonce: 5n };
const signed = (action: 'cosign' | 'cancel'): SignedPayoutStep => ({ ...payoutStep(action, 3n, payout, SIGNER, at), signature: SIG });
const query = (s: SignedPayoutStep, over: Record<string, string> = {}) => new URLSearchParams({ ...payoutStepParams(s), ...over });
const review = (step: SignedPayoutStep, over: Partial<PayoutStepReview> = {}): PayoutStepReview => ({
  identity: 'x', subject: 's', readAt: 1, step, row: { id: 3n, code: 'WD-3', payout } as PayoutStepReview['row'], chainNow: NOW, dryRun: null, ...over,
});

describe('the message a signer signs', () => {
  it('names the one payout as it stands, and ends after a day', () => {
    expect(signed('cosign').message).toEqual({ signer: SIGNER, account: ACCOUNT, payoutId: 3n, nonce: 5n, deadline: BigInt(NOW + PAYOUT_STEP_LIFETIME), kind: 0, asset: TOKEN, tokenId: 0n, maxAmount: 100n, recipient: TO });
    expect(signed('cancel').message).toEqual({ signer: SIGNER, account: ACCOUNT, payoutId: 3n, nonce: 5n, deadline: BigInt(NOW + PAYOUT_STEP_LIFETIME) });
  });
});

describe('the link', () => {
  it('carries each message back exactly', () => {
    for (const a of ['cosign', 'cancel'] as const) expect(parsePayoutStep(query(signed(a)))).toEqual(signed(a));
    expect(carriesPayoutStep(new URLSearchParams('a=1'))).toBe(false);
  });
  it('refuses one with a field missing, added, repeated or malformed', () => {
    const s = signed('cosign');
    const short = query(s);
    short.delete('ps_m_recipient');
    const twice = query(s);
    twice.append('ps_m_maxAmount', '999');
    const bad = [short, twice, query(s, { ps_extra: '1' }), query(s, { ps_kind: 'repay' }), query(s, { ps_m_kind: '3' }), query(s, { ps_m_maxAmount: '-1' }), query(s, { ps_m_maxAmount: '0x10' }), query(s, { ps_m_maxAmount: (1n << 256n).toString() }), query(s, { ps_m_asset: '0x12' }), query(s, { ps_sig: '0xabc' }), query(s, { ps_chain: '0' })];
    for (const q of bad) expect(parsePayoutStep(q)).toBeNull();
  });
  it('never chooses the contract: a step for another is refused, and the call goes to this app’s own', () => {
    const foreign = { ...signed('cancel'), diamond: OTHER };
    expect(stepFits(foreign, 84532, DIAMOND)).toBe(false);
    expect(stepFits(signed('cancel'), 1, DIAMOND)).toBe(false);
    expect(stepFits(signed('cancel'), 84532, DIAMOND)).toBe(true);
    expect(payoutStepCall(foreign, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'runSafetyCancelPayout' });
    expect(payoutStepCall(signed('cosign'), DIAMOND).functionName).toBe('runSafetyCosignPayout');
  });
});

describe('sending it', () => {
  it('stops once it has ended or the protocol refuses it', () => {
    const s = signed('cosign');
    expect(payoutStepBlockers(review(s), copy)).toEqual([]);
    expect(payoutStepBlockers(review(s, { chainNow: NOW + PAYOUT_STEP_LIFETIME + 1 }), copy)[0]).toMatch(/^payoutStep.expired/);
    expect(payoutStepBlockers(review(s, { dryRun: 'unread' }), copy)).toEqual(['reviewedStep.dryRunUnread']);
  });
  it('shows the live payout beside the most the signer agreed to', () => {
    const what = (n: bigint) => `${n} T`;
    const live = review(signed('cosign'), { row: { id: 3n, code: 'WD-3', payout: { ...payout, amount: 60n } } as PayoutStepReview['row'] });
    const texts = payoutStepReceipt(live, what, copy).rows.map((r) => (r.value.kind === 'text' ? r.value.text : r.value.kind));
    expect(texts.slice(0, 5)).toEqual([SIGNER, ACCOUNT, '60 T', '100 T', TO]);
    expect(payoutStepChanged(review(signed('cosign')), live, copy)).toBe('queue.changedRow');
  });
  it('is done only when the protocol recorded this signer’s own step', () => {
    const ev = SAFETY.find((e) => e.type === 'event' && e.name === 'SafetyPayoutStepRun') as AbiEvent;
    const log = (over: Record<string, unknown> = {}, address: Hex = DIAMOND): Log => {
      const known: Record<string, unknown> = { signer: SIGNER, payoutId: 3n, nonce: 5n, ...over };
      const args = Object.fromEntries(ev.inputs.map((i) => [i.name!, known[i.name!] ?? (i.type === 'address' ? ACCOUNT : i.type === 'bool' ? false : i.type.startsWith('bytes') ? `0x${'00'.repeat(32)}` : i.type === 'uint8' ? 0 : 0n)]));
      const data = ev.inputs.filter((i) => !i.indexed);
      return { address, topics: encodeEventTopics({ abi: [ev], eventName: ev.name, args } as never), data: encodeAbiParameters(data, data.map((i) => args[i.name!])) } as unknown as Log;
    };
    const status = (l: Log[]) => measurePayoutStep(review(signed('cosign')), l, DIAMOND, copy)[0]!.status;
    expect(status([log()])).toBe('done');
    for (const l of [log({ payoutId: 4n }), log({ nonce: 6n }), log({ signer: OTHER }), log({}, OTHER)]) expect(status([l])).toBe('unknown');
  });
});
