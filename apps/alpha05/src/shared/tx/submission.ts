/**
 * Whether a wallet step that ended in an error was sent. A wallet's decline,
 * a revert on estimation or a call it cannot run is an answer: nothing was
 * sent. Any other failure while the wallet had the step (a timeout, a lost
 * connection, an error it does not explain) is not: the step may have gone
 * out. That is one rule here, so a clean-up runs only after a step that was
 * not sent, and an unknown one is stated and left as it is.
 *
 * The list is of errors that PROVE nothing was sent; whatever is not on it
 * reads as unknown.
 */

/** EIP-1193 and JSON-RPC codes a wallet answers with before it sends:
 *  declined (4001, and WalletConnect's 5000), not authorised, not supported,
 *  unknown network, malformed request, rejected transaction, and a revert. */
const NOT_SENT_CODES = new Set<unknown>([4001, 5000, 4100, 4200, 4902, -32600, -32601, -32602, -32003, 3]);

/** Raised on this side of the wallet, or naming a refusal the node gives
 *  before it takes a transaction. */
const NOT_SENT_NAMES = new Set<unknown>([
  'UserRejectedRequestError',
  'NotAllowedError',
  'ExecutionRevertedError',
  'InsufficientFundsError',
  'IntrinsicGasTooLowError',
  'IntrinsicGasTooHighError',
  'FeeCapTooHighError',
  'FeeCapTooLowError',
  'TipAboveFeeCapError',
  'ChainMismatchError',
  'ConnectorNotConnectedError',
  'ConnectorAccountNotFoundError',
  'ConnectorChainMismatchError',
  'AccountNotFoundError',
]);

const NOT_SENT_TEXT = /execution reverted|insufficient funds|user (rejected|denied|cancell?ed)/i;

interface Node {
  code?: unknown;
  name?: unknown;
  cause?: unknown;
  data?: unknown;
  raw?: unknown;
  reason?: unknown;
  details?: unknown;
  shortMessage?: unknown;
  notSent?: unknown;
}

function* chain(err: unknown): Generator<Node> {
  let node = err;
  for (let depth = 0; node && typeof node === 'object' && depth < 12; depth++) {
    yield node as Node;
    node = (node as Node).cause;
  }
}

/** Marks an error raised before anything was handed over to be sent. */
export function markNotSent<T>(err: T): T {
  if (err && typeof err === 'object') Object.assign(err, { notSent: true });
  return err;
}

/** Whether this error proves the step was not sent. */
export function provesNotSent(err: unknown): boolean {
  for (const n of chain(err)) {
    if (n.notSent === true || NOT_SENT_CODES.has(n.code) || NOT_SENT_NAMES.has(n.name)) return true;
    // viem also names a wallet's unexplained internal error a revert, so one
    // counts only when it carries what the contract returned.
    if (n.name === 'ContractFunctionRevertedError' && (n.data !== undefined || (typeof n.raw === 'string' && n.raw !== '0x'))) return true;
    if ([n.reason, n.details, n.shortMessage].some((t) => typeof t === 'string' && NOT_SENT_TEXT.test(t))) return true;
  }
  return false;
}

/** The wallet had the step and did not say whether it sent it. The message
 *  is the sentence the reader sees. */
export class SubmissionUnknown extends Error {
  constructor(sentence: string, cause: unknown) {
    super(sentence, { cause });
    this.name = 'SubmissionUnknown';
  }
}

/** The unknown submission in an error's causes, or null. */
export function submissionUnknown(err: unknown): SubmissionUnknown | null {
  for (const n of chain(err)) if (n instanceof SubmissionUnknown) return n;
  return null;
}
