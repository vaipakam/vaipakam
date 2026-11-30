/**
 * #4103 — the activity statement's mapping table must take a decision on
 * every event that can move a user's money: every event filed under a loan
 * (the shared reference rule, `@vaipakam/lib/activityRefs`), every event
 * naming a loan in its payload, and every event the contracts tag as a loan
 * mutation, a claim mutation or a reward claim, and every event a wallet's
 * statement loads by wallet (its actor or a listed party). Each one is a row rule or
 * listed as left out with its reason, never both, and neither table names
 * an event the compiled ABI no longer has.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { refScopedKinds } from '@vaipakam/lib/activityRefs';
import { participantKinds } from '@vaipakam/lib/activityParticipants';
import { actorAttributedKinds } from '@vaipakam/lib/activityActor';
import { LEFT_OUT, MAPPED_EVENTS, ROW_RULES } from '../src/statement/rowTable';
import { POSITION_NFT_EVENTS } from '../src/positionNft';

const CONTRACTS_SRC = join(__dirname, '../../../contracts/src');
const TAGGED = new Set(['state-change/loan-mutation', 'state-change/claim-mutation', 'state-change/reward-claim']);

function walkSol(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) out.push(...walkSol(p));
    else if (entry.endsWith('.sol')) out.push(p);
  }
  return out;
}

/** Events the contracts tag with one of the money-moving categories (same pattern as check-event-coverage.mjs). */
function taggedEvents(): Set<string> {
  const re = /@custom:event-category\s+(state-change\/[a-z-]+)[\s\S]*?\n\s*event\s+([A-Za-z0-9_]+)\s*\(/g;
  const out = new Set<string>();
  for (const file of walkSol(CONTRACTS_SRC)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(re)) if (TAGGED.has(m[1]!)) out.add(m[2]!);
  }
  return out;
}

const abiEvents = (DIAMOND_ABI_VIEM as readonly { type: string; name?: string; inputs?: readonly { name?: string }[] }[]).filter(
  (e) => e.type === 'event',
);
// The position token's own ERC-721 events, which the indexer decodes beside
// the Diamond's and files under wallets.
const ABI_NAMES = new Set([...abiEvents.map((e) => e.name!), ...POSITION_NFT_EVENTS.map((e) => e.name)]);
const LOAN_REF = /loanid/i;

/** Every event the statement must decide on. */
function eventsRequiringDecision(): Set<string> {
  const out = new Set<string>();
  // Filed under a loan by the shared rule (offer-only kinds included: an
  // offer's events are decided on too, and cost nothing to list).
  const scoped = refScopedKinds();
  for (const e of abiEvents) {
    const namesLoan = (e.inputs ?? []).some((i) => LOAN_REF.test(i.name ?? '') && !/loanIds$/.test(i.name ?? ''));
    if (namesLoan) out.add(e.name!);
  }
  for (const n of scoped) {
    const e = abiEvents.find((x) => x.name === n);
    if (e && (e.inputs ?? []).some((i) => LOAN_REF.test(i.name ?? ''))) out.add(n);
  }
  for (const n of taggedEvents()) out.add(n);
  // Every event a wallet's statement can load: filed under a wallet as its
  // actor or naming it as a party. The route reads these by wallet, so each
  // one is a row or a stated reason it is not, never silently dropped.
  for (const n of participantKinds()) out.add(n);
  for (const n of actorAttributedKinds()) out.add(n);
  return out;
}

describe('statement row table coverage', () => {
  it('decides on every loan, claim and reward event', () => {
    const missing = [...eventsRequiringDecision()].filter((n) => !MAPPED_EVENTS.has(n) && !(n in LEFT_OUT)).sort();
    expect(missing).toEqual([]);
  });

  it('never both maps and leaves out an event', () => {
    expect([...MAPPED_EVENTS].filter((n) => n in LEFT_OUT)).toEqual([]);
  });

  it('names only events the compiled ABI has', () => {
    const stale = [...MAPPED_EVENTS, ...Object.keys(LEFT_OUT)].filter((n) => !ABI_NAMES.has(n)).sort();
    expect(stale).toEqual([]);
  });

  it('reads only fields the event declares', () => {
    const problems: string[] = [];
    const fieldsOf = (name: string) => new Set((abiEvents.find((e) => e.name === name)?.inputs ?? []).map((i) => i.name));
    const refs = (x: unknown): string[] => {
      if (!x || typeof x !== 'object') return [];
      const o = x as Record<string, unknown>;
      if (typeof o.arg === 'string') return [o.arg];
      if (Array.isArray(o.sum)) return o.sum as string[];
      if (o.diff && typeof o.diff === 'object') {
        const d = o.diff as { from: string; less: string | string[] };
        return [d.from, ...(Array.isArray(d.less) ? d.less : [d.less])];
      }
      return [];
    };
    for (const r of ROW_RULES) {
      const fields = fieldsOf(r.event);
      const used = [
        ...refs(r.amount),
        ...refs(r.asset),
        ...refs(r.counter?.asset),
        ...refs(r.counter?.amount),
        ...r.legs.flatMap((l) => [...refs(l.party), ...refs(l.fee)]),
      ];
      for (const f of used) if (!fields.has(f)) problems.push(`${r.id}: ${f}`);
    }
    expect(problems).toEqual([]);
  });

  it('gives every rule a unique id', () => {
    const ids = ROW_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});
