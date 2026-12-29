/**
 * ONE submit-error mapper for every write flow.
 *
 * Two rules, learned the hard way:
 *  - "User rejected" is detected from viem's error TYPE (walked up the
 *    cause chain) — never from message substrings. The old
 *    `/rejected|denied|cancel/i` regex matched the FUNCTION NAME inside
 *    viem's revert messages, so every pre-mine failure of `cancelOffer`
 *    read as "you cancelled in your wallet".
 *  - Everything else goes through @vaipakam/lib's decodeContractError,
 *    which maps known revert selectors to friendly copy and rewrites
 *    the #780 "exceeds max transaction gas limit" RPC trap.
 */
import i18n from 'i18next';
import { BaseError, UserRejectedRequestError } from 'viem';
import { NetworkFeeCancelledError } from '../data/networkFeeConfirm';
import { contractErrorRow, decodeContractError, extractRevertName, extractRevertSelector } from '@vaipakam/lib';
import { copy } from '../content/copy';
import { recordLastError } from '../diagnostics/lastError';

/**
 * Localize a decoded contract-revert message. `@vaipakam/lib` owns the English
 * copy and hands us a STABLE key (the Solidity error name, or selector hex) +
 * that English; we override it from the active locale's `contractError.<key>`
 * bundle entry, falling back to the English default when a locale hasn't
 * translated it (or before i18next is ready). The keys are seeded into the
 * translators' `en.json` template from the lib catalog by the i18n:template
 * exporter — the English is NOT duplicated into copy.ts.
 */
const translateOnly = (key: string, english: string): string =>
  i18n.isInitialized
    ? (i18n.t(`contractError.${key}`, { defaultValue: english }) as string)
    : english;

/** #4507 — the two confidence-step refusals carry the line that says how
 *  often the confidence tier is checked, the same line the tier hint shows. */
const CONFIDENCE_STEP_REFUSALS = new Set(['ConfidenceAtTop', 'ConfidenceStepCapped']);

export const translateContractError = (key: string, english: string): string => {
  const text = translateOnly(key, english);
  return CONFIDENCE_STEP_REFUSALS.has(key) ? `${text} ${copy.tokenSecurity.tierConfidenceHelp}` : text;
};

export function isUserRejection(err: unknown): boolean {
  // #4321 — a cancel on the network fee card, before the wallet prompt.
  if (err instanceof NetworkFeeCancelledError) return true;
  if (err instanceof BaseError) {
    return (
      err.walk((e) => e instanceof UserRejectedRequestError) !== null ||
      // Some injected providers surface the EIP-1193 code without the
      // viem class — 4001 is "User Rejected Request".
      err.walk((e) => (e as { code?: number })?.code === 4001) !== null
    );
  }
  return (err as { code?: number })?.code === 4001;
}

export function submitErrorText(err: unknown): string {
  if (err instanceof NetworkFeeCancelledError) return copy.networkFee.cancelled;
  if (isUserRejection(err)) return copy.errors.txRejected;
  return decodeContractError(err, {
    fallback: copy.errors.txFailed,
    translate: translateContractError,
  });
}

/** {@link submitErrorText} for a step that calls a token somebody else chose:
 *  a refusal is worded only when the protocol's own error catalogue knows it.
 *  Any other refusal reads as a plain "it failed", never in the token's own
 *  words. The app's own messages (plain errors) pass unchanged. */
export function protocolErrorText(err: unknown): string {
  if (isUserRejection(err)) return submitErrorText(err);
  const fromCall =
    err instanceof BaseError ||
    typeof err !== 'object' ||
    err === null ||
    ['shortMessage', 'code', 'data'].some((k) => k in err);
  if (!fromCall) return submitErrorText(err);
  const known = contractErrorRow({ name: extractRevertName(err), selector: extractRevertSelector(err) });
  return known || isGasEstimationTrap(err) ? submitErrorText(err) : copy.errors.txFailed;
}

/** Flatten a raw error's human-readable text for signal detection that
 *  must run on the RAW error, before `decodeContractError` rewrites it.
 *  Walks the whole error graph — viem `BaseError` layers AND the nested
 *  provider shapes an injected wallet surfaces, e.g.
 *  `{ data: { message: 'exceeds max transaction gas limit' },
 *     message: 'Internal JSON-RPC error.' }` — so a gas-cap signal buried
 *  in `data.message` isn't missed (#1094 Codex). Mirrors the fields
 *  `decodeContractError` reads (`data.message`, `error.data`, the cause
 *  chain). Bounded depth + a seen-set guard against cyclic error graphs. */
