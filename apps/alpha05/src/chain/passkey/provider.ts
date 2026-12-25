/**
 * #4203 — the passkey account as an ordinary wallet provider (EIP-1193), so
 * every flow in the app sends and signs through it unchanged.
 *
 * - `eth_sendTransaction` becomes one operation: built, shown in the app's
 *   confirmation (C5), signed by the passkey (and the second signer with
 *   choice 3), and handed to a relay, or, with none, offered as a plain
 *   transaction any ordinary wallet can send. It returns the operation's
 *   hash, which the tracker follows on chain whoever sends it.
 * - `personal_sign` / `eth_signTypedData_v4` return the account's own
 *   signature (ERC-1271): the owners sign the account's `SafeMessage` over
 *   the message's hash, and contracts check it against the account.
 * - Before the first step on a network, the account is checked from that
 *   network's chain (C3); a network where it fails is refused.
 * - Reads are forwarded to the network's own client.
 */
import { hashMessage, hashTypedData, hexToBytes, isAddress, isHex, type Hex, type PublicClient, type TypedDataDefinition } from 'viem';
import { safeMessageHash } from '@vaipakam/lib/accountSignature';
import { gasLimitFromEstimate } from '@vaipakam/lib/gasLimit';
import { checkAccount, type AccountRefusal } from './accountCheck';
import { handleOpsRequest, sendOperation, userOperationHash, type BundlerRoute } from './bundler';
import { DeclinedInApp, confirmer } from './confirm';
import { prepareOperation, signOperation, type OperationSigners } from './operation';
import { PINNED } from './published';
import { encodeWebAuthnSignature, packSafeSignatures, type OwnerSignature, type WebAuthnSignature } from './safeOp';
import { addedOn, planOf, type PasskeyAccountRecord } from './store';
import { cosigner } from './safeSetup';
import { PasskeyRefusal } from './errors';
import { blocksSigning, readDelegation } from '../delegation';
import { withOperationSlot } from './slot';
import { markNotSent } from '../../shared/tx/submission';
import { type SentOperation } from './tracker';

type Address = `0x${string}`;

export { PasskeyRefusal };

/** Refused: the account on this network is not the one this app built. */
export class AccountNotVerified extends PasskeyRefusal {
  readonly refusal: AccountRefusal;
  constructor(chainId: number, refusal: AccountRefusal) {
    super(
      // No code yet: the account is created by its setup on this network
      // (the step that also creates its vault), and nothing it signs could
      // be checked by a contract before then (#4203).
      refusal.why === 'no-account'
        ? `The passkey account is not set up on this network (chain ${chainId}) yet, so nothing was signed. Finish setting up the account first: on this network, send its address a little of the network's coin, then choose “Find my account with a passkey” in the passkey sign-in to complete the setup.`
        : `The passkey account on this network (chain ${chainId}) did not pass the app's check (${refusal.why}), so nothing was signed.`,
    );
    this.name = 'AccountNotVerified';
    this.refusal = refusal;
  }
}

/** The second signer of choice 3: an ordinary wallet that signs typed data. */
export interface SecondSigner {
  address: Address;
  signTypedData(typedData: TypedDataDefinition): Promise<Hex>;
}

export interface PasskeyProviderDeps {
  record: PasskeyAccountRecord;
  chainId(): number;
  setChainId(id: number): void;
  supported(id: number): boolean;
  client(chainId: number): PublicClient;
  routes(chainId: number): BundlerRoute[];
  passkey(challenge: Hex): Promise<WebAuthnSignature>;
  /** The co-signing wallet `address` (choice 3's second signer, or an owner
   *  added at threshold 2), connected; refuses when it is not. */
  second(address: Address): Promise<SecondSigner>;
}

