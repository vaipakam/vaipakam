/**
 * #4100 — "Start again" on a balance card: money set aside in a lending asset
 * that no Auto-lend lends any more. The protocol drops a stopped Auto-lend
 * from the wallet's list, so the card knows the asset but not the pair; the
 * link opens the Lend page on Auto-lend for that asset, and the page opens
 * the pair the lender last used for it on this device when there is one, or
 * asks for the collateral. The form then opens on the limits the stopped
 * Auto-lend still records on that pair (`lendChoice.stopped`), never on a
 * guess.
 */
import { LEND_ACCEPT_KEY } from '../accept/AcceptOffer';
import { LEND_OFFER_KEY } from '../post/OfferForm';
import type { TxPhase } from '../tx/outcome';
import { holdsFlow, inFlight, useStoredValue, useTxEntry, useTxStore, type TxStore } from '../tx/txStore';
import { AUTOLEND_KEY } from './AutoLendForm';

type Hex = `0x${string}`;

/** What "Start again" asked for: the asset, on the network it was asked on. */
export interface StartAgain {
  chainId: number;
  lending: Hex;
}

const KEY = `${AUTOLEND_KEY}:startAgain`;
/** The Lend page's Terms gate (`LendPage`, `useTermsGate`). */
export const LEND_TERMS_KEY = `${LEND_ACCEPT_KEY}.terms`;

/** The pair the Lend page opens on for a start again: the asset, with the
 *  collateral of the last pair used on this network only when that pair
 *  lent the same asset; else no collateral, which the page asks for. */
export function startAgainPair(want: StartAgain | null, chainId: number, last: { lending: Hex; collateral: Hex } | null): { lending: Hex; collateral: Hex | null } | null {
  if (want === null || want.chainId !== chainId) return null;
  const same = last !== null && last.lending.toLowerCase() === want.lending.toLowerCase();
  return { lending: want.lending, collateral: same ? last.collateral : null };
}

/** Whether "Start again" waits: while the Lend page's Terms acceptance is
 *  out with the wallet or the chain, the actions it holds (and their forms
 *  and pair) belong to that acceptance, so the link waits for it to finish
 *  or close rather than change the page under it. */
export function startAgainWaits(termsPhase: TxPhase): boolean {
  return inFlight(termsPhase);
}

/** Drops every form on the Lend page that was opened and not sent, and the
 *  Terms prompt with the actions it holds. A step already sent is kept.
 *  Never called while the Terms acceptance is out (`startAgainWaits`). */
export function dropUnsentLendForms(store: Pick<TxStore, 'get' | 'setValue' | 'value'>): void {
  // A flow past its review (with the wallet, sent, or ended and not yet
  // read) keeps its inputs: the page shows it whenever it is mounted.
  const open = (flow: string) => !holdsFlow(store.get(flow).phase);
  if (open(AUTOLEND_KEY)) for (const k of ['input', 'composing', 'draft', 'preset']) store.setValue(`${AUTOLEND_KEY}:${k}`, null);
  if (open(LEND_OFFER_KEY)) for (const k of ['input', 'composing', 'draft', 'choice']) store.setValue(`${LEND_OFFER_KEY}:${k}`, null);
  if (open(LEND_ACCEPT_KEY)) store.setValue(`${LEND_ACCEPT_KEY}:offer`, null);
  // The Lend page's Terms prompt and the actions it holds (a request to
  // take, a one-time offer, an Auto-lend setup), none of them sent.
  store.setValue(`${LEND_TERMS_KEY}:session`, null);
  for (const k of [LEND_ACCEPT_KEY, LEND_OFFER_KEY, AUTOLEND_KEY]) store.setValue(`${k}:pending`, null);
}

/** The stored request, with the two steps that set and clear it. Starting
 *  chooses Auto-lend and drops every form on the Lend page that was opened
 *  and not sent (a one-time offer, an offer being taken, an Auto-lend setup
 *  or its review), so the page opens on the Auto-lend setup and the form on
 *  the protocol's figures. An action held behind the Terms prompt (the
 *  `:pending` keys) is dropped with the prompt. While the Terms acceptance
 *  is out with the wallet or the chain, `waits` is true and `start` does
 *  nothing: the card shows the link as waiting. A step already sent is
 *  kept. */
export function useStartAgain(): { want: StartAgain | null; waits: boolean; start: (chainId: number | null, lending: Hex) => void; clear: () => void } {
  const store = useTxStore();
  const waits = startAgainWaits(useTxEntry(LEND_TERMS_KEY).phase);
  const [want, setWant] = useStoredValue<StartAgain>(KEY);
  return {
    want,
    waits,
    start: (chainId, lending) => {
      if (chainId === null || startAgainWaits(store.get(LEND_TERMS_KEY).phase)) return;
      dropUnsentLendForms(store);
      store.setValue(`${AUTOLEND_KEY}:runs`, 'keep');
      setWant({ chainId, lending });
    },
    clear: () => setWant(null),
  };
}
