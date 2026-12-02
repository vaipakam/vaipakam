import { useEffect, useState } from 'react';
import { usePublicClient, useAccount, type Config } from 'wagmi';
import { getAccount, getPublicClient } from 'wagmi/actions';
import type { PublicClient } from 'viem';
import { PASSKEY_CONNECTOR_ID } from '../../chain/passkey/id';
import { planOf, readRecord } from '../../chain/passkey/store';
import { recoveryCandidateRefusal, type RecoveryRefusal } from './setup';

/**
 * For a passkey account, why `candidate` cannot be its recovery address, read
 * from the chain: an address this passkey already controls (#4203 C11: the
 * account, the signer contract, or another account with the same passkey),
 * or one already an owner of the account on this network (#4223). Always
 * null for any other wallet. `checking` is true while the read runs, so a
 * caller holds its step until it has the answer.
 */
export function usePasskeyRecoveryRefusal(candidate: `0x${string}` | null): { refusal: RecoveryRefusal | null; checking: boolean } {
  const { connector, chainId, address } = useAccount();
  const client = usePublicClient({ chainId }) as PublicClient | undefined;
  const passkey = connector?.id === PASSKEY_CONNECTOR_ID;
  const [state, setState] = useState<{ for: string | null; refusal: RecoveryRefusal | null }>({ for: null, refusal: null });
  const key = candidate === null ? null : `${chainId}:${candidate}`;
  useEffect(() => {
    const record = readRecord();
    if (!passkey || candidate === null || !client || !address || record === null) return;
    let live = true;
    void recoveryCandidateRefusal(client, candidate, address, planOf(record)).then(
      (refusal) => live && setState({ for: key, refusal }),
      // A read that fails refuses: the address is not known to be clear.
      () => live && setState({ for: key, refusal: 'unreadable' }),
    );
    return () => {
      live = false;
    };
  }, [passkey, candidate, client, address, key]);
  if (!passkey || candidate === null) return { refusal: null, checking: false };
  return state.for === key ? { refusal: state.refusal, checking: false } : { refusal: null, checking: true };
}

/**
 * The same refusal read once, now, for a step about to be sent: a review can
 * be kept across navigation, and an owner can be added meanwhile (Codex
 * #4235), so admission to the review is not enough. Null for any wallet but
 * a connected passkey account.
 */
export async function passkeyRecoveryRefusalNow(config: Config, candidate: `0x${string}`): Promise<RecoveryRefusal | null> {
  const { connector, chainId, address } = getAccount(config);
  const record = readRecord();
  if (connector?.id !== PASSKEY_CONNECTOR_ID || chainId === undefined || !address || record === null) return null;
  const client = getPublicClient(config, { chainId }) as PublicClient | undefined;
  if (!client) return 'unreadable';
  try {
    return await recoveryCandidateRefusal(client, candidate, address, planOf(record));
  } catch {
    return 'unreadable';
  }
}
