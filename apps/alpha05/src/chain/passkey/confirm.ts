/**
 * #4203 — the app's own confirmation before the passkey is asked (C5).
 *
 * A passkey prompt shows only the site's name, not what is being signed, so
 * the app shows the operation first: the calls the account will make
 * (decoded from the operation itself), the most it can cost, and when it
 * expires. The passkey is asked only after the person confirms here.
 *
 * The confirmation is drawn by a mounted component (`PasskeyConfirm`), which
 * registers itself. With none mounted, nothing is signed: the request is
 * refused rather than signed without being shown.
 */
import type { OperationDraft } from './operation';

type Address = `0x${string}`;

/** What the person is asked to confirm. */
export interface ConfirmRequest {
  draft: OperationDraft;
  /** Whether a relay is configured; without one the person sends the signed
   *  operation from any ordinary wallet. */
  relayAvailable: boolean;
  /** The second signer of choice 3, who signs after the passkey. */
  second: Address | null;
  /** #3434: wallets in this step whose EIP-7702 delegation could not be
   *  read. The step goes on, and the confirmation says so. */
  unreadDelegation: Address[];
}

/** Shown after signing when no relay sends it: the transaction any wallet
 *  can send to put the operation on chain. */
export interface SelfSendRequest {
  chainId: number;
  to: Address;
  data: `0x${string}`;
  /** The operation's hash, which the app follows whoever sends it. */
  hash: `0x${string}`;
}

/** A message signature the person is asked to confirm. */
export interface MessageRequest {
  chainId: number;
  /** What the app shows: the decoded typed data or the message text. */
  preview: string;
  /** #3434: as on an operation. */
  unreadDelegation: Address[];
}

export interface Confirmer {
  operation(req: ConfirmRequest): Promise<boolean>;
  message(req: MessageRequest): Promise<boolean>;
  selfSend(req: SelfSendRequest): Promise<void>;
}

/** Refused: no confirmation is on screen to show what would be signed. */
export class NoConfirmation extends Error {
  constructor() {
    super('Nothing was signed: the app could not show what the passkey would sign.');
    this.name = 'NoConfirmation';
  }
}

/** Refused: the person declined in the app's confirmation. */
export class DeclinedInApp extends Error {
  readonly code = 4001;
  constructor() {
    super('You declined, so nothing was signed.');
    this.name = 'DeclinedInApp';
  }
}

let current: Confirmer | null = null;

/** Registers the mounted confirmation; returns the unregister. */
export function setConfirmer(c: Confirmer): () => void {
  current = c;
  return () => {
    if (current === c) current = null;
  };
}

export function confirmer(): Confirmer {
  if (current === null) throw new NoConfirmation();
  return current;
}
