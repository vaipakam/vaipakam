import { useEffect, useState } from 'react';
import { createWalletClient, custom, getAddress, type EIP1193Provider, type PublicClient } from 'viem';
import { useConfig, useConnect, useDisconnect, useAccount } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import { checkAccount } from '../../chain/passkey/accountCheck';
import { bundlerRoutes } from '../../chain/passkey/bundler';
import { confirmer } from '../../chain/passkey/confirm';
import { assertPasskey } from '../../chain/passkey/credential';
import { PASSKEY_CONNECTOR_ID } from '../../chain/passkey/id';
import type { AddedOwner } from '../../chain/passkey/safeSetup';
import { addedOn, planOf, readRecord, withAdded, writeRecord } from '../../chain/passkey/store';
import { SUPPORTED_CHAINS, type SupportedChain } from '../../chain/chains';
import { isMainnetChain, rpcProxyOrigin } from '../../chain/endpoints';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { ownerChangeDraft, ownerProofTypedData, ownerRefusal, PROOF_LIFETIME_SECONDS, proofRefusal, runOwnerChange, type OwnerRefusal } from './ownerChange';

type Address = `0x${string}`;

/** Where the change stands on one network (W6). */
type RowState =
  | { kind: 'reading' }
  | { kind: 'no-account' }
  | { kind: 'ready' }
  | { kind: 'running' }
  | { kind: 'done'; owner: Address; threshold: 1n | 2n }
  | { kind: 'other-owner'; owner: Address }
  | { kind: 'unreadable' }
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
          const added = addedOn(record, ch.chainId);
          const state: RowState =
            code === undefined || code === '0x' ? { kind: 'no-account' } : added !== null ? { kind: 'done', owner: added.owner, threshold: added.threshold } : { kind: 'ready' };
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

  const run = async (ch: SupportedChain) => {
    if (owner === null || threshold === null) return;
    const id = ch.chainId;
    setRow(id, { kind: 'running' });
    try {
      const current = readRecord();
      if (current === null || current.account.toLowerCase() !== account.toLowerCase()) throw new Error('This device no longer holds this passkey account.');
      const plan = planOf(current);
      const c = getPublicClient(config, { chainId: id }) as PublicClient | undefined;
      if (!c) throw new Error('No network client.');
      const existing = addedOn(current, id);
      if (existing !== null) {
        setRow(id, { kind: 'other-owner', owner: existing.owner });
        return;
      }
      // The account as it stands, from the chain (C3), before anything else.
      const before = await checkAccount(c, account, plan, null);
      if (!before.ok) throw new Error(format('passkey.refused', { why: before.refusal.why }));
      // W3 + W4.
      const refused = await ownerRefusal(c, { candidate: owner, account, plan, diamond: ch.diamondAddress });
      if (refused !== null) throw new Error(text(REFUSAL_KEY[refused]));
      // W2: the new wallet proves it holds its key, for this change only.
      const eth = (globalThis as { ethereum?: EIP1193Provider }).ethereum;
      if (!eth) throw new Error(text('passkey.secondNone'));
      const now = Number((await c.getBlock()).timestamp);
      const expiry = BigInt(now + PROOF_LIFETIME_SECONDS);
      const wallet = createWalletClient({ account: owner, transport: custom(eth) });
      const signature = await wallet.signTypedData({ account: owner, ...ownerProofTypedData({ account, chainId: id, owner, threshold, expiry }) });
      const bad = await proofRefusal({ owner, threshold, chainId: id, expiry, signature }, { account, chainId: id, owner, threshold }, now);
      if (bad !== null) throw new Error(text('passkey.ownerProofRefused'));
      // W1: the one call, shown before the passkey is asked (C5).
      const change: AddedOwner = { owner, threshold };
      const routes = bundlerRoutes(id, import.meta.env.VITE_PASSKEY_BUNDLERS, rpcProxyOrigin(import.meta.env), isMainnetChain(id));
      const draft = await ownerChangeDraft(c, { chainId: id, plan, change, routes });
      if (!(await confirmer().operation({ draft, relayAvailable: routes.length > 0, second: null }))) {
        setRow(id, { kind: 'ready' });
        return;
      }
      const outcome = await runOwnerChange({
        client: c,
        chainId: id,
        plan,
        change,
        draft,
        routes,
        signers: { passkey: async (h) => (await assertPasskey(h, current.credentialId)).signature, second: null },
        selfSend: (req) => confirmer().selfSend({ chainId: id, ...req }),
      });
      if (outcome.kind === 'refused') throw new Error(format('passkey.refused', { why: outcome.refusal.why }));
      if (outcome.kind === 'failed') throw new Error(text(outcome.reason === 'expired' ? 'passkey.expired' : 'passkey.callFailed'));
      // W7: read back and passed; only now does the device record change.
      const latest = readRecord() ?? current;
      writeRecord(withAdded(latest, id, change));
      setRow(id, { kind: 'done', owner, threshold });
      // The connected provider was built from the old record: connect again
      // so every later step checks and signs with the new owners.
      if (connector?.id === PASSKEY_CONNECTOR_ID) {
        const c2 = connectors.find((x) => x.id === PASSKEY_CONNECTOR_ID);
        await disconnectAsync({ connector });
        if (c2) await connectAsync({ connector: c2, chainId: connectedChain ?? id });
      }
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
      case 'unreadable':
        return text('passkey.ownerRowUnreadable');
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
              {(r?.kind === 'ready' || r?.kind === 'failed') && (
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
