/**
 * #4217 — adding an ordinary wallet as an owner of a passkey account, as
 * steps the settings screen drives (Security W1–W7). No React here, so each
 * step is tested on its own.
 *
 * - W1: the change is exactly one plain call, `addOwnerWithThreshold` on the
 *   account itself, value 0, never batched (`ownerChangeCallData`).
 * - W2: before anything is built, the new wallet proves it holds its key by
 *   signing a typed message naming the account, the network, the threshold
 *   and an expiry; the app recovers the signer and refuses any other.
 * - W3: the new owner has no code (an ordinary key wallet, or one with an
 *   EIP-7702 delegation); a contract is refused.
 * - W4: refused as owner: the account itself, the passkey signer contract,
 *   any address this passkey controls, and the account's recovery address.
 * - W5: the threshold is the person's choice, 1 or 2, nothing pre-selected.
 * - W6: owners are per network; the screen runs the change network by
 *   network and says where it has not run.
 * - W7: afterwards the full account check is read again from the chain, and
 *   only then is the device record updated.
 */
import { getAddress, recoverTypedDataAddress, zeroAddress, type Hex, type PublicClient, type TypedDataDefinition } from 'viem';
import { checkAccount, type AccountRefusal } from '../../chain/passkey/accountCheck';
import { handleOpsRequest, sendOperation, userOperationHash, type BundlerRoute } from '../../chain/passkey/bundler';
import { SAFE_ABI } from '../../chain/passkey/published';
import { prepareOperation, signOperation, type OperationDraft, type OperationSigners } from '../../chain/passkey/operation';
import { accountAddress, planOwners, type AccountPlan, type AddedOwner } from '../../chain/passkey/safeSetup';
import { operationStatus, type SentOperation } from '../../chain/passkey/tracker';
import { readRecovery, readVaultOf } from '../protection/recoveryState';
import { passkeyControls } from './setup';

type Address = `0x${string}`;

/** How long the new wallet's proof holds. */
export const PROOF_LIFETIME_SECONDS = 10 * 60;

/** What the new wallet signs (W2). The network is in the message, not the
 *  domain, so a wallet on another network can still sign it. */
export function ownerProofTypedData(p: { account: Address; chainId: number; owner: Address; threshold: 1n | 2n; expiry: bigint }) {
  return {
    domain: { name: 'Vaipakam passkey account', version: '1' },
    types: {
      AddOwner: [
        { name: 'account', type: 'address' },
        { name: 'chainId', type: 'uint256' },
        { name: 'owner', type: 'address' },
        { name: 'threshold', type: 'uint256' },
        { name: 'expiry', type: 'uint256' },
      ],
    },
    primaryType: 'AddOwner',
    message: { account: p.account, chainId: BigInt(p.chainId), owner: p.owner, threshold: p.threshold, expiry: p.expiry },
  } as const satisfies TypedDataDefinition;
}

export interface OwnerProof {
  owner: Address;
  threshold: 1n | 2n;
  chainId: number;
  expiry: bigint;
  signature: Hex;
}

/** Why a proof is refused, or null when it holds for this change now. */
export async function proofRefusal(
  proof: OwnerProof,
  want: { account: Address; chainId: number; owner: Address; threshold: 1n | 2n },
  nowSeconds: number,
): Promise<'mismatch' | 'expired' | 'signer' | null> {
  if (proof.chainId !== want.chainId || proof.threshold !== want.threshold || proof.owner.toLowerCase() !== want.owner.toLowerCase()) return 'mismatch';
  if (proof.expiry <= BigInt(nowSeconds)) return 'expired';
  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({ ...ownerProofTypedData({ ...want, expiry: proof.expiry }), signature: proof.signature });
  } catch {
    return 'signer';
  }
  return signer.toLowerCase() === want.owner.toLowerCase() ? null : 'signer';
}

/** An address's code is none, or exactly an EIP-7702 delegation. */
export function isKeyWallet(code: Hex | undefined): boolean {
  if (code === undefined || code === '0x') return true;
  return /^0xef0100[0-9a-fA-F]{40}$/.test(code);
}

/** Why an address cannot be the added owner (W3, W4). */
export type OwnerRefusal = 'is-account' | 'is-signer-contract' | 'same-passkey' | 'contract' | 'recovery' | 'already-owner' | 'unreadable';

/**
 * W3 + W4 on one network, read from its chain. A read that fails refuses:
 * an unknown answer never lets an owner through.
 */
export async function ownerRefusal(
  c: Pick<PublicClient, 'getCode' | 'readContract'>,
  args: { candidate: Address; account: Address; plan: AccountPlan; diamond: Address },
): Promise<OwnerRefusal | null> {
  const { candidate, account, plan } = args;
  const controlled = await passkeyControls(c, candidate, account, plan.key);
  if (controlled === 'is-account' || controlled === 'is-signer-contract' || controlled === 'same-passkey' || controlled === 'unreadable') return controlled;
  if (plan.second !== null && candidate.toLowerCase() === plan.second.toLowerCase()) return 'already-owner';
  try {
    if (!isKeyWallet(await c.getCode({ address: candidate }))) return 'contract';
    const vault = await readVaultOf(c, args.diamond, account);
    if (vault.toLowerCase() !== zeroAddress) {
      const r = await readRecovery(c, vault);
      const hit = (a: Address | null) => a !== null && a.toLowerCase() === candidate.toLowerCase();
      if (hit(r.inForce) || hit(r.pending)) return 'recovery';
    }
  } catch {
    return 'unreadable';
  }
  return null;
}

