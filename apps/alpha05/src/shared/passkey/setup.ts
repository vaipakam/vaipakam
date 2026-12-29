/**
 * #4203 — creating a passkey account and finding one again, as steps the
 * setup screen drives. No React here, so each step is tested on its own.
 *
 * Creation: the passkey is made first (its key is part of the account's
 * address), the account's address is derived, the person funds it, and its
 * first operation deploys it and makes one call that moves nothing. The account
 * pays for that from the coin it was sent. The account is used only after the
 * chain's own state passes `checkAccount` (C3).
 *
 * Finding: one passkey signature, whose public key is recovered (two
 * candidates) and whose user handle names the rest of the plan. A candidate is
 * taken only when the chain shows that account configured with that key (C8),
 * so a handle naming another account finds nothing.
 */
import type { Hex, PublicClient } from 'viem';
import { checkAccount, type AccountRefusal } from '../../chain/passkey/accountCheck';
import { candidatePlans, type PasskeyAssertion } from '../../chain/passkey/credential';
import { handleOpsRequest, sendOperation, userOperationHash, type BundlerRoute } from '../../chain/passkey/bundler';
import { prepareOperation, signOperation, type OperationDraft, type OperationSigners } from '../../chain/passkey/operation';
import { PINNED, SAFE_ABI, SHARED_SIGNER_ABI, pinnedCodeMismatches } from '../../chain/passkey/published';
import { accountAddress, planOwners, type AccountPlan, type PasskeyKey } from '../../chain/passkey/safeSetup';
import { operationStatus } from '../../chain/passkey/tracker';

type Address = `0x${string}`;

/** The three ways to control the account (nothing is pre-selected). */
export type Choice = 'alone' | 'protected' | 'second';

/** The account's first operation: the deploy, carrying one call that moves
 *  nothing (an empty deposit of zero to the EntryPoint, the one call to it
 *  an ordinary step may make). */
/** Refused before any address is shown for funding, and again before the
 *  creation is signed: a network without the published contracts the
 *  account is built from could never create it, and coin sent to its
 *  address would be stuck. */
export class ContractsMissing extends Error {
  readonly roles: readonly string[];
  constructor(roles: readonly string[]) {
    super(`This network does not carry the published account contracts the app expects (${roles.join(', ')}), so no account can be created here. Send nothing to it.`);
    this.name = 'ContractsMissing';
    this.roles = roles;
  }
}

export async function deployDraft(
  c: Parameters<typeof prepareOperation>[0] & Pick<PublicClient, 'getCode'>,
  chainId: number,
  plan: AccountPlan,
  routes: readonly BundlerRoute[],
): Promise<OperationDraft> {
  const missing = await pinnedCodeMismatches(c);
  if (missing.length > 0) throw new ContractsMissing(missing);
  const account = accountAddress(plan);
  return prepareOperation(c, { chainId, account, plan, calls: [{ to: PINNED.entryPoint.address, value: 0n, data: '0x' }], deploy: true, routes });
}

/** Whether the account already holds enough coin for `draft`. */
export async function funded(c: Pick<PublicClient, 'getBalance'>, draft: OperationDraft): Promise<{ balance: bigint; enough: boolean }> {
  const balance = await c.getBalance({ address: draft.op.sender });
  return { balance, enough: balance >= draft.maxCost };
}

/** Where the deploy ended. */
export type DeployOutcome =
  | { kind: 'ready' }
  | { kind: 'refused'; refusal: AccountRefusal }
  | { kind: 'failed'; reason: 'expired' | 'call-failed' };

/**
 * Signs and sends the deploy, waits for the EntryPoint's log of it, then reads
 * the account from the chain. With no relay (or every relay refusing),
 * `selfSend` is handed the transaction any ordinary wallet can send.
 */
export async function deployAccount(args: {
  client: Pick<PublicClient, 'getBlockNumber' | 'getBlock' | 'getLogs' | 'getCode' | 'getStorageAt' | 'readContract'>;
  chainId: number;
  plan: AccountPlan;
  draft: OperationDraft;
  signers: OperationSigners;
  routes: readonly BundlerRoute[];
  selfSend: (req: { to: Address; data: Hex; hash: Hex }) => Promise<void>;
  pause?: () => Promise<void>;
}): Promise<DeployOutcome> {
  const { client, chainId, plan, draft } = args;
  const account = accountAddress(plan);
  const fromBlock = await client.getBlockNumber();
  const signed = await signOperation(draft, args.signers);
  const hash = userOperationHash(chainId, signed);
  let relayed = false;
  if (args.routes.length > 0) {
    try {
      await sendOperation(args.routes, signed);
      relayed = true;
    } catch {
      // Every relay refused; the any-wallet way follows.
    }
  }
  if (!relayed) await args.selfSend({ hash, ...handleOpsRequest(signed, account) });
  const pause = args.pause ?? (() => new Promise<void>((r) => setTimeout(r, 4_000)));
  const sent = { chainId, account, validUntil: draft.validity.validUntil, fromBlock };
  for (;;) {
    const s = await operationStatus(client, hash, sent);
    if (s.kind === 'expired') return { kind: 'failed', reason: 'expired' };
    if (s.kind === 'included') {
      if (!s.success) return { kind: 'failed', reason: 'call-failed' };
      break;
    }
    await pause();
  }
  const check = await checkAccount(client, account, plan);
  return check.ok ? { kind: 'ready' } : { kind: 'refused', refusal: check.refusal };
}

