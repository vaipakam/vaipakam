import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { answerOrNull } from '../reads/answer';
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
import { PIN_DELAY_TYPES, delayCall, delayOutcome, delayRefusals, delaySigned, type DelayAction, type DelayAfter, type DelayRefusal } from './pinDelay';
import { delayReceipt, exactDelay, outcomeLabel, type DelayReview } from './pinDelayReceipt';
import { BEACON, pendingDelayFrom, pinSignatureExpiry, readBeaconDomain, readVaultCodeFacts, type VaultCodeFacts } from './vaultCode';

type Hex = `0x${string}`;
type Copy = ReturnType<typeof useCopy>;

/** The store key the change-delay choice keeps its state under. */
export const PIN_DELAY_KEY = 'vault.pinDelay';

export function usePinDelayHeld(): { action: DelayAction | null; inFlight: boolean; open: (a: DelayAction | null) => void } {
  const entry = useTxEntry(PIN_DELAY_KEY);
  const [action, setAction] = useStoredValue<DelayAction>(`${PIN_DELAY_KEY}:action`);
  return { action, inFlight: holdsFlow(entry.phase), open: setAction };
}

export function delayRefusalText(r: DelayRefusal, copy: Pick<Copy, 'text' | 'format'>): string {
  if (r.key === 'vaultCode.notDue') return copy.format(r.key, { at: formatUtc(r.at) });
  if (r.key === 'vaultCode.delayTooLong') return copy.format(r.key, { max: exactDelay(r.max) });
  return copy.text(r.key);
}

const factsKey = (f: VaultCodeFacts) => JSON.stringify([f.vault, f.beacon, f.pinDelay, f.pendingDelay ?? null, f.maxPinDelay]);
const sameAction = (a: DelayAction, b: DelayAction) => JSON.stringify(a) === JSON.stringify(b);

/**
 * #3281 — one choice over the vault's change delay: ask for a new delay
 * (signed by the owner; a raise takes effect in the transaction, a lowering
 * waits the delay it lowers), withdraw a lowering still waiting, or apply
 * one whose wait has passed. The signing details and the vault's signing
 * count are read right before the wallet signs, the protocol's dry run
 * checks the call, and the finish card reads the registry back at the
 * receipt's block.
 */
export function PinDelayActionFlow({ chain, own, action, onClose }: { chain: SupportedChain; own: OwnStateClient; action: DelayAction; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const [review, setReview] = useStoredValue<DelayReview>(`${PIN_DELAY_KEY}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(PIN_DELAY_KEY);
  const sameChoice = (r: DelayReview | null) => r !== null && sameAction(r.action, action);

  const read = async (who: string): Promise<DelayReview> => {
    const facts = await own.read((c) => readVaultCodeFacts(c, diamond, account)).then((x) => x.value);
    return { action, facts, identity: who, readAt: Date.now() };
  };

  const tx = useTrackedTx({
    key: PIN_DELAY_KEY,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no change-delay choice under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'PinDelayStopped', reason, reopensAt: null, remedy: null });
      };
      const f = review.facts;
      if (f.vault === null || f.beacon === null) return stop(text(f.beacon === null ? 'vaultCode.noRegistry' : 'vaultCode.noVault'));
      const delay = delaySigned(action, f);
      let signature: Hex | null = null;
      let expiry: bigint | null = null;
      const steps = action.kind === 'apply' ? 1 : 2;
      if (action.kind !== 'apply') {
        // A withdrawal signs the delay the vault has now; an unread delay
        // must never become a signed zero.
        if (delay === null) return stop(text('vaultCode.unread'));
        // The expiry is counted from the chain's own clock, read here too.
        const { domain, nonce, chainNow } = await own
          .read(async (c) => ({
            domain: await readBeaconDomain(c, f.beacon!),
            nonce: await answerOrNull(c.readContract({ address: f.beacon!, abi: BEACON, functionName: 'nonces', args: [f.vault] }) as Promise<bigint>),
            chainNow: await answerOrNull(c.getBlock().then((b) => b.timestamp)),
          }))
          .then((x) => x.value);
        if (domain === null || domain.chainId !== chain.chainId || domain.verifyingContract.toLowerCase() !== f.beacon.toLowerCase()) return stop(text('vaultCode.domainUnread'));
        if (nonce === null) return stop(text('vaultCode.nonceUnread'));
        if (chainNow === null) return stop(text('vaultCode.clockUnread'));
        expiry = pinSignatureExpiry(chainNow);
        setStep(format('flow.stepOf', { n: '1', total: String(steps), what: text('vaultCode.stepSign') }));
        signature = await signTypedDataFor(config, chain.chainId, { account, domain, types: PIN_DELAY_TYPES, primaryType: 'PinDelay', message: { vault: f.vault, delay: BigInt(delay), nonce, expiry } });
        // The wallet prompt can sit open for a while. If the vault's delay
        // facts moved meanwhile (the waiting lowering applied, or a new one
        // asked), the signed figure no longer means what the review said.
        const after = await read(review.identity);
        if (factsKey(after.facts) !== factsKey(f)) return stop(text('vaultCode.delayChanged'));
      }
      const call = delayCall(action, f.beacon, f.vault, delay, signature, expiry);
      const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account }));
      if (dry.kind === 'reverted') return stop(format('vaultCode.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: String(steps), total: String(steps), what: text('vaultCode.stepSend') }));
      return sendWrite(config, { ...call, chainId: chain.chainId, account } as never);
    },
    measure: async (_receipt, at) => {
      if (!review || review.facts.vault === null || review.facts.beacon === null) return [];
      const beacon = review.facts.beacon;
      const vault = review.facts.vault;
      let after: DelayAfter | null = null;
      try {
        after = await at.read(async (c, b) => {
          const [d, p] = await Promise.all([
            c.readContract({ address: beacon, abi: BEACON, functionName: 'pinDelay', args: [vault], blockNumber: b.blockNumber }) as Promise<bigint>,
            c.readContract({ address: beacon, abi: BEACON, functionName: 'pendingPinDelayOf', args: [vault], blockNumber: b.blockNumber }) as Promise<readonly [bigint, bigint]>,
          ]);
          return { delay: Number(d), pending: pendingDelayFrom(p) };
        });
      } catch {
        after = null;
      }
      return [outcomeLabel(delayOutcome(review.action, review.facts, after), copy)];
    },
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

  useReviewRefresh<DelayReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && sameChoice(review),
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => sameAction(a.action, b.action),
    changed: (before, next) => (factsKey(before.facts) !== factsKey(next.facts) ? text('vaultCode.delayChanged') : null),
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
  }, [JSON.stringify(action)]);

  const nowMs = useNow(1000);
  const blockersOf = (r: DelayReview) => delayRefusals(action, r.facts, r.facts.chainNow + Math.max(0, Math.floor((nowMs - r.facts.readAt) / 1000))).map((x) => delayRefusalText(x, copy));

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: DelayReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const changed = factsKey(review.facts) !== factsKey(next.facts);
    if (current()) setReview(next);
    if (changed) return { kind: 'changed', what: text('vaultCode.delayChanged') };
    const blockers = blockersOf(next);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'PinDelayBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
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
    <div className="repay-loan" data-testid="pin-delay-panel" data-action={action.kind}>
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
        receipt={review && sameChoice(review) ? delayReceipt(review, copy) : null}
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
