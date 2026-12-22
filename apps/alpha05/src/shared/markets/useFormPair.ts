import { useEffect } from 'react';
import { saveLastPair } from '../offers/assets';
import { useStoredValue, useTxStore } from '../tx/txStore';

type Asset = `0x${string}`;
type Pair = { lending: Asset | null; collateral: Asset | null };

// An unfinished form outlives its route. Keep its assets in the same store
// as its inputs, even when browser storage is unavailable or a different
// market link is opened. Only fresh forms can adopt a new selection.
export function useFormPair(storageKey: string, chainId: number | undefined, composing: boolean, selected: Pair, market?: Pair): Pair {
  const store = useTxStore();
  const key = storageKey + ':draft:' + chainId;
  const [saved] = useStoredValue<Pair>(key);
  const pair = composing && saved ? saved : selected;
  const { lending, collateral } = pair;
  const remember = pair === market;

  useEffect(() => {
    if (!chainId) return;
    if (!composing && saved) store.setValue(key, null);
    if (!lending || !collateral || lending.toLowerCase() === collateral.toLowerCase()) return;
    if (composing && !saved) store.setValue(key, { lending, collateral });
    if (remember) saveLastPair(storageKey, chainId, { lending, collateral });
  }, [chainId, collateral, composing, key, lending, remember, saved, storageKey, store]);

  return pair;
}
