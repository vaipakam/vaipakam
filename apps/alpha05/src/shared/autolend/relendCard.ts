/**
 * #3934 — an Auto-lend's "re-lend repayments" setting on its own card: what
 * applies now, whether the lender chose it or it is the protocol's default,
 * the one call that switches it, and whether a review of the switch still
 * says what the chain says.
 *
 * Unset, an Auto-lend with no end date lends again and one with an end date
 * does not (`LibIntentTerms.relendOn`). The card always sends the setting, so
 * what applies after it is the lender's own choice and holds even if the end
 * date changes later.
 */
import type { Abi, PublicClient } from 'viem';
import { LendingBalanceFacetABI } from '@vaipakam/contracts/abis';
import type { CopyKey } from '../copy/useCopy';
import { readPlatformLent, readRelendSetting, relendState, type RelendState } from './preset';

type Hex = `0x${string}`;

const BALANCE = LendingBalanceFacetABI as Abi;

/** The setting as the card states it: the value, and whose it is. */
export function relendCardText(state: RelendState): CopyKey {
  switch (state.kind) {
    case 'vpfi':
      return 'autoLend.relendVpfi';
    case 'unknown':
      return 'autoLend.relendUnknown';
    case 'ready':
      if (state.on) return state.chosen ? 'autoLend.relendCardOnChosen' : 'autoLend.relendCardOnDefault';
      return state.chosen ? 'autoLend.relendCardOffChosen' : 'autoLend.relendCardOffDefault';
  }
}

/** Whether the setting a review was opened on is no longer the one that
 *  applies: the review then says so instead of being sent as it stands. */
export function relendCardMoved(reviewed: RelendState, now: RelendState): boolean {
  if (reviewed.kind !== 'ready' || now.kind !== 'ready') return reviewed.kind !== now.kind;
  return reviewed.on !== now.on || reviewed.chosen !== now.chosen;
}

/** The one call the card sends. It moves no money. */
export function relendCardCall(lending: Hex, collateral: Hex, slot: number, enabled: boolean) {
  return { abi: BALANCE, functionName: 'setRelendReturns' as const, args: [lending, collateral, slot, enabled] as const };
}

/** The setting's state for one of the wallet's Auto-lends. A failed read
 *  throws, so the reader shows it as unread and may ask again. */
export async function readRelendCard(c: PublicClient, diamond: Hex, owner: Hex, lending: Hex, collateral: Hex, slot: number): Promise<RelendState> {
  const [vpfi, setting] = await Promise.all([readPlatformLent(c, diamond, lending), readRelendSetting(c, diamond, owner, lending, collateral, slot)]);
  return relendState(vpfi, setting);
}
