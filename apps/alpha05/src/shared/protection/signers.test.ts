import { decodeFunctionData, encodeEventTopics, encodeAbiParameters, getAddress, type Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { VaultProtectionABI } from '@vaipakam/contracts/abis';
import { PROTECTED } from './safety';
import { measureSigner, removalState, signerBlockers, signerCall, type SignerFacts, type SignerMode, type SignerReview } from './signers';

type Hex = `0x${string}`;
const ME = '0x00000000000000000000000000000000000000e1' as Hex;
const SIGNER = '0x00000000000000000000000000000000000000a5' as Hex;
const OTHER = '0x00000000000000000000000000000000000000a6' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const VAULT = '0x00000000000000000000000000000000000000f1' as Hex;
const DAY = 86_400;
const NOW = 1_800_000_000;

const copy = {
  text: (k: string) => k,
  format: (k: string, v: Record<string, string>) => `${k}:${JSON.stringify(v)}`,
};

const ON: SignerMode = {
  enabled: true,
  locked: false,
  retired: false,
  requireCosign: false,
  pendingCosignOffAt: 0,
  delaySeconds: 2 * DAY,
  cooldownUntil: 0,
  controller: '0x0000000000000000000000000000000000000000',
};

function facts(over: Partial<SignerFacts> = {}): SignerFacts {
  return { account: ME, vault: VAULT, mode: ON, signers: [], pending: [], paused: false, chainNow: NOW, readAt: Date.now(), ...over };
}

function review(action: SignerReview['action'], over: Partial<SignerFacts> = {}, signer: Hex = SIGNER): SignerReview {
  return { identity: 'me', action, signer, facts: facts(over), dryRun: null, readAt: Date.now() };
}

const active = (removeAt = 0, signer: Hex = SIGNER) => ({ signer, removeAt, lapsesAt: removeAt === 0 ? 0 : removeAt + 2 * DAY });
const asked = (maturesAt: number, accepted: boolean) => ({ signer: SIGNER, maturesAt, lapsesAt: maturesAt + 2 * DAY, accepted });
/** What the vault reports for a request that was not applied in time. */
const LAPSED = { signer: SIGNER, maturesAt: 0, lapsesAt: 0, accepted: false };

const first = (r: SignerReview) => signerBlockers(r, copy)[0] ?? null;

describe('removalState', () => {
  it('waits, can be carried out until its last date, then reads as not asked', () => {
    const p = { signer: SIGNER, removeAt: NOW, lapsesAt: NOW + DAY };
    expect([NOW - 1, NOW, NOW + DAY, NOW + DAY + 1].map((at) => removalState(p, at))).toEqual(['waiting', 'ready', 'ready', null]);
    expect(removalState(p, null)).toBe('unknown');
    expect(removalState(active(), NOW)).toBeNull();
  });
});

describe('signerCall', () => {
  // #3379 B2: a signer change is a VaultProtection write sent to the vault,
  // authorized by the wallet that sends it; the co-sign switch is the Diamond's.
  const inner = (action: Parameters<typeof signerCall>[0], sender: Hex = ME) => {
    const call = signerCall(action, ME, SIGNER, sender, VAULT, DIAMOND)!;
    expect(call).toMatchObject({ address: VAULT, functionName: 'protect' });
    return decodeFunctionData({ abi: VaultProtectionABI as Abi, data: call.args[0] as Hex });
  };
  const s = getAddress(SIGNER);
  it('names the vault write and its action code for each signer change', () => {
    expect(inner('add')).toMatchObject({ functionName: 'signerChange', args: [1, s, { key: getAddress(ME) }] });
    expect(inner('accept', SIGNER)).toMatchObject({ functionName: 'signerChange', args: [2, s, { key: s }] });
    expect(inner('remove')).toMatchObject({ functionName: 'signerChange', args: [3, s, { key: getAddress(ME) }] });
    expect(inner('cancelAdd')).toMatchObject({ functionName: 'signerChange', args: [4, s, { key: getAddress(ME) }] });
    expect(inner('cancelRemove')).toMatchObject({ functionName: 'signerChange', args: [4, s, { key: getAddress(ME) }] });
    expect(inner('applyAdd')).toMatchObject({ functionName: 'applyChange', args: [7, s, { key: getAddress(ME) }] });
    expect(inner('applyRemove')).toMatchObject({ functionName: 'applyChange', args: [8, s, { key: getAddress(ME) }] });
  });
  it('keeps the co-sign switch on the Diamond, and has no vault write without a vault', () => {
    expect(signerCall('cosignOn', ME, ME, ME, VAULT, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'setRequireCosign', args: [ME, true] });
    expect(signerCall('cosignOff', ME, ME, ME, null, DIAMOND)).toMatchObject({ functionName: 'setRequireCosign', args: [ME, false] });
    expect(signerCall('add', ME, SIGNER, ME, null, DIAMOND)).toBeNull();
  });
});

describe('signerBlockers', () => {
  it('lets a saved wallet be asked, and refuses itself, a signer, a waiting request and a full account', () => {
    expect(first(review('add'))).toBeNull();
    expect(first(review('add', {}, ME))).toBe('signer.isSelf');
    expect(first(review('add', { signers: [active(0)] }))).toBe('signer.alreadySigner');
    expect(first(review('add', { pending: [asked(NOW + DAY, false)] }))).toMatch(/^signer.alreadyWaiting/);
    // A lapsed request can be asked again at once, and has nothing to cancel or accept.
    expect(first(review('add', { pending: [LAPSED] }))).toBeNull();
    expect(first(review('cancelAdd', { pending: [LAPSED] }))).toBe('signer.expired');
    expect(first(review('accept', { pending: [LAPSED] }))).toBe('signer.expired');
    const five = Array.from({ length: 5 }, (_, i) => active(0, `0x${String(i + 1).padStart(40, '0')}` as Hex));
    expect(first(review('add', { signers: five }))).toMatch(/^signer.full/);
  });

  it('closes loosening changes while locked, in a cool-down and during a pause, but keeps cancelling open', () => {
    expect(first(review('add', { mode: { ...ON, locked: true } }))).toBe('signer.locked');
    expect(first(review('remove', { signers: [active(0)], mode: { ...ON, cooldownUntil: NOW + DAY } }))).toMatch(/^safety.cooldown/);
    expect(first(review('applyAdd', { pending: [asked(NOW - DAY, true)], mode: { ...ON, locked: true } }))).toBe('signer.locked');
    expect(first(review('applyRemove', { signers: [active(NOW - DAY)], mode: { ...ON, cooldownUntil: NOW + DAY } }))).toMatch(/^safety.cooldown/);
    // The original wallet applies nothing for an account it no longer manages.
    expect(first(review('applyAdd', { pending: [asked(NOW - DAY, true)], mode: { ...ON, retired: true } }))).toBe('safety.retired');
    expect(first(review('add', { paused: true }))).toBe('signer.paused');
    expect(first(review('cancelAdd', { paused: true, pending: [asked(NOW, false)] }))).toBeNull();
    // Accepting, and asking for a co-sign on every release, loosen nothing.
    expect(first(review('accept', { paused: true, pending: [asked(NOW, false)] }))).toBeNull();
    expect(first(review('cosignOn', { paused: true }))).not.toBe('signer.paused');
    expect(first(review('cosignOff', { paused: true }))).toBe('signer.paused');
  });

  it('makes a wallet a signer only after its wait, within the window, once it accepted', () => {
    const p = (maturesAt: number, accepted: boolean) => ({ pending: [asked(maturesAt, accepted)] });
    expect(first(review('applyAdd', p(NOW + DAY, true)))).toMatch(/^signer.notYet/);
    expect(first(review('applyAdd', p(NOW - DAY, false)))).toBe('signer.notAccepted');
    expect(first(review('applyAdd', { pending: [LAPSED] }))).toBe('signer.expired');
    expect(first(review('applyAdd', p(NOW - DAY, true)))).toBeNull();
  });

  it('lets only the asked wallet accept, once', () => {
    expect(first(review('accept', { pending: [] }))).toBe('signer.notNominated');
    expect(first(review('accept', { pending: [asked(NOW + DAY, true)] }))).toBe('signer.alreadyAccepted');
    expect(first(review('accept', { pending: [asked(NOW + DAY, false)] }))).toBeNull();
  });

  it('removes a signer only after its own wait', () => {
    expect(first(review('remove', { signers: [active(0, OTHER)] }))).toBe('signer.notSigner');
    expect(first(review('remove', { signers: [active(NOW + DAY)] }))).toMatch(/^signer.alreadyRemoving/);
    expect(first(review('applyRemove', { signers: [active(NOW + DAY)] }))).toMatch(/^signer.removeNotYet/);
    expect(first(review('applyRemove', { signers: [active(NOW - 1)] }))).toBeNull();
    // Not carried out in time: it stays a signer, and its removal can be asked again.
    const late = { signers: [active(NOW - 3 * DAY)] };
    expect(first(review('remove', late))).toBeNull();
    expect(first(review('applyRemove', late))).toBe('signer.notRemoving');
    expect(first(review('cancelRemove', { signers: [active(0)] }))).toBe('signer.notRemoving');
  });

  it('requires a co-sign only with a signer, and switches it off only once', () => {
    expect(first(review('cosignOn', {}, ME))).toBe('signer.cosignNeedsSigner');
    expect(first(review('cosignOn', { signers: [active(0)] }, ME))).toBeNull();
    expect(first(review('cosignOff', {}, ME))).toBe('signer.cosignAlreadyOff');
    expect(first(review('cosignOff', { mode: { ...ON, requireCosign: true, pendingCosignOffAt: NOW + DAY } }, ME))).toMatch(/^signer.cosignOffAsked/);
    // Asking again to require it while a switch-off waits keeps it on.
    expect(
      first(review('cosignOn', { signers: [active(0)], mode: { ...ON, requireCosign: true, pendingCosignOffAt: NOW + DAY } }, ME)),
    ).toBeNull();
  });

  it('refuses everything when protected mode is off or the feature is absent', () => {
    expect(first(review('add', { mode: { ...ON, enabled: false } }))).toBe('signer.modeOff');
    expect(first(review('add', { mode: 'absent' }))).toBe('safety.unavailable');
  });

  it('keeps a retired account’s nominee able to accept, and its original wallet from managing', () => {
    const retired = { mode: { ...ON, retired: true }, pending: [asked(NOW + DAY, false)] };
    expect(first(review('accept', retired))).toBeNull();
    expect(first(review('add', { mode: { ...ON, retired: true } }, OTHER))).toBe('safety.retired');
  });
});

describe('measureSigner', () => {
  const diamondLog = (eventName: string, args: Record<string, unknown>, data: Hex = '0x'): Log =>
    ({ address: DIAMOND, topics: encodeEventTopics({ abi: PROTECTED, eventName, args } as never), data }) as unknown as Log;
  const vaultLog = (eventName: string, args: Record<string, unknown>, data: Hex = '0x'): Log =>
    ({ address: VAULT, topics: encodeEventTopics({ abi: VaultProtectionABI as Abi, eventName, args: { account: ME, ...args } } as never), data }) as unknown as Log;

  it('reads what the vault recorded for this signer', () => {
    const at = BigInt(NOW + DAY);
    const asked = vaultLog('SignerAddRequested', { signer: SIGNER }, encodeAbiParameters([{ type: 'uint64' }, { type: 'address' }], [at, ME]));
    expect(measureSigner(review('add'), [asked], DIAMOND, copy)[0]).toMatchObject({ status: 'done' });
    const elsewhere = vaultLog('SignerAddRequested', { signer: OTHER }, encodeAbiParameters([{ type: 'uint64' }, { type: 'address' }], [at, ME]));
    expect(measureSigner(review('add'), [elsewhere], DIAMOND, copy)[0]).toMatchObject({ status: 'unknown' });
  });

  it('states the co-sign ended when the last signer leaves, from the rule, before the platform clears its flag', () => {
    const removed = vaultLog('SignerRemoved', { signer: SIGNER });
    const last = review('applyRemove', { mode: { ...ON, requireCosign: true }, signers: [active(NOW)] });
    expect(measureSigner(last, [removed], DIAMOND, copy).map((l) => l.label)).toContain('signer.legCosignOff');
    const notLast = review('applyRemove', { mode: { ...ON, requireCosign: true }, signers: [active(NOW), active(0, OTHER)] });
    expect(measureSigner(notLast, [removed], DIAMOND, copy).map((l) => l.label)).not.toContain('signer.legCosignOff');
  });

  it('states that removing the last signer also stopped the co-sign', () => {
    const removed = vaultLog('SignerRemoved', { signer: SIGNER });
    const off = diamondLog('CosignRequirementSet', { account: ME }, encodeAbiParameters([{ type: 'bool' }], [false]));
    expect(measureSigner(review('applyRemove'), [removed, off], DIAMOND, copy).map((l) => l.label)).toEqual([
      `signer.legRemoved:${JSON.stringify({ signer: SIGNER })}`,
      'signer.legCosignOff',
    ]);
  });
});