export interface PasskeyProvider {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A message's bytes as text when they are printable UTF-8, else as hex, so
 *  the confirmation never shows garbled bytes as if they were words. */
export function readableText(message: Hex): string {
  try {
    const t = new TextDecoder('utf-8', { fatal: true }).decode(hexToBytes(message));
    return /^[\P{Cc}\n\r\t]*$/u.test(t) ? t : message;
  } catch {
    return message;
  }
}

export function createPasskeyProvider(d: PasskeyProviderDeps): PasskeyProvider {
  const account = d.record.account;
  const plan = planOf(d.record);
  // Read from the chain before every step, never remembered (C3): a state
  // that changed since the last step is caught before the next signature.
  async function verify(chainId: number): Promise<void> {
    const res = await checkAccount(d.client(chainId), account, plan, addedOn(d.record, chainId));
    if (!res.ok) throw new AccountNotVerified(chainId, res.refusal);
  }

  const cosignerOn = (chainId: number) => cosigner(plan, addedOn(d.record, chainId));

  /**
   * #3434: the co-signer is a key wallet. One delegated to a contract its
   * owner has not confirmed here signs nothing for the account. Read before
   * the confirmation, so a delegation that could not be read is stated there.
   */
  async function cosignerDelegation(chainId: number): Promise<Address[]> {
    const co = cosignerOn(chainId);
    if (co === null) return [];
    const s = await readDelegation((a) => d.client(chainId).getCode(a), chainId, co);
    if (blocksSigning(s)) {
      throw new PasskeyRefusal(`The co-signing wallet is delegated to a contract you have not confirmed here (${s.delegate}), so nothing was signed. If you set it up, connect that wallet in this app and confirm it in the wallet notice.`);
    }
    return s.kind === 'unread' ? [co] : [];
  }

  async function signers(chainId: number): Promise<OperationSigners> {
    const want = cosignerOn(chainId);
    const second = want === null ? null : await d.second(want);
    if (second !== null && !same(second.address, want!)) throw new PasskeyRefusal('The connected wallet is not this account’s co-signer.');
    return {
      passkey: d.passkey,
      second: second === null ? null : { address: second.address, signTypedData: (td) => second.signTypedData(td as TypedDataDefinition) },
    };
  }

  // One operation at a time per account, shared with the owner change
  // (`slot.ts`): a second draft would carry the same nonce.
  async function sendTransaction(tx: { from?: string; to?: string; value?: string; data?: string; gas?: string }): Promise<Hex> {
    if (tx.from !== undefined && !same(tx.from, account)) throw new PasskeyRefusal('That step is from another account.');
    // Only a signed operation can go out, so an error before that point is
    // marked: nothing was handed over. After it, the outcome is unknown.
    let signed = false;
    try {
      return await withOperationSlot(account, d.client, (sent) =>
        sendOne(tx, (hash, op) => {
          signed = true;
          sent(hash, op);
        }),
      );
    } catch (e) {
      throw signed ? e : markNotSent(e);
    }
  }

  async function sendOne(tx: { to?: string; value?: string; data?: string; gas?: string }, markSent: (hash: Hex, op: SentOperation) => void): Promise<Hex> {
    if (tx.to === undefined || !isAddress(tx.to)) throw new PasskeyRefusal('A passkey account cannot create a contract.');
    const chainId = d.chainId();
    await verify(chainId);
    const c = d.client(chainId);
    const routes = d.routes(chainId);
    const fromBlock = await c.getBlockNumber();
    const call = { to: tx.to as Address, value: tx.value ? BigInt(tx.value) : 0n, data: (tx.data ?? '0x') as Hex };
    // The step's own gas: the app's margined limit when it sent one, else an
    // estimate made here as the account, with the same margin.
    const callGas = tx.gas !== undefined ? BigInt(tx.gas) : gasLimitFromEstimate(await c.estimateGas({ account, ...call }));
    const co = cosignerOn(chainId);
    const draft = await prepareOperation(c, { chainId, account, plan, calls: [call], deploy: false, routes, callGas, cosigner: co });
    const unreadDelegation = await cosignerDelegation(chainId);
    const ui = confirmer();
    if (!(await ui.operation({ draft, relayAvailable: routes.length > 0, second: co, unreadDelegation }))) throw new DeclinedInApp();
    const signed = await signOperation(draft, await signers(chainId));
    const hash = userOperationHash(chainId, signed);
    const sent: SentOperation = { chainId, account, validUntil: draft.validity.validUntil, fromBlock };
    markSent(hash, sent);
    let relayed = false;
    if (routes.length > 0) {
      try {
        await sendOperation(routes, signed);
        relayed = true;
      } catch {
        // Every relay refused: the signed operation is still good until it
        // expires, and any ordinary wallet can send it.
      }
    }
    // The EntryPoint repays the account itself, so the sending wallet pays
    // the network fee and the account keeps its coin.
    if (!relayed) await ui.selfSend({ chainId, hash, ...handleOpsRequest(signed, account) });
    return hash;
  }

  async function signHash(hash: Hex): Promise<Hex> {
    const chainId = d.chainId();
    await verify(chainId);
    const messageHash = safeMessageHash(chainId, account, hash);
    const s = await signers(chainId);
    const sigs: OwnerSignature[] = [{ owner: PINNED.sharedSigner.address, kind: 'contract', data: encodeWebAuthnSignature(await s.passkey(messageHash)) }];
    const co = cosignerOn(chainId);
    if (s.second !== null && co !== null) {
      const second = await d.second(co);
      const data = await second.signTypedData({
        domain: { chainId, verifyingContract: account },
        types: { SafeMessage: [{ name: 'message', type: 'bytes' }] },
        primaryType: 'SafeMessage',
        message: { message: hash },
      });
      sigs.push({ owner: second.address, kind: 'ecdsa', data });
    }
    return packSafeSignatures(sigs);
  }

  async function confirmMessage(preview: string): Promise<void> {
    const chainId = d.chainId();
    const unreadDelegation = await cosignerDelegation(chainId);
    if (!(await confirmer().message({ chainId, preview, unreadDelegation }))) throw new DeclinedInApp();
  }

  return {
    async request({ method, params }) {
      const p = (params ?? []) as unknown[];
      switch (method) {
        case 'eth_accounts':
        case 'eth_requestAccounts':
          return [account];
        case 'eth_chainId':
          return `0x${d.chainId().toString(16)}`;
        case 'wallet_switchEthereumChain': {
          const id = Number.parseInt(String((p[0] as { chainId?: string })?.chainId ?? ''), 16);
          if (!d.supported(id)) throw new PasskeyRefusal('That network is not one the app runs on.', 4902);
          await verify(id);
          d.setChainId(id);
          return null;
        }
        case 'eth_sendTransaction':
          return sendTransaction((p[0] ?? {}) as Parameters<typeof sendTransaction>[0]);
        case 'personal_sign': {
          const [message, from] = p as [string, string];
          if (!same(from, account)) throw new PasskeyRefusal('That message is for another account.');
          const text = isHex(message) ? readableText(message) : message;
          await confirmMessage(text);
          return signHash(isHex(message) ? hashMessage({ raw: message }) : hashMessage(message));
        }
        case 'eth_signTypedData_v4': {
          const [from, json] = p as [string, string];
          if (!same(from, account)) throw new PasskeyRefusal('That message is for another account.');
          const td = JSON.parse(json) as TypedDataDefinition & { types: Record<string, unknown> };
          const { EIP712Domain: _domain, ...types } = td.types;
          const typed = { ...td, types } as TypedDataDefinition;
          if (td.domain?.chainId !== undefined && Number(td.domain.chainId) !== d.chainId()) throw new PasskeyRefusal('That message is for another network.');
          await confirmMessage(json);
          return signHash(hashTypedData(typed));
        }
        case 'eth_sign':
        case 'eth_signTransaction':
        case 'eth_sendRawTransaction':
        case 'wallet_sendCalls':
          throw new PasskeyRefusal(`${method} is not available for a passkey account.`, 4200);
        default:
          return d.client(d.chainId()).request({ method, params } as never);
      }
    },
  };
}
