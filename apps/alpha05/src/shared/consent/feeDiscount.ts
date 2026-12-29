/**
 * RW-07 — the shared fee-discount consent: ONE platform-level flag per
 * network, not per offer or loan. Off, the holding discount is 0 whatever
 * VPFI the vault holds. On, a borrower's loan initiation fee is reduced at
 * acceptance when the lending asset is liquid (in the lending asset, no VPFI
 * moved; an illiquid loan pays the full fee), and a lender's fee on interest
 * is reduced in the loan's own asset at each settlement. No VPFI moves either
 * way.
 * Toggling never broadcasts a tier to other networks.
 */
import type { Abi, PublicClient } from 'viem';
import { VPFIDiscountFacetABI } from '@vaipakam/contracts/abis';
import type { CopyAccess } from '../copy/useCopy';
import type { Receipt } from '../receipt/types';

export const VPFI_DISCOUNT_ABI = VPFIDiscountFacetABI as Abi;
export const SET_CONSENT_SIGNATURE = 'setVPFIDiscountConsent(bool)';

/** `at` pins the read to a block (a measurement); omitted, it reads latest. */
export async function readFeeDiscountConsent(client: PublicClient, diamond: `0x${string}`, account: `0x${string}`, at?: { blockNumber: bigint }): Promise<boolean> {
  return (await client.readContract({ address: diamond, abi: VPFI_DISCOUNT_ABI, functionName: 'getVPFIDiscountConsent', args: [account], ...at })) as boolean;
}

/** What the open review was built from; the receipt renders from this. */
export interface Reviewed {
  target: boolean;
  readAt: number;
}

/** The review's receipt (RB-CONFIDENCE): what turning the flag on or off
 *  changes, how a lender's discount is delivered, and what stays unchanged.
 *  The size of the discount is the tier's at the moment a fee is charged, so
 *  no figure is promised. */
export function consentReceipt(r: Reviewed, chainName: string, copy: Pick<CopyAccess, 'text' | 'format'>): Receipt {
  const { text, format } = copy;
  const state = text(r.target ? 'consent.stateOn' : 'consent.stateOff');
  const lend = { kind: 'text' as const, text: text(r.target ? 'consent.lendDirect' : 'consent.lendOff') };
  const consequences = r.target ? [] : [text('consent.loseOff')];
  return {
    title: text(r.target ? 'consent.titleOn' : 'consent.titleOff'),
    rows: [
      { label: text('consent.rowSetting'), value: { kind: 'text', text: format('consent.settingValue', { chain: chainName, state }) }, binding: true },
      { label: text('consent.rowBorrow'), value: { kind: 'text', text: text(r.target ? 'consent.borrowOn' : 'consent.borrowOff') }, binding: true },
      { label: text('consent.rowLend'), value: lend, binding: true },
      ...(r.target ? [{ label: text('consent.rowSize'), value: { kind: 'text' as const, text: text('consent.size') }, binding: false }] : []),
      { label: text('consent.rowUnchanged'), value: { kind: 'text', text: text('consent.unchanged') }, binding: false },
    ],
    consequences,
    prompts: 1,
    readAt: r.readAt,
  };
}