/** What the chain says of the accounts a passkey signature can belong to:
 *  `absent` only when every candidate was read and has no code, `not-ours`
 *  when code is there that the account check refuses, `unreadable` when a
 *  candidate could not be read and no other one matched. */
export type FoundAccount =
  | { kind: 'match'; account: Address; plan: AccountPlan }
  | { kind: 'absent' }
  | { kind: 'not-ours'; why: AccountRefusal['why'] }
  | { kind: 'unreadable' };

/** The account a passkey signature belongs to on this network, read from the
 *  chain. A match on any candidate wins. */
export async function findAccount(
  client: Pick<PublicClient, 'getCode' | 'getStorageAt' | 'readContract'>,
  assertion: PasskeyAssertion,
): Promise<FoundAccount> {
  let answer: FoundAccount = { kind: 'absent' };
  for (const plan of candidatePlans(assertion)) {
    const account = accountAddress(plan);
    const check = await checkAccount(client, account, plan);
    if (check.ok) return { kind: 'match', account, plan };
    const why = check.refusal.why;
    if (why === 'unreadable') answer = { kind: 'unreadable' };
    else if (why !== 'no-account' && answer.kind === 'absent') answer = { kind: 'not-ours', why };
  }
  return answer;
}

/** Why a second signer or recovery address is refused (C11). */
export type ControlRefusal = 'is-account' | 'is-signer-contract' | 'same-passkey' | 'unreadable';

/**
 * C11 — refuses an address this passkey already controls as the account's
 * second signer or its recovery address: the account itself, the passkey
 * signer contract, or another account whose configured key is this passkey.
 * An address with no code (an ordinary key wallet) passes.
 */
export async function passkeyControls(
  client: Pick<PublicClient, 'getCode' | 'readContract'>,
  candidate: Address,
  account: Address,
  key: PasskeyKey,
): Promise<ControlRefusal | null> {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (same(candidate, account)) return 'is-account';
  if (same(candidate, PINNED.sharedSigner.address)) return 'is-signer-contract';
  const code = await client.getCode({ address: candidate });
  if (code === undefined || code === '0x') return null;
  try {
    const cfg = (await client.readContract({ address: PINNED.sharedSigner.address, abi: SHARED_SIGNER_ABI, functionName: 'getConfiguration', args: [candidate] })) as { x: bigint; y: bigint };
    if (cfg.x === key.x && cfg.y === key.y) return 'same-passkey';
  } catch {
    // The shared signer answers for every address (an account it does not
    // know reads as zeros), so a failed read is the network, not an answer:
    // refuse rather than call the address independent of this passkey.
    return 'unreadable';
  }
  return null;
}

/** Why an address cannot be a passkey account's recovery address: one its
 *  passkey controls (C11), or one already an owner of the account (#4223). */
export type RecoveryRefusal = ControlRefusal | 'is-owner';

/**
 * #4223 — the reverse of the owner rule of #4217: the recovery address must
 * stay separate from everyone who can move the account's funds. Refuses an
 * address the passkey controls, then any address the account lists as an
 * owner on this network, read from the chain (an owner added on another
 * device is in no record here). Before the account exists on this network
 * its owners are the ones its setup will install. A failed read refuses.
 */
export async function recoveryCandidateRefusal(
  client: Pick<PublicClient, 'getCode' | 'readContract'>,
  candidate: Address,
  account: Address,
  plan: AccountPlan,
): Promise<RecoveryRefusal | null> {
  const controlled = await passkeyControls(client, candidate, account, plan.key);
  if (controlled !== null) return controlled;
  let owners: readonly Address[];
  try {
    const code = await client.getCode({ address: account });
    owners = code === undefined || code === '0x' ? planOwners(plan) : ((await client.readContract({ address: account, abi: SAFE_ABI, functionName: 'getOwners' })) as readonly Address[]);
  } catch {
    return 'unreadable';
  }
  return owners.some((o) => o.toLowerCase() === candidate.toLowerCase()) ? 'is-owner' : null;
}
