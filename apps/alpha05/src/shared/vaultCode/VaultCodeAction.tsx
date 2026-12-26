import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { Log } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { answerOrNull } from '../reads/answer';
import type { LegOutcome } from '../tx/outcome';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { signTypedDataFor } from '../tx/walletGuard';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { formatUtc } from '../ui/format';
import { useNow } from '../ui/useNow';
import {
  BEACON,
  CANCEL_PIN_TYPES,
  PIN_CHANGE_TYPES,
  needsSignature,
  pinCall,
  pinRecorded,
  pinRefusals,
  pinSignatureExpiry,
  pinTarget,
  readBeaconDomain,
  readVaultCodeFacts,
  type PinAction,
  type PinRefusal,
  type VaultCodeFacts,
} from './vaultCode';
import { pinReceipt, pinWhat, type PinReview } from './vaultCodeReceipt';

type Hex = `0x${string}`;
type Copy = ReturnType<typeof useCopy>;

/** The store key the vault code choice keeps its state under: one at a time. */
export const VAULT_CODE_KEY = 'vault.code';

export function useVaultCodeHeld(): { action: PinAction | null; inFlight: boolean; open: (a: PinAction | null) => void } {
  const entry = useTxEntry(VAULT_CODE_KEY);
  const [action, setAction] = useStoredValue<PinAction>(`${VAULT_CODE_KEY}:action`);
  return { action, inFlight: holdsFlow(entry.phase), open: setAction };
}

/** A refusal in the reader's words. */
export function refusalText(r: PinRefusal, copy: Pick<Copy, 'text' | 'format'>): string {
  if (r.key === 'vaultCode.notDue' || r.key === 'vaultCode.cooldown') return copy.format(r.key, { at: formatUtc(r.at) });
  return copy.text(r.key);
}

/** The facts a review compares, so a change on the chain while it is open is
 *  caught before the send. */
const factsKey = (f: VaultCodeFacts) =>
  JSON.stringify([f.vault, f.beacon, f.current, f.resolved, f.pinned, f.pinnedStatus, f.pinDelay, f.pendingPin ?? null, f.posture, f.paused]);

/**
 * #3422 — one choice over the vault's code version: keep the version it runs
 * now, update a kept version to the current one, follow the current version
 * again, cancel a change still waiting, or apply one that is due. The review
 * states the version before and after and when it takes effect. A signed
 * choice reads the registry's signing details and the vault's signing count
 * right before the wallet signs, the protocol's dry run checks the signed
 * call, and only then is it sent; the finish card says what the registry
 * recorded, from the transaction's own events.
 */