/** The change as an operation, ready to show and sign. */
export function ownerChangeDraft(
  c: Parameters<typeof prepareOperation>[0],
  args: { chainId: number; plan: AccountPlan; change: AddedOwner; routes: readonly BundlerRoute[] },
): Promise<OperationDraft> {
  return prepareOperation(c, {
    chainId: args.chainId,
    account: accountAddress(args.plan),
    plan: args.plan,
    calls: [],
    deploy: false,
    routes: args.routes,
    // The account's controls before the change: only the passkey signs.
    cosigner: null,
    ownerChange: args.change,
  });
}

export type OwnerChangeOutcome =
  | { kind: 'done' }
  | { kind: 'refused'; refusal: AccountRefusal }
  | { kind: 'failed'; reason: 'expired' | 'call-failed' };

/**
 * Signs and sends the change, waits for the EntryPoint's log of it, then
 * reads the whole account back from the chain with the new owner and
 * threshold (W7). Only `done` means the record may be updated.
 */
export async function runOwnerChange(args: {
  client: Pick<PublicClient, 'getBlockNumber' | 'getBlock' | 'getLogs' | 'getCode' | 'getStorageAt' | 'readContract'>;
  chainId: number;
  plan: AccountPlan;
  change: AddedOwner;
  draft: OperationDraft;
  signers: OperationSigners;
  routes: readonly BundlerRoute[];
  selfSend: (req: { to: Address; data: Hex; hash: Hex }) => Promise<void>;
  /** Told the operation once it is signed, before it is sent, so the
   *  account's next step waits for it (`withOperationSlot`). */
  markSent?: (hash: Hex, op: SentOperation) => void;
  pause?: () => Promise<void>;
}): Promise<OwnerChangeOutcome> {
  const { client, chainId, plan, draft } = args;
  if (draft.kind !== 'owner-change') throw new Error('not an owner change');
  const account = accountAddress(plan);
  const fromBlock = await client.getBlockNumber();
  const signed = await signOperation(draft, args.signers);
  const hash = userOperationHash(chainId, signed);
  const sent: SentOperation = { chainId, account, validUntil: draft.validity.validUntil, fromBlock };
  args.markSent?.(hash, sent);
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
  for (;;) {
    const s = await operationStatus(client, hash, sent);
    if (s.kind === 'expired') return { kind: 'failed', reason: 'expired' };
    if (s.kind === 'included') {
      if (!s.success) return { kind: 'failed', reason: 'call-failed' };
      break;
    }
    await pause();
  }
  const check = await checkAccount(client, account, plan, args.change);
  return check.ok ? { kind: 'done' } : { kind: 'refused', refusal: check.refusal };
}

/** What the chain shows about an added owner on one network. */
export type ChainOwner = { kind: 'none' } | { kind: 'found'; added: AddedOwner } | { kind: 'refused'; why: AccountRefusal['why'] | OwnerRefusal };

/**
 * The added owner as the chain has it (#4217), never as a device recorded
 * it: the record is what this device has shown the person, the chain is
 * what holds. Accepted only in the one shape this app makes: the plan's
 * owners plus exactly one more, at threshold 1 or 2, on an account created
 * without a second signer, that passes the W3 and W4 refusals now, and with
 * which the whole account check passes. Anything else is refused.
 */
export async function readAddedOwner(
  c: Pick<PublicClient, 'getCode' | 'getStorageAt' | 'readContract'>,
  args: { account: Address; plan: AccountPlan; diamond: Address },
): Promise<ChainOwner> {
  const { account, plan } = args;
  const base = await checkAccount(c, account, plan, null);
  if (base.ok) return { kind: 'none' };
  if (base.refusal.why !== 'owners' && base.refusal.why !== 'threshold') return { kind: 'refused', why: base.refusal.why };
  if (plan.second !== null) return { kind: 'refused', why: base.refusal.why };
  let owners: readonly Address[];
  let threshold: bigint;
  try {
    [owners, threshold] = await Promise.all([
      c.readContract({ address: account, abi: SAFE_ABI, functionName: 'getOwners' }) as Promise<readonly Address[]>,
      c.readContract({ address: account, abi: SAFE_ABI, functionName: 'getThreshold' }) as Promise<bigint>,
    ]);
  } catch {
    return { kind: 'refused', why: 'unreadable' };
  }
  const mine = planOwners(plan).map((a) => a.toLowerCase());
  const extra = owners.filter((o) => !mine.includes(o.toLowerCase()));
  if (extra.length !== 1 || owners.length !== mine.length + 1 || (threshold !== 1n && threshold !== 2n)) return { kind: 'refused', why: base.refusal.why };
  const added: AddedOwner = { owner: getAddress(extra[0]!), threshold: threshold === 2n ? 2n : 1n };
  const refused = await ownerRefusal(c, { candidate: added.owner, account, plan, diamond: args.diamond });
  if (refused !== null) return { kind: 'refused', why: refused };
  const full = await checkAccount(c, account, plan, added);
  return full.ok ? { kind: 'found', added } : { kind: 'refused', why: full.refusal.why };
}
