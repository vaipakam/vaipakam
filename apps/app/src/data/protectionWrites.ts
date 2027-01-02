/**
 * The writes of an account's protection, shared by the Vault protection page
 * and the page that recovers an account: the vault call and the runner that
 * keeps a step busy until a fresh read lands.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Abi } from 'viem';
import { VaipakamVaultImplementationABI } from '@vaipakam/contracts/abis';
import { directAuth, protectionCall, VAULT_PROTECT_ERRORS_ABI } from '@vaipakam/lib/protectedAccountView';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { SECOND_READ_DELAY_MS } from '../chain/receiptSync';
import { beginFlow, type ReadGeneration } from '../chainOnly/walletReads';
import { useDiamondWrite } from '../contracts/diamond';
import { captureTxError } from '../lib/errors';

/** The vault's write ABI plus every error its protected-mode contracts raise,
 *  so a refused step names its reason. */
export const VAULT_WRITE_ABI = [...(VaipakamVaultImplementationABI as Abi), ...VAULT_PROTECT_ERRORS_ABI] as Abi;

/**
 * #3379 B2 — protected mode's writes. The record lives in the account's vault:
 * each write is the vault's `protect(bytes)` carrying one protection call (the vault
 * finds the contract that holds it by the call's selector),
 * authorized directly by the connected wallet (`directAuth`), and sent to the
 * ACCOUNT's vault whoever sends it (the owner, a signer, a nominee). Every
 * write that changes the posture (a switch-on, a raised delay, a lock, an
 * unlock, a switch-off, a completed move) applies its platform side in the
 * same transaction (Codex #3489 r9, r10, r12, r16), so the app never sends
 * the Diamond's `applyProtection` itself.
 */
export function useProtectionWrites(vault: `0x${string}` | null) {
  const { address } = useActiveChain();
  const { write } = useDiamondWrite();
  /** `fn` with `args` and the connected wallet's own authorization. */
  const protect = (flow: ReadGeneration, fn: string, args: readonly unknown[] = []) => {
    if (!vault || !address) throw new Error(copy.protection.unavailable);
    return write(flow, 'protect', [protectionCall(fn, [...args, directAuth(address)])], {
      target: { address: vault, abi: VAULT_WRITE_ABI },
    });
  };
  return { protect, write };
}

/** Shared write runner: busy through the second read, error on failure. */
export function useRunner() {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  async function run(fn: (flow: ReadGeneration) => Promise<unknown>) {
    // The step starts on the click that calls this (#4431): its sends carry
    // this generation unless the caller captured its own earlier.
    const flow = beginFlow();
    setBusy(true);
    setError(null);
    setDone(false);
    let wrote = false;
    try {
      await fn(flow);
      wrote = true;
      setDone(true);
      await queryClient.invalidateQueries({ queryKey: ['protectedAccount'] });
      await new Promise((r) => setTimeout(r, SECOND_READ_DELAY_MS));
      await queryClient.invalidateQueries({ queryKey: ['protectedAccount'] });
    } catch (err) {
      if (!wrote) setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, done, run };
}

