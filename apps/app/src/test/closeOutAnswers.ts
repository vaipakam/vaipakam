/** Test helper: what `previewAsCloseOut` returns for one ask, encoded by the
 *  answering view's own compiled ABI. */
import { encodeFunctionResult, toFunctionSelector, type AbiFunction, type Hex } from 'viem';
import type { RawCloseOutAnswer } from '@vaipakam/lib/closeOutPreview';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';

const fn = (view: string) =>
  (DIAMOND_ABI_VIEM as readonly { type: string; name?: string }[]).find((e) => e.type === 'function' && e.name === view) as AbiFunction;

export function rawCloseOutAnswer(view: string, result: unknown): RawCloseOutAnswer {
  const data = encodeFunctionResult({ abi: [fn(view)], functionName: view, result } as never);
  return { ok: true, view_: toFunctionSelector(fn(view)), data };
}

export function rawCloseOutRefusal(view: string, reason: Hex): RawCloseOutAnswer {
  return { ok: false, view_: toFunctionSelector(fn(view)), data: reason };
}
