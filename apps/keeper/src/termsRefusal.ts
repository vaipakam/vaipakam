// apps/keeper/src/termsRefusal.ts
//
// #3734 — the Terms refusal, as the keeper's fill passes read it.
//
// A wallet that is not current on the Terms takes on no new position: its
// offers and its Auto-lend stop filling, and an extension does not start a new
// term (TermsAcceptanceEnforcementDesign §5.2). The previews the keeper reads
// before it sends answer that as `MatchError.TermsNotAccepted`, and a send
// that reaches the rule reverts `TermsNotAccepted(wallet, version)`.
//
// The keeper records nothing (§6). It skips the fill, names the wallet and
// the version it needs once per run, and passes over that wallet's other
// pairs for the rest of the run, since every one of them would answer the
// same. Only the wallet's own transaction can change that: no keeper, no
// counterparty and no relayer may accept for it.
//
// The preview says THAT a party is not current, not which. The keeper asks
// `LegalFacet.openingBlocker` for one side at a time, so it knows whose
// commitments to pass over; the wallet it names is the one the rule resolved
// (an adapter resolves to its principal).

import type { Address, PublicClient } from 'viem';
import { LegalFacetABI } from '@vaipakam/contracts/abis';

/** `LibOfferMatch.MatchError.TermsNotAccepted` (#3734): a party of the pair is
 *  not current on the Terms. Pinned against the enum by the tests. */
export const MATCH_ERR_TERMS_NOT_ACCEPTED = 27;

/** The contract's refusal when a send reaches the rule. */
export const TERMS_REFUSAL = 'TermsNotAccepted';

/** The errors of the opening rule, for a pass whose own facet ABI does not
 *  declare them (the rule runs behind a self-call to `LegalFacet`). */
export const OPENING_RULE_ERRORS = (LegalFacetABI as readonly { type: string; name?: string }[]).filter(
  (x) => x.type === 'error' && x.name === 'TermsNotAccepted',
);

/** A wallet the rule refused, and the version it needs. */
export interface TermsBlock {
  /** The wallet the rule names (the principal, for an adapter). */
  wallet: Address;
  version: number;
}

/** Which side of a two-party step is not current, as `openingBlocker` says. */
export type TermsSide = { side: 'a' | 'b'; block: TermsBlock } | null;

/**
 * Ask `openingBlocker` about `a`, then `b`, alone: the first one the rule
 * refuses, with the wallet and version it names. Null when both are current
 * (the switch, a reorg or an acceptance landed since the preview) or the read
 * failed; a failure is never read as a refusal.
 */
export async function termsSideOf(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  a: Address,
  b: Address,
): Promise<TermsSide> {
  const ZERO = '0x0000000000000000000000000000000000000000' as Address;
  for (const [side, who] of [['a', a], ['b', b]] as const) {
    let r: readonly [bigint, Address, number];
    try {
      r = (await client.readContract({
        address: diamond,
        abi: LegalFacetABI,
        functionName: 'openingBlocker',
        args: side === 'a' ? [who, ZERO] : [ZERO, who],
      })) as readonly [bigint, Address, number];
    } catch {
      return null;
    }
    const [, wallet, version] = r;
    if (wallet.toLowerCase() !== ZERO) return { side, block: { wallet, version: Number(version) } };
  }
  return null;
}

/** The wording of a send's `TermsNotAccepted(wallet, version)` refusal, from
 *  its decoded arguments; a generic line when they are missing. */
export function termsRefusalWords(args: readonly unknown[] | undefined): string {
  const wallet = typeof args?.[0] === 'string' ? args[0] : null;
  const version = args?.[1];
  const v = typeof version === 'number' || typeof version === 'bigint' ? String(version) : null;
  return wallet !== null && v !== null
    ? `${wallet} has not accepted Terms version ${v}; it waits until that wallet accepts`
    : 'a party has not accepted the Terms in force; it waits until it does';
}

/**
 * The wallets a run found not current, keyed by the address the pass sees
 * (an offer's creator, an intent's owner), so the pass can pass over their
 * other commitments without another preview. One summary line per run names
 * them; a busy book never logs a line per pair.
 */
export class TermsNotCurrent {
  private readonly byKey = new Map<string, TermsBlock>();

  /** Records that `who`'s commitments are refused this run. */
  note(who: Address, block: TermsBlock): void {
    this.byKey.set(who.toLowerCase(), block);
  }

  has(who: Address): boolean {
    return this.byKey.has(who.toLowerCase());
  }

  get size(): number {
    return this.byKey.size;
  }

  /** The run's line, or null when no wallet was refused. Each named wallet is
   *  the one the rule resolved, with the version it needs. */
  summary(): string | null {
    if (this.byKey.size === 0) return null;
    const seen = new Map<string, number>();
    for (const b of this.byKey.values()) seen.set(b.wallet.toLowerCase(), b.version);
    const names = [...seen].map(([w, v]) => `${w} (version ${v})`).join(', ');
    return `not current on the Terms, so their commitments wait until they accept: ${names}`;
  }
}
