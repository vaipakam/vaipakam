import { describe, expect, it } from 'vitest';
import type { Abi, AbiEvent, AbiParameter } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { VAULT_PROTECT_EVENTS_ABI } from './protectedAccountView';
import { POSITION_NFT_INDEXED_EVENTS } from './positionNft.mjs';
import { activityActor, actorAttributedKinds } from './activityActor';
import {
  EXEMPT_GROUPS,
  PARTICIPANT_RULE_FOR_TEST,
  activityParticipants,
  participantKinds,
} from './activityParticipants';

const { PARTIES, NOT_A_PARTY, LOCAL_NOT_A_PARTY, EXEMPT } = PARTICIPANT_RULE_FOR_TEST;

const A = '0xAbCdEf0000000000000000000000000000000001';
const B = '0x00000000000000000000000000000000000000b2';
const ZERO = '0x0000000000000000000000000000000000000000';

type Param = AbiParameter & { components?: readonly Param[] };

const isAddress = (p: Param) => p.type === 'address' || p.type === 'address[]';
const tupleHasAddress = (p: Param): boolean =>
  Array.isArray(p.components) && p.components.some((c) => isAddress(c) || tupleHasAddress(c));

/**
 * Every event the indexer decodes that carries an address, by name: the
 * generated Diamond ABI's plus the position-NFT events it decodes outside it
 * (`POSITION_NFT_INDEXED_EVENTS`, #3318 Codex r3). The rule is keyed by
 * name, so an overloaded name (two definitions) is checked as the union of
 * its definitions' inputs: every address any of them carries is classified.
 */
const EVENTS: Map<string, readonly Param[]> = (() => {
  const out = new Map<string, Param[]>();
  // Plus the events a protected account's vault emits, which the indexer
  // reads by topic and writes to the same ledger (vaultEventScan.ts).
  for (const item of [
    ...(DIAMOND_ABI_VIEM as Abi),
    ...(POSITION_NFT_INDEXED_EVENTS as Abi),
    ...VAULT_PROTECT_EVENTS_ABI,
  ]) {
    if (item.type !== 'event') continue;
    const inputs = (item as AbiEvent).inputs as readonly Param[];
    const merged = out.get(item.name) ?? [];
    for (const p of inputs) {
      if (!merged.some((m) => m.name === p.name && m.type === p.type)) merged.push(p);
    }
    out.set(item.name, merged);
  }
  for (const [name, inputs] of out) {
    if (!inputs.some((i) => isAddress(i) || tupleHasAddress(i))) out.delete(name);
  }
  return out;
})();

/** The input the actor rule reads, found by giving each address its own value. */
function actorInput(kind: string, inputs: readonly Param[]): string | null {
  const args: Record<string, unknown> = {};
  const byValue = new Map<string, string>();
  inputs.forEach((p, i) => {
    if (p.type !== 'address' || !p.name) return;
    const v = `0x${(i + 1).toString(16).padStart(40, '0')}`;
    args[p.name] = v;
    byValue.set(v, p.name);
  });
  const actor = activityActor(kind, args);
  return actor ? (byValue.get(actor) ?? null) : null;
}

