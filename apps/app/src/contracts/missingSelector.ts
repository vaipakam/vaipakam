/** Recognising the Diamond's own "no facet hosts this selector" revert. */
import { BaseError, ContractFunctionRevertedError } from 'viem';

/** `VaipakamDiamond.FunctionDoesNotExist()` — the Diamond fallback's
 *  revert for a selector no facet hosts. No arguments, so the revert data
 *  is exactly these four bytes. */
const FUNCTION_DOES_NOT_EXIST_SELECTOR = '0xa9ad62f8';

/** True when a viem contract call reverted with the Diamond's own
 *  `FunctionDoesNotExist()`. Read from the error's STRUCTURE, never its
 *  message: viem keeps the revert data on `raw` whether or not it could
 *  decode it — decoded is the normal case now that the combined Diamond
 *  ABI carries the proxy's errors (#2399), undecoded what an ABI without
 *  that declaration leaves (and then `signature` carries it too). */
export function isFunctionDoesNotExistRevert(e: unknown): boolean {
  const reverted =
    e instanceof BaseError
      ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as
          | ContractFunctionRevertedError
          | null)
      : null;
  if (!reverted) return false;
  const raw = reverted.signature ?? reverted.raw ?? '';
  return raw.toLowerCase().startsWith(FUNCTION_DOES_NOT_EXIST_SELECTOR);
}

/** True when a contract read failed because the Diamond doesn't cut the
 *  selector — as opposed to a transient RPC/ABI error. Shared by the
 *  accept signers' gate previews and the signed-fill KYC preflight so
 *  every "older deploy without the view" branch classifies identically.
 *
 *  Structural first (#2399): once the combined ABI declared the proxy's
 *  error, viem began DECODING it, and the decoded message reads
 *  `FunctionDoesNotExist()` with no selector in it — a text match on the
 *  selector alone stopped recognising the very revert it exists for. The
 *  text match stays as the fallback for errors that are not viem's.
 *
 *  #4645: for a viem error the structural check IS the answer. Its message
 *  text can carry what an RPC wrote, and a phrase there must not make a
 *  feature read as absent (an absent feature is hidden, #4642), so the text
 *  fallback runs only for an error viem did not produce. */
export function isMissingSelectorError(e: unknown): boolean {
  if (isFunctionDoesNotExistRevert(e)) return true;
  if (e instanceof BaseError) return false;
  const msg = String(
    (e as { data?: string; message?: string })?.data ??
      (e as Error)?.message ??
      '',
  );
  return /function does not exist|functiondoesnotexist|functionnotfound|0xa9ad62f8/i.test(msg);
}
