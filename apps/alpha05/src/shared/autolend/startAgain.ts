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
import { useStoredValue } from '../tx/txStore';
import type { AutoLendInput } from './autoLend';
import { AUTOLEND_KEY } from './AutoLendForm';

type Hex = `0x${string}`;

/** What "Start again" asked for: the asset, on the network it was asked on. */
export interface StartAgain {
  chainId: number;
  lending: Hex;
}

const KEY = `${AUTOLEND_KEY}:startAgain`;

/** The pair the Lend page opens on for a start again: the asset, with the
 *  collateral of the last pair used on this network only when that pair
 *  lent the same asset; else no collateral, which the page asks for. */
export function startAgainPair(want: StartAgain | null, chainId: number, last: { lending: Hex; collateral: Hex } | null): { lending: Hex; collateral: Hex | null } | null {
  if (want === null || want.chainId !== chainId) return null;
  const same = last !== null && last.lending.toLowerCase() === want.lending.toLowerCase();
  return { lending: want.lending, collateral: same ? last.collateral : null };
}

/** The stored request, with the two steps that set and clear it. Starting
 *  chooses Auto-lend and drops a form typed earlier, so the form opens on
 *  the protocol's figures. */
export function useStartAgain(): { want: StartAgain | null; start: (chainId: number | null, lending: Hex) => void; clear: () => void } {
  const [want, setWant] = useStoredValue<StartAgain>(KEY);
  const [, setRuns] = useStoredValue<'once' | 'keep'>(`${AUTOLEND_KEY}:runs`);
  const [, setTyped] = useStoredValue<AutoLendInput>(`${AUTOLEND_KEY}:input`);
  return {
    want,
    start: (chainId, lending) => {
      if (chainId === null) return;
      setWant({ chainId, lending });
      setRuns('keep');
      setTyped(null);
    },
    clear: () => setWant(null),
  };
}
