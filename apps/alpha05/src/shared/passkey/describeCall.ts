/**
 * #4203 (C5) — a call the passkey account will make, in words the
 * confirmation shows: the function and its arguments, decoded against the
 * Diamond's ABI or the token standard. A call neither decodes is shown as its
 * raw data, never as a guess.
 */
import { decodeFunctionData, erc20Abi, erc721Abi, type Abi, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import type { AccountCall } from '../../chain/passkey/safeOp';
import { SAFE_ABI } from '../../chain/passkey/published';

export interface DescribedCall {
  to: `0x${string}`;
  value: bigint;
  /** `fn(arg, …)` when decoded; null when not. */
  decoded: string | null;
  data: Hex;
}

// The account's own owner change (#4217) is the one account call shown.
const ABIS: readonly Abi[] = [DIAMOND_ABI_VIEM as Abi, erc20Abi, erc721Abi, SAFE_ABI];

function show(v: unknown): string {
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return `[${v.map(show).join(', ')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.entries(v).map(([k, x]) => `${k}: ${show(x)}`).join(', ')}}`;
  return String(v);
}

export function describeCall(call: AccountCall): DescribedCall {
  let decoded: string | null = null;
  if (call.data.length >= 10) {
    for (const abi of ABIS) {
      try {
        const d = decodeFunctionData({ abi, data: call.data });
        decoded = `${d.functionName}(${(d.args ?? []).map(show).join(', ')})`;
        break;
      } catch {
        // Not this ABI.
      }
    }
  }
  return { to: call.to, value: call.value, decoded, data: call.data };
}