describe('activityParticipants — the rule', () => {
  it('names the actor and the listed parties, lower-cased and once each', () => {
    expect(activityParticipants('LoanInitiated', { borrower: A, lender: B })).toEqual([
      A.toLowerCase(),
      B,
    ]);
    expect(activityParticipants('Transfer', { from: A, to: A })).toEqual([A.toLowerCase()]);
  });

  it('drops the zero address (a mint has no sender, a cleared exclusion no owner)', () => {
    expect(activityParticipants('Transfer', { from: ZERO, to: A })).toEqual([A.toLowerCase()]);
    expect(activityParticipants('TierExclusionUpdated', { vaultOwner: ZERO })).toEqual([]);
  });

  it('names nobody for an exempt or unknown kind, whatever its args hold', () => {
    expect(activityParticipants('RoleGranted', { account: A, sender: A })).toEqual([]);
    expect(activityParticipants('ZeroExProxySet', { newProxy: A })).toEqual([]);
    expect(activityParticipants('NoSuchEvent', { user: A })).toEqual([]);
  });

  it('never names an authorized or configured address', () => {
    expect(activityParticipants('KeeperActionsUpdated', { user: A, keeper: B })).toEqual([
      A.toLowerCase(),
    ]);
  });

  it("names the opting-in wallet on a risk-access choice (#2707)", () => {
    // RiskAccessFacet names the account `vault`; it is the wallet itself.
    for (const kind of [
      'IlliquidPairConsentSet',
      'MidTierPairAckSet',
      'RiskStrictModeSet',
      'VaultRiskTierSet',
    ]) {
      expect(activityParticipants(kind, { vault: A })).toEqual([A.toLowerCase()]);
    }
    // An admin exempting an account is not that account's activity.
    expect(activityParticipants('ProtocolManagedVaultSet', { vault: A })).toEqual([]);
    // A vault CONTRACT is never a party: the lot pull's borrower is.
    expect(
      activityParticipants('SwapToRepayIntentLotPulled', { borrower: A, vault: B }),
    ).not.toContain(B);
  });

  it("files a vault-emitted event under its account, never under whoever acted on it", () => {
    expect(activityParticipants('VaultLocked', { account: A, by: B })).toEqual([A.toLowerCase()]);
    expect(activityParticipants('SignerAddRequested', { account: A, signer: B, by: B })).toEqual([A.toLowerCase()]);
    // A wallet that takes the account is a party.
    expect(activityParticipants('ReplacementProposed', { account: A, nominee: B, by: A })).toEqual([A.toLowerCase(), B]);
    expect(activityParticipants('RecoveryClaimRequested', { account: A, recovery: B })).toEqual([A.toLowerCase(), B]);
    // A retired signing nonce is the vault's own bookkeeping.
    expect(activityParticipants('NonceBurned', { account: A, key: B })).toEqual([]);
  });

  it('never reads an Object.prototype member as an entry', () => {
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(activityParticipants(name, { user: A })).toEqual([]);
      expect(participantKinds().has(name)).toBe(false);
    }
  });

  it('admits every actor-attributed kind', () => {
    for (const k of actorAttributedKinds()) expect(participantKinds().has(k)).toBe(true);
  });
});