export function VaultCodeActionFlow({ chain, own, action, onClose }: { chain: SupportedChain; own: OwnStateClient; action: PinAction; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<PinReview>(`${VAULT_CODE_KEY}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(VAULT_CODE_KEY);
  const sameChoice = (r: PinReview | null) => r !== null && r.action === action;

  const read = async (who: string): Promise<PinReview> => {
    const facts = await own.read((c) => readVaultCodeFacts(c, diamond, account)).then((x) => x.value);
    return { action, facts, identity: who, readAt: Date.now() };
  };

  const tx = useTrackedTx({
    key: VAULT_CODE_KEY,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no vault code choice under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'VaultCodeStopped', reason, reopensAt: null, remedy: null });
      };
      const f = review.facts;
      if (f.vault === null || f.beacon === null) return stop(text(f.beacon === null ? 'vaultCode.noRegistry' : 'vaultCode.noVault'));
      const where = { account, vault: f.vault, beacon: f.beacon };
      const target = pinTarget(action, f);
      let signature: Hex | null = null;
      let expiry: bigint | null = null;
      const steps = needsSignature(action) ? 2 : 1;
      if (needsSignature(action)) {
        // The signing details and the vault's count are read right before the
        // wallet signs, from the registry, so a review left open never signs
        // a used count.
        // The expiry is counted from the chain's own clock, read here too.
        const { domain, nonce, chainNow } = await own
          .read(async (c) => ({
            domain: await readBeaconDomain(c, f.beacon!),
            nonce: await answerOrNull(c.readContract({ address: f.beacon!, abi: BEACON, functionName: 'nonces', args: [f.vault] }) as Promise<bigint>),
            chainNow: await answerOrNull(c.getBlock().then((b) => b.timestamp)),
          }))
          .then((x) => x.value);
        // The registry's own domain must name this registry on this network,
        // or the wallet would sign for somewhere else.
        if (domain === null || domain.chainId !== chain.chainId || domain.verifyingContract.toLowerCase() !== f.beacon.toLowerCase()) return stop(text('vaultCode.domainUnread'));
        // A keep or an update signs the version it names, never a default:
        // an unread version must not become a signed "follow the current one".
        if ((action === 'pin' || action === 'update') && target === null) return stop(text('vaultCode.unread'));
        if (nonce === null) return stop(text('vaultCode.nonceUnread'));
        if (chainNow === null) return stop(text('vaultCode.clockUnread'));
        expiry = pinSignatureExpiry(chainNow);
        setStep(format('flow.stepOf', { n: '1', total: String(steps), what: text('vaultCode.stepSign') }));
        signature =
          action === 'cancel'
            ? await signTypedDataFor(config, chain.chainId, { account, domain, types: CANCEL_PIN_TYPES, primaryType: 'CancelPin', message: { vault: f.vault, nonce, expiry } })
            : await signTypedDataFor(config, chain.chainId, {
                account,
                domain,
                types: PIN_CHANGE_TYPES,
                primaryType: 'PinChange',
                message: { vault: f.vault, target: BigInt(action === 'unpin' ? 0 : target!), nonce, expiry },
              });
      }
      const call = pinCall(action, where, diamond, target, signature, expiry);
      const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
      if (dry.kind === 'reverted') return stop(format('vaultCode.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: String(steps), total: String(steps), what: text('vaultCode.stepSend') }));
      return sendWrite(config, { ...call, chainId: chain.chainId, account } as never);
    },
    measure: async (receipt) => (review ? measurePin(review, receipt.logs, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await read(identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  useReviewRefresh<PinReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && sameChoice(review),
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => a.action === b.action,
    changed: (before, next) => (factsKey(before.facts) !== factsKey(next.facts) ? text('vaultCode.changed') : null),
    setReview,
    tx,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (!sameChoice(review) || review!.identity !== identity) {
      setReview(null);
      let live = true;
      read(identity).then(
        (next) => {
          if (!live) return;
          setLoadError(null);
          setReview(next);
        },
        (e: unknown) => {
          if (live) setLoadError(refusalFromError(e).reason);
        },
      );
      return () => {
        live = false;
      };
    }
    // Opened once per choice; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action]);

  const nowMs = useNow(1000);
  const blockersOf = (r: PinReview) => pinRefusals(action, r.facts, r.facts.chainNow + Math.max(0, Math.floor((nowMs - r.facts.readAt) / 1000))).map((x) => refusalText(x, copy));

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: PinReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const changed = factsKey(review.facts) !== factsKey(next.facts);
    if (current()) setReview(next);
    if (changed) return { kind: 'changed', what: text('vaultCode.changed') };
    const blockers = blockersOf(next);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'VaultCodeBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const blockers = review ? blockersOf(review) : [];
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate">
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            <WhyLink summaryKey="vaultCode.whySummary" detailKey="vaultCode.why" />
          </div>
        ),
      }
    : undefined;

  const close = () => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid="vault-code-panel" data-action={action}>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review && sameChoice(review) ? pinReceipt(review, copy) : null}
        recheck={recheck}
        describeAsset={() => null}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}

/** What the transaction's record shows the choice did, as the finish card's
 *  legs. */
export function measurePin(r: PinReview, logs: readonly Log[], copy: Pick<Copy, 'text' | 'format'>): LegOutcome[] {
  const { text, format } = copy;
  const f = r.facts;
  if (f.vault === null || f.beacon === null) return [{ status: 'unknown', label: text('vaultCode.legNone'), reason: text('vaultCode.noVault') }];
  const rec = pinRecorded(logs, f.beacon, f.vault);
  const target = r.action === 'cancel' || r.action === 'apply' ? (f.pendingPin?.target ?? null) : pinTarget(r.action, f);
  const want = (t: number) => (t === 0 ? text('vaultCode.legUnpinned') : format('vaultCode.legPinned', { version: String(t) }));
  if (r.action === 'cancel') {
    const label = text('vaultCode.legCancelled');
    return rec.kind === 'cancelled' ? [{ status: 'done', label }] : [{ status: 'not-done', label, reason: text('vaultCode.legNone') }];
  }
  if (target === null) return [{ status: 'unknown', label: text('vaultCode.legNone'), reason: text('vaultCode.unread') }];
  const label = want(target);
  if (rec.kind === 'lapsed') return [{ status: 'not-done', label, reason: text('vaultCode.legLapsed') }];
  if (rec.kind === 'requested' && rec.target === target) {
    return [{ status: 'done', label: format('vaultCode.legRequested', { at: formatUtc(rec.executableAt) }) }];
  }
  if ((rec.kind === 'pinned' && rec.id === target) || (rec.kind === 'unpinned' && target === 0)) return [{ status: 'done', label }];
  if (rec.kind === 'none') return [{ status: 'not-done', label, reason: text('vaultCode.legNone') }];
  const other = rec.kind === 'pinned' ? pinWhat(rec.id, copy) : rec.kind === 'unpinned' ? pinWhat(0, copy) : rec.kind === 'requested' ? pinWhat(rec.target, copy) : rec.kind;
  return [{ status: 'not-done', label, reason: format('vaultCode.legOther', { what: other }) }];
}