function rawErrorText(err: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (v: unknown, depth: number): void => {
    if (v == null || depth > 5) return;
    if (typeof v === 'string') {
      parts.push(v);
      return;
    }
    if (typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    const o = v as Record<string, unknown>;
    // `reason` included: `decodeContractError` treats it as the PRIMARY text,
    // so a gas-cap signal a provider puts there must be seen here too (#1094).
    for (const k of ['reason', 'shortMessage', 'message', 'details'] as const) {
      if (typeof o[k] === 'string') parts.push(o[k] as string);
    }
    for (const k of ['data', 'error', 'cause', 'info'] as const) {
      if (o[k] != null) visit(o[k], depth + 1);
    }
  };
  visit(err, 0);
  return parts.join(' ');
}

/** True when the failure is the #780 `eth_estimateGas` gas-cap trap —
 *  the "exceeds max transaction gas limit" RPC artefact that STRIPS the
 *  revert selector, so `submitErrorText` can only surface the generic
 *  gas-trap copy. This is the ONLY case where a pre-sign dry run's
 *  decoded reason is a better banner than the live submit error; a user
 *  rejection or a concrete decoded revert must NEVER be masked by the
 *  advisory sim (#1094 Codex). Keys on the same raw signal
 *  `decodeContractError` matches, not on the rewritten copy. */
export function isGasEstimationTrap(err: unknown): boolean {
  if (isUserRejection(err)) return false;
  // A decodable revert selector ANYWHERE means the estimator did NOT strip it:
  // a real revert (which decodeContractError surfaces with concrete copy), NOT
  // the #780 gas-cap trap, even if the wrapper text also mentions the gas
  // limit. `extractRevertSelector` now walks the viem cause chain + nested
  // `data.data` / `.raw`, so this single check covers the deep shapes without
  // a parallel walker here (#1094 Codex).
  if (extractRevertSelector(err)) return false;
  return /exceeds max (?:transaction )?gas limit/i.test(rawErrorText(err));
}

/** Format a submit error for the banner AND record it in the diagnostics
 *  sink (the support report), in one call — so "capture every tx error"
 *  holds for every write path, not just offers (#1094 Codex). Every
 *  write-path `catch` should feed its banner through this instead of a
 *  bare `submitErrorText`. Pass `message` to override the banner text
 *  (e.g. a pre-sign dry-run reason) and/or `revertName` to tag the
 *  recorded entry for support; the returned string is always the
 *  user-facing banner message. Recording is best-effort — the sink
 *  swallows storage failures, so this never becomes a crash source. */
export function captureTxError(
  err: unknown,
  opts?: { message?: string; revertName?: string },
): string {
  const message = opts?.message ?? submitErrorText(err);
  recordLastError({
    // pathname + search — the deep-link state (?offer=, ?chain=) is the
    // reproducer support needs, and the rest of the diagnostics flow
    // (ErrorBoundary, the report builder) already records pathname+search.
    // The report builder redacts + caps this before anything leaves the
    // device (#1094 Codex).
    message: opts?.revertName ? `${message} [${opts.revertName}]` : message,
    path:
      typeof window !== 'undefined'
        ? window.location.pathname + window.location.search
        : 'unknown',
    at: Date.now(),
  });
  return message;
}

/** viem error names proving the CONTRACT itself answered — it reverted,
 *  returned nothing, or returned data the ABI decoder can't read (a
 *  legacy `bytes32` `symbol()` lands here). These are the only shapes
 *  that license an optional-read fallback. */
const CONTRACT_ANSWERED_NAMES = new Set([
  'ContractFunctionRevertedError',
  'ContractFunctionZeroDataError',
]);

/** Decoder-failure names: the node returned bytes, the ABI decoder
 *  couldn't read them. Matched by PATTERN rather than enumerated,
 *  because enumerating them is provably incomplete — r15 missed
 *  `IntegerOutOfRangeError`, r16's explicit list then missed
 *  `PositionOutOfBoundsError` (Codex #1547 r17). The pattern covers
 *  viem's decode families (AbiDecoding*, *OutOfBounds*, *OutOfRange*,
 *  *Overflow*, InvalidBytes*, *DataSize*) and cannot collide with the
 *  node-failure names, which are vetoed before this is consulted and
 *  are all either transport classes or `*RpcError`. */
const DECODER_FAILURE_PATTERN =
  /(AbiDecoding|OutOfBounds|OutOfRange|Overflow|InvalidBytes|DataSize|SliceOffset)/;

/** viem error names that mean the request never got an answer out of the
 *  node — transport failures AND node-side JSON-RPC failures (rate
 *  limits, unavailable resources, internal errors). Listed so the
 *  veto is explicit even though the default below is already "unknown
 *  ⇒ unreadable" (Codex #1547 r16). */
const NODE_FAILURE_NAMES = new Set([
  'HttpRequestError',
  'TimeoutError',
  'SocketClosedError',
  'WebSocketRequestError',
  'RpcRequestError',
  'InternalRpcError',
  'LimitExceededRpcError',
  'ResourceUnavailableRpcError',
  'ResourceNotFoundRpcError',
  'MethodNotSupportedRpcError',
  'UnknownRpcError',
]);

/** viem's name for "the node ran the call and the contract refused it". A
 *  refusal travels as a JSON-RPC error too, so the same chain also carries
 *  `RpcRequestError` (and sometimes `InternalRpcError`): this name is what
 *  tells a refusal from a node that failed. */
const EXECUTION_REVERTED_NAME = 'ExecutionRevertedError';

/**
 * Did the CONTRACT answer — as opposed to the read never reaching a
 * usable answer (Codex #1547 r15/r16)?
 *
 * This is the discriminator for OPTIONAL reads whose failure has a safe
 * fallback: an ERC-20 without `symbol()`, or one whose `symbol()`
 * returns `bytes32` instead of the ABI `string`. Only a revert, empty
 * data, or undecodable data licenses that fallback.
 *
 * Deliberately a POSITIVE test with an unreadable default, not a
 * denylist of failures. A denylist was the r15 shape and it silently
 * re-opened the r10 bug: viem also reports node-side failures as
 * `RpcRequestError` / `InternalRpcError` / `LimitExceededRpcError` /
 * `ResourceUnavailableRpcError`, none of which were listed, so a
 * rate-limited `eth_call` read as "this token has no metadata" and
 * flipped an ordinary 18-decimal token into raw base units — a user
 * typing `1` would have signed for one base unit. Anything not
 * positively recognised as a contract answer must fail the read and
 * let the user retry.
 *
 * The two halves are shaped differently ON PURPOSE. Node failures are
 * a BOUNDED, stable set (transport classes + `*RpcError`), so they are
 * enumerated. Decoder failures are NOT bounded — two rounds of review
 * each found a name the previous list had missed — so they are matched
 * by pattern. The asymmetry follows the risk: being too strict costs a
 * recoverable token an honest "couldn't read its details, retry",
 * while being too permissive misreads an amount the user then signs.
 *
 * Detection mirrors `isUserRejection`: viem's stable error `name`
 * walked down the cause chain, never `instanceof`, because a pnpm
 * workspace can resolve more than one physical copy of viem.
 */
export function isContractAnswered(err: unknown): boolean {
  let answered = false;
  let node: unknown = err;
  for (let depth = 0; node != null && depth < 8; depth += 1) {
    if (typeof node !== 'object') break;
    const o = node as { name?: unknown; cause?: unknown };
    if (typeof o.name === 'string') {
      // The node ran the call and says the contract reverted: an answer,
      // whatever JSON-RPC error carried it. viem places this above the
      // carrier in the chain, so it is met first.
      if (o.name === EXECUTION_REVERTED_NAME) return true;
      // Any other node failure in the chain vetoes outright — even if an
      // outer wrapper looks contract-shaped (viem wraps a plain internal
      // error as `ContractFunctionRevertedError` as well).
      if (NODE_FAILURE_NAMES.has(o.name)) return false;
      if (
        CONTRACT_ANSWERED_NAMES.has(o.name) ||
        DECODER_FAILURE_PATTERN.test(o.name)
      ) {
        answered = true;
      }
    }
    node = o.cause;
  }
  return answered;
}

/** Strict decimal check for amount inputs — exactly what viem's
 *  parseUnits accepts minus signs/exponents ('1e18', '.', 'abc', '0x5'
 *  are all rejected). Use BEFORE enabling any button whose handler
 *  will call parseUnits/parseFloat. */
export function isPlainDecimal(value: string): boolean {
  return /^\d+(\.\d+)?$|^\.\d+$/.test(value);
}

/** True when `value` is a plain decimal AND > 0. */
export function isPositiveDecimal(value: string): boolean {
  return isPlainDecimal(value) && Number(value) > 0;
}

/**
 * Did the node fail to give any answer: not reached, rate-limited, or broken
 * on its own side? A contract's refusal is an answer, and so is anything this
 * does not recognise (a call that could not be built, for one): both are
 * `false`, so a step that goes on without an answer goes on for nothing else.
 */
export function isNodeFailure(err: unknown): boolean {
  let node: unknown = err;
  for (let depth = 0; node != null && depth < 8; depth += 1) {
    if (typeof node !== 'object') return false;
    const o = node as { name?: unknown; cause?: unknown };
    if (o.name === EXECUTION_REVERTED_NAME) return false;
    if (typeof o.name === 'string' && NODE_FAILURE_NAMES.has(o.name)) return true;
    node = o.cause;
  }
  return false;
}
