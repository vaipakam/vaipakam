import { useEffect, useState } from 'react';
import { createWalletClient, custom, getAddress, type EIP1193Provider, type PublicClient } from 'viem';
import { useConfig, useConnect, useDisconnect, useAccount } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { bundlerRoutes } from '../../chain/passkey/bundler';
import { confirmer } from '../../chain/passkey/confirm';
import { assertPasskey } from '../../chain/passkey/credential';
import { PASSKEY_CONNECTOR_ID } from '../../chain/passkey/id';
import { withOperationSlot } from '../../chain/passkey/slot';
import type { AddedOwner } from '../../chain/passkey/safeSetup';
import { addedOn, planOf, readRecord, withAdded, writeRecord } from '../../chain/passkey/store';
import { SUPPORTED_CHAINS, type SupportedChain } from '../../chain/chains';
import { isMainnetChain, rpcProxyOrigin } from '../../chain/endpoints';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { ownerChangeDraft, ownerProofTypedData, ownerRefusal, PROOF_LIFETIME_SECONDS, proofRefusal, readAddedOwner, runOwnerChange, type ChainOwner, type OwnerRefusal } from './ownerChange';
import { requireKnownDelegation } from '../tx/delegation';

type Address = `0x${string}`;

/** Where the change stands on one network (W6). */
type RowState =
  | { kind: 'reading' }
  | { kind: 'no-account' }
  | { kind: 'ready' }
  | { kind: 'running' }
  | { kind: 'done'; owner: Address; threshold: 1n | 2n }
  | { kind: 'other-owner'; owner: Address }
  | { kind: 'on-chain'; owner: Address; threshold: 1n | 2n }
  | { kind: 'differs'; why: string }
  | { kind: 'unreadable' }
  /** #3434: the new owner's delegation could not be read; said before its
   *  wallet is asked for the proof, and the person chooses to go on. */
  | { kind: 'delegation-unread'; owner: Address }
  | { kind: 'failed'; message: string };

const REFUSAL_KEY: Record<OwnerRefusal, CopyKey> = {
  'is-account': 'passkey.ownerIsAccount',
  'is-signer-contract': 'passkey.ownerIsSigner',
  'same-passkey': 'passkey.ownerSamePasskey',
  contract: 'passkey.ownerContract',
  recovery: 'passkey.ownerRecovery',
  'already-owner': 'passkey.ownerAlready',
  unreadable: 'passkey.ownerUnreadable',
};

/**
 * #4217 — add an ordinary wallet as an owner of the passkey account, one
 * network at a time (Security W1–W7). Offered only for an account created
 * without a second signer, and only one added owner per network.
 */
