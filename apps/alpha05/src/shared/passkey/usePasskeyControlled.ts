import { useEffect, useState } from 'react';
import { usePublicClient, useAccount } from 'wagmi';
import type { PublicClient } from 'viem';
import { PASSKEY_CONNECTOR_ID } from '../../chain/passkey/id';
import { planOf, readRecord } from '../../chain/passkey/store';
import { passkeyControls, type ControlRefusal } from './setup';

/**
 * #4203 (C11) — for a passkey account, whether `candidate` is an address
 * this passkey already controls (the account, the signer contract, or
 * another account with the same passkey), read from the chain. Always null
 * for any other wallet. `checking` is true while the read runs, so a caller
 * holds its step until it has the answer.
 */
export function usePasskeyControlled(candidate: `0x${string}` | null): { refusal: ControlRefusal | null; checking: boolean } {
  const { connector, chainId, address } = useAccount();
  const client = usePublicClient({ chainId }) as PublicClient | undefined;
  const passkey = connector?.id === PASSKEY_CONNECTOR_ID;
  const [state, setState] = useState<{ for: string | null; refusal: ControlRefusal | null }>({ for: null, refusal: null });
  useEffect(() => {
    const record = readRecord();
    if (!passkey || candidate === null || !client || !address || record === null) return;
    let live = true;
    void passkeyControls(client, candidate, address, planOf(record).key).then(
      (refusal) => live && setState({ for: candidate, refusal }),
      // A read that fails refuses: the address is not known to be clear.
      () => live && setState({ for: candidate, refusal: 'unreadable' }),
    );
    return () => {
      live = false;
    };
  }, [passkey, candidate, client, address]);
  if (!passkey || candidate === null) return { refusal: null, checking: false };
  return state.for === candidate ? { refusal: state.refusal, checking: false } : { refusal: null, checking: true };
}
