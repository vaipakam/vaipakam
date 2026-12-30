// apps/keeper/src/refusalBytes.ts
//
// What a preview's `refusal` bytes say. Several previews answer "no" without
// reverting and hand back the refusing step's own error, byte for byte; this
// is the one place the keeper turns those bytes into the error's name.

import { decodeErrorResult, type Abi, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';

/** The error's name: '' for no refusal, null when the bytes do not decode
 *  against the Diamond's errors. */
export function refusalName(data: Hex): string | null {
  if (data === '0x') return '';
  try {
    return decodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, data }).errorName;
  } catch {
    return null;
  }
}