export function AddOwner() {
  const { text, format } = useCopy();
  const config = useConfig();
  const { connector, chainId: connectedChain } = useAccount();
  const { connectAsync, connectors } = useConnect();
  const { disconnectAsync } = useDisconnect();
  const record = readRecord();
  const [owner, setOwner] = useState<Address | null>(null);
  const [threshold, setThreshold] = useState<1n | 2n | null>(null);
  const [rows, setRows] = useState<Record<number, RowState>>({});
  const [note, setNote] = useState<string | null>(null);

  const account = record?.account ?? null;
  const setRow = (id: number, r: RowState) => setRows((all) => ({ ...all, [id]: r }));

  // What each network's chain shows now: whether the account exists there,
  // and whether this device already recorded an owner added there.
  useEffect(() => {
    if (record === null) return;
    let live = true;
    for (const ch of SUPPORTED_CHAINS) {
      void (async () => {
        try {
          const c = getPublicClient(config, { chainId: ch.chainId }) as PublicClient | undefined;
          if (!c) throw new Error('no client');
          const code = await c.getCode({ address: record.account });
          const state: RowState =
            code === undefined || code === '0x'
              ? { kind: 'no-account' }
              : rowFromChain(await readAddedOwner(c, { account: record.account, plan: planOf(record), diamond: ch.diamondAddress }), addedOn(record, ch.chainId));
          if (live) setRow(ch.chainId, state);
        } catch {
          if (live) setRow(ch.chainId, { kind: 'unreadable' });
        }
      })();
    }
    return () => {
      live = false;
    };
  }, [config, record?.account]); // eslint-disable-line react-hooks/exhaustive-deps

  if (record === null || account === null || record.second !== null) return null;

  /** Records `added` on this device for one network, after the person has
   *  seen it, and connects again so later steps use it. */
  const recordAdded = async (id: number, added: AddedOwner) => {
    const latest = readRecord();
    if (latest === null || latest.account.toLowerCase() !== account.toLowerCase()) throw new Error('This device no longer holds this passkey account.');
    writeRecord(withAdded(latest, id, added));
    setRow(id, { kind: 'done', owner: added.owner, threshold: added.threshold });
    // The connected provider was built from the old record: connect again
    // so every later step checks and signs with the new owners.
    if (connector?.id === PASSKEY_CONNECTOR_ID) {
      const c2 = connectors.find((x) => x.id === PASSKEY_CONNECTOR_ID);
      await disconnectAsync({ connector });
      if (c2) await connectAsync({ connector: c2, chainId: connectedChain ?? id });
    }
  };

  const pickWallet = async () => {
    setNote(null);
    const eth = (globalThis as { ethereum?: EIP1193Provider }).ethereum;
    if (!eth) {
      setNote(text('passkey.secondNone'));
      return;
    }
    try {
      const [a] = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
      if (a) setOwner(getAddress(a));
    } catch (e) {
      setNote(format('passkey.failed', { reason: refusalFromError(e).reason }));
    }
  };

  /** `goOnFor`: the wallet whose unread delegation the person has seen on
   *  this network and chose to go on with, for this run only. A different
   *  wallet picked since is checked and stated again. */
  const run = async (ch: SupportedChain, goOnFor: Address | null = null) => {
    if (owner === null || threshold === null) return;
    const id = ch.chainId;
    setRow(id, { kind: 'running' });
    try {
      const current = readRecord();
      if (current === null || current.account.toLowerCase() !== account.toLowerCase()) throw new Error('This device no longer holds this passkey account.');
      const plan = planOf(current);
      const c = getPublicClient(config, { chainId: id }) as PublicClient | undefined;
      if (!c) throw new Error('No network client.');
      // The account as it stands, from the chain (C3), before anything else.
      // An owner already there (added from another device, or by a run whose
      // read-back failed) is never added again: the same one is recorded,
      // another one is shown.
      const before = await readAddedOwner(c, { account, plan, diamond: ch.diamondAddress });
      if (before.kind === 'refused') throw new Error(format('passkey.refused', { why: before.why }));
      if (before.kind === 'found') {
        if (before.added.owner.toLowerCase() === owner.toLowerCase() && before.added.threshold === threshold) await recordAdded(id, before.added);
        else setRow(id, { kind: 'other-owner', owner: before.added.owner });
        return;
      }
      // W3 + W4.
      const refused = await ownerRefusal(c, { candidate: owner, account, plan, diamond: ch.diamondAddress });
      if (refused !== null) throw new Error(text(REFUSAL_KEY[refused]));
      // W2: the new wallet proves it holds its key, for this change only.
      const eth = (globalThis as { ethereum?: EIP1193Provider }).ethereum;
      if (!eth) throw new Error(text('passkey.secondNone'));
      const now = Number((await c.getBlock()).timestamp);
      const expiry = BigInt(now + PROOF_LIFETIME_SECONDS);
      // #3434: no proof from a wallet delegated to a contract not confirmed
      // here. One whose code could not be read is stated before its wallet
      // is asked for the proof, and again in the confirmation.
      const unreadDelegation = (await requireKnownDelegation((a) => c.getCode(a), id, owner)) ? [owner] : [];
      if (unreadDelegation.length > 0 && (goOnFor === null || goOnFor.toLowerCase() !== owner.toLowerCase())) {
        setRow(id, { kind: 'delegation-unread', owner });
        return;
      }
      const wallet = createWalletClient({ account: owner, transport: custom(eth) });
      const signature = await wallet.signTypedData({ account: owner, ...ownerProofTypedData({ account, chainId: id, owner, threshold, expiry }) });
      const proof = { owner, threshold, chainId: id, expiry, signature };
      const want = { account, chainId: id, owner, threshold };
      // The proof is checked against the chain's time when it is used, not
      // when it was asked for: a prompt left open past the expiry fails.
      const chainNow = async () => Number((await c.getBlock()).timestamp);
      if ((await proofRefusal(proof, want, await chainNow())) !== null) throw new Error(text('passkey.ownerProofRefused'));
      // W1: the one call, shown before the passkey is asked (C5).
      const change: AddedOwner = { owner, threshold };
      const routes = bundlerRoutes(id, import.meta.env.VITE_PASSKEY_BUNDLERS, rpcProxyOrigin(import.meta.env), isMainnetChain(id));
      // The account's one operation slot, shared with the connector's steps:
      // the change waits for any step still pending, and the next step waits
      // for the change (they would carry the same nonce).
      const clientOf = (cid: number) => getPublicClient(config, { chainId: cid }) as PublicClient;
      const outcome = await withOperationSlot(account, clientOf, async (markSent) => {
        const draft = await ownerChangeDraft(c, { chainId: id, plan, change, routes });
        if (!(await confirmer().operation({ draft, relayAvailable: routes.length > 0, second: null, unreadDelegation }))) return null;
        if ((await proofRefusal(proof, want, await chainNow())) !== null) throw new Error(text('passkey.ownerProofRefused'));
        return runOwnerChange({
          client: c,
          chainId: id,
          plan,
          change,
          draft,
          routes,
          signers: { passkey: async (h) => (await assertPasskey(h, current.credentialId)).signature, second: null },
          selfSend: (req) => confirmer().selfSend({ chainId: id, ...req }),
          markSent,
        });
      });
      if (outcome === null) {
        setRow(id, { kind: 'ready' });
        return;
      }
      if (outcome.kind === 'refused') throw new Error(format('passkey.refused', { why: outcome.refusal.why }));
      if (outcome.kind === 'failed') throw new Error(text(outcome.reason === 'expired' ? 'passkey.expired' : 'passkey.callFailed'));
      // W7: read back and passed; only now does the device record change.
      // A read that failed after the change was sent leaves the row failed;
      // trying again reads the owner from the chain and records it.
      await recordAdded(id, change);
    } catch (e) {
      setRow(id, { kind: 'failed', message: e instanceof Error && e.message ? e.message : format('passkey.failed', { reason: refusalFromError(e).reason }) });
    }
  };

  const rowText = (ch: SupportedChain, r: RowState | undefined): string => {
    switch (r?.kind ?? 'reading') {
      case 'reading':
        return text('passkey.ownerRowReading');
      case 'no-account':
        return text('passkey.ownerRowNoAccount');
      case 'ready':
        return text('passkey.ownerRowNotDone');
      case 'running':
        return text('passkey.ownerRowRunning');
      case 'done':
        return format('passkey.ownerRowDone', { owner: (r as { owner: Address }).owner, threshold: String((r as { threshold: bigint }).threshold) });
      case 'other-owner':
        return format('passkey.ownerRowOther', { owner: (r as { owner: Address }).owner });
      case 'on-chain':
        return format('passkey.ownerRowOnChain', { owner: (r as { owner: Address }).owner, threshold: String((r as { threshold: bigint }).threshold) });
      case 'differs':
        return format('passkey.refused', { why: (r as { why: string }).why });
      case 'unreadable':
        return text('passkey.ownerRowUnreadable');
      case 'delegation-unread':
        return format('passkey.ownerRowDelegationUnread', { owner: (r as { owner: Address }).owner, network: ch.name });
      case 'failed':
        return (r as { message: string }).message;
    }
    return ch.name;
  };

  return (
    <section aria-labelledby="passkey-add-owner" data-testid="passkey-add-owner">
      <h3 id="passkey-add-owner">{text('passkey.ownerTitle')}</h3>
      <p className="tier-a">{text('passkey.ownerLead')}</p>
      <p className="actions">
        <button type="button" className="btn" onClick={() => void pickWallet()} data-testid="passkey-owner-pick">
          {owner === null ? text('passkey.ownerPick') : format('passkey.ownerPicked', { owner })}
        </button>
      </p>
      {note && <p className="tier-b">{note}</p>}
      <fieldset>
        <legend className="tier-b">{text('passkey.ownerThreshold')}</legend>
        <label className="tier-a">
          <input type="radio" name="passkey-owner-threshold" checked={threshold === 1n} onChange={() => setThreshold(1n)} data-testid="passkey-owner-threshold-1" />{' '}
          {text('passkey.ownerThreshold1')}
        </label>
        <label className="tier-a">
          <input type="radio" name="passkey-owner-threshold" checked={threshold === 2n} onChange={() => setThreshold(2n)} data-testid="passkey-owner-threshold-2" />{' '}
          {text('passkey.ownerThreshold2')}
        </label>
      </fieldset>
      <p className="tier-a">{text('passkey.ownerPerNetwork')}</p>
      <ul className="consequences">
        {SUPPORTED_CHAINS.map((ch) => {
          const r = rows[ch.chainId];
          return (
            <li key={ch.chainId} data-testid={`passkey-owner-row-${ch.chainId}`}>
              <strong>{ch.name}</strong>: {rowText(ch, r)}{' '}
              {r?.kind === 'on-chain' && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => void recordAdded(ch.chainId, { owner: r.owner, threshold: r.threshold }).catch((e) => setRow(ch.chainId, { kind: 'failed', message: e instanceof Error ? e.message : String(e) }))}
                  data-testid={`passkey-owner-record-${ch.chainId}`}
                >
                  {text('passkey.ownerRecord')}
                </button>
              )}
              {r?.kind === 'delegation-unread' && (
                <button type="button" className="btn" disabled={owner === null || threshold === null} onClick={() => void run(ch, r.owner)} data-testid={`passkey-owner-run-anyway-${ch.chainId}`}>
                  {format('passkey.ownerRunAnyway', { network: ch.name })}
                </button>
              )}
              {(r?.kind === 'ready' || r?.kind === 'failed' || r?.kind === 'delegation-unread') && (
                <button type="button" className="btn" disabled={owner === null || threshold === null} onClick={() => void run(ch)} data-testid={`passkey-owner-run-${ch.chainId}`}>
                  {format('passkey.ownerRun', { network: ch.name })}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A row's state from what the chain shows and what this device recorded. */
function rowFromChain(chain: ChainOwner, recorded: AddedOwner | null): RowState {
  if (chain.kind === 'none') return { kind: 'ready' };
  if (chain.kind === 'refused') return chain.why === 'unreadable' ? { kind: 'unreadable' } : { kind: 'differs', why: chain.why };
  const a = chain.added;
  if (recorded !== null && recorded.owner.toLowerCase() === a.owner.toLowerCase() && recorded.threshold === a.threshold) return { kind: 'done', owner: a.owner, threshold: a.threshold };
  return { kind: 'on-chain', owner: a.owner, threshold: a.threshold };
}