describe('activityParticipants — every address in the Diamond ABI is classified', () => {
  it('reads a Diamond ABI that carries address-bearing events', () => {
    expect(EVENTS.size).toBeGreaterThan(200);
  });

  it('each event is admitted, exempt, or names only non-party addresses', () => {
    const unclassified: string[] = [];
    for (const [kind, inputs] of EVENTS) {
      if (participantKinds().has(kind) || EXEMPT.has(kind)) continue;
      const local = LOCAL_NOT_A_PARTY.get(kind) ?? {};
      const open = inputs.filter(
        (p) =>
          (isAddress(p) && !(NOT_A_PARTY.has(p.name!) || Object.hasOwn(local, p.name!))) ||
          tupleHasAddress(p),
      );
      if (open.length > 0) unclassified.push(`${kind}(${open.map((p) => p.name).join(', ')})`);
    }
    expect(unclassified, 'name the parties in PARTIES or record the kind in EXEMPT').toEqual([]);
  });

  it("each admitted kind's addresses are its actor's, its parties, or not a party", () => {
    const open: string[] = [];
    for (const kind of participantKinds()) {
      const inputs = EVENTS.get(kind);
      if (!inputs) continue; // an actor kind whose actor arg the indexer adds
      const parties = PARTIES.get(kind) ?? [];
      const local = LOCAL_NOT_A_PARTY.get(kind) ?? {};
      const actor = actorInput(kind, inputs);
      for (const p of inputs) {
        if (!isAddress(p)) continue;
        const n = p.name!;
        if (n === actor || parties.includes(n) || NOT_A_PARTY.has(n) || Object.hasOwn(local, n)) continue;
        open.push(`${kind}.${n}`);
      }
    }
    expect(open).toEqual([]);
  });

  it('classifies every definition of an overloaded event name', () => {
    // An overloaded name is checked as the union of its definitions, so every
    // address input of EVERY definition must be in the merged set a
    // first-definition-only read would have missed. Generic on purpose: the
    // overload that motivated this (the retired stuck-token recovery event)
    // is gone, and a named case would stop checking anything.
    const missing: string[] = [];
    for (const item of DIAMOND_ABI_VIEM as Abi) {
      if (item.type !== 'event') continue;
      for (const p of (item as AbiEvent).inputs as readonly Param[]) {
        if (!isAddress(p)) continue;
        if (!EVENTS.get(item.name)?.some((m) => m.name === p.name && m.type === p.type)) {
          missing.push(`${item.name}.${p.name}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it('no actor reads an address the rule classes as never a party', () => {
    // An actor is always a participant, so an actor read from a protocol
    // contract (a sale executor) would put that contract on a wallet's page.
    const bad: string[] = [];
    for (const kind of actorAttributedKinds()) {
      const inputs = EVENTS.get(kind);
      if (!inputs) continue;
      const actor = actorInput(kind, inputs);
      const local = LOCAL_NOT_A_PARTY.get(kind) ?? {};
      if (actor && (NOT_A_PARTY.has(actor) || Object.hasOwn(local, actor))) bad.push(`${kind}.${actor}`);
    }
    expect(bad).toEqual([]);
  });

  it('each listed party is a top-level address input of its kind', () => {
    const bad: string[] = [];
    for (const [kind, parties] of PARTIES) {
      const inputs = EVENTS.get(kind);
      for (const n of parties) {
        if (!inputs?.some((p) => p.name === n && p.type === 'address')) bad.push(`${kind}.${n}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('no party repeats the actor, and no name is both a party and not one', () => {
    const bad: string[] = [];
    for (const [kind, parties] of PARTIES) {
      const inputs = EVENTS.get(kind) ?? [];
      const actor = actorInput(kind, inputs);
      const local = LOCAL_NOT_A_PARTY.get(kind) ?? {};
      for (const n of parties) {
        if (n === actor || NOT_A_PARTY.has(n) || Object.hasOwn(local, n)) bad.push(`${kind}.${n}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('an exempt kind is never admitted, and every exemption is needed', () => {
    const bad: string[] = [];
    for (const [kind, group] of EXEMPT) {
      expect(Object.hasOwn(EXEMPT_GROUPS, group)).toBe(true);
      if (participantKinds().has(kind)) bad.push(`${kind}: admitted and exempt`);
      const inputs = EVENTS.get(kind);
      if (!inputs) {
        bad.push(`${kind}: no such address-bearing event`);
        continue;
      }
      const local = LOCAL_NOT_A_PARTY.get(kind) ?? {};
      const needed = inputs.some(
        (p) =>
          (isAddress(p) && !NOT_A_PARTY.has(p.name!) && !Object.hasOwn(local, p.name!)) ||
          tupleHasAddress(p),
      );
      if (!needed) bad.push(`${kind}: every address is already not a party`);
    }
    expect(bad).toEqual([]);
  });

  it('every non-party name and local entry is used', () => {
    const used = new Set<string>();
    for (const inputs of EVENTS.values()) for (const p of inputs) if (p.name) used.add(p.name);
    expect([...NOT_A_PARTY.keys()].filter((n) => !used.has(n))).toEqual([]);
    const bad: string[] = [];
    for (const [kind, local] of LOCAL_NOT_A_PARTY) {
      const inputs = EVENTS.get(kind) ?? [];
      for (const n of Object.keys(local)) {
        if (!inputs.some((p) => p.name === n && isAddress(p))) bad.push(`${kind}.${n}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('every event with an address inside a tuple was looked at', () => {
    const unread: string[] = [];
    for (const [kind, inputs] of EVENTS) {
      if (!inputs.some(tupleHasAddress)) continue;
      if (!participantKinds().has(kind) && !EXEMPT.has(kind)) unread.push(kind);
    }
    expect(unread).toEqual([]);
  });
});
