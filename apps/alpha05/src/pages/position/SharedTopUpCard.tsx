import { flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { floorInput, ownerStatus, parseHf, setWaits, type SharedTopUpState } from '@vaipakam/lib/sharedTopUpView';
import { clearSharedCall, readSharedTopUp, setSharedCall, sharedOutcome, type SharedTopUpRead } from '../../shared/collateral/sharedTopUp';
import { useCopy, type CopyAccess } from '../../shared/copy/useCopy';
import { refusalFromError, StatedRefusal } from '../../shared/eligibility/refusal';
import type { Receipt, ReceiptRow } from '../../shared/receipt/types';
import { useOwnRead, type OwnRead } from '../../shared/reads/useOwnRead';
import { sendWrite } from '../../shared/tx/send';
import { askThrough } from '../../shared/tx/simulate';
import { useStoredValue } from '../../shared/tx/txStore';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { formatScaled, formatSpan, formatUtc } from '../../shared/ui/format';
import { missing } from '../../shared/tx/outcome';

type Hex = `0x${string}`;

/** The change under review: on with a keep level (as typed), or off. */
type Target = { on: true; keep: string } | { on: false };

/** A 1e18 health factor as two decimals. */
const hf = (v: bigint) => formatScaled(v, 2);

/** The lender statement as lines of copy, from one read. A failed read and
 *  a missing feature are each stated, never drawn as "off". */
export function coverLines(state: SharedTopUpState | null, failed: string | null, copy: Pick<CopyAccess, 'text' | 'format'>): string[] {
  const { text, format } = copy;
  if (state === null || state.kind === 'unknown') return [format('sharedTopUp.coverUnknown', { reason: failed ?? '' })];
  if (state.kind === 'unsupported') return [text('sharedTopUp.unsupported')];
  if (state.kind === 'basket') return [];
  if (!state.cover.on) return [text('sharedTopUp.coverOff')];
  const lines = [format('sharedTopUp.coverOn', { id: state.cover.borrowingId.toString(), keep: hf(state.cover.keepHf) }), text('sharedTopUp.noTokensMove')];
  if (!state.enabled) lines.push(text('sharedTopUp.coverSwitchOff'));
  return lines;
}

function useSharedRead(loanId: bigint, chain: SupportedChain): OwnRead<SharedTopUpRead> {
  const diamond = chain.diamondAddress as Hex;
  return useOwnRead(['position', 'sharedTopUp', diamond, loanId.toString()], (c) => readSharedTopUp(c, diamond, loanId));
}

/** The lender statement alone, for the cash-out screen. Silent until read. */
export function SharedTopUpNote({ loanId, chain }: { loanId: bigint; chain: SupportedChain }) {
  const copy = useCopy();
  const read = useSharedRead(loanId, chain);
  if ((read.data === null && read.state !== 'failed') || read.data?.state.kind === 'basket') return null;
  return (
    <div data-testid="shared-topup-note">
      {coverLines(read.data?.state ?? null, read.error, copy).map((l) => (
        <p key={l} className="tier-a">
          {l}
        </p>
      ))}
    </div>
  );
}

interface SharedTopUpCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
}

/**
 * #4534 — on an active ERC-20 loan: to every reader, the lender first,
 * whether its collateral may move to the borrower's other loans and the
 * lowest health factor it may fall to that way; to the borrowing owner's
 * manager, the setting itself, turned on, changed or off through a review of
 * the one call, dry-run before and again right before signing, and measured
 * from the transaction's own log.
 */
export function SharedTopUpCard({ loanId, chain, own }: SharedTopUpCardProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const read = useSharedRead(loanId, chain);
  const key = flowKey('position.sharedTopUp', useFlowScope(), loanId);
  const [target, setTarget] = useStoredValue<Target>(`${key}:target`);
  const [openedFor, setOpenedFor] = useStoredValue<string>(`${key}:openedFor`);
  const [keepText, setKeepText] = useState<string | null>(null);
  const [readAt, setReadAt] = useState(() => Date.now());
  const identity = reviewIdentity(own);

  const data = read.data;
  const state = data?.state ?? null;
  const borrowingId = state?.kind === 'ready' ? state.borrowingId : 0n;
  const targetKeep = target?.on ? parseHf(target.keep) : null;

  const callFor = (t: Target) => (t.on ? setSharedCall(borrowingId, parseHf(t.keep) ?? 0n) : clearSharedCall(borrowingId));
  const ask = async (t: Target) => {
    const call = callFor(t);
    return { call, asked: await askThrough(own, (cl) => cl.simulateContract({ address: diamond, ...call, account })) };
  };

  const tx = useTrackedTx({
    key,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (target === null) throw new StatedRefusal({ code: 'Unreadable', reason: text('sharedTopUp.legMissing'), reopensAt: null, remedy: null });
      const { call, asked } = await ask(target);
      if (asked.kind === 'reverted') {
        const r = refusalFromError(asked.error);
        throw new StatedRefusal({ code: r.code, reason: format('sharedTopUp.refused', { reason: r.reason }), reopensAt: null, remedy: null });
      }
      if (asked.kind === 'unreadable') throw new StatedRefusal({ code: 'Unreadable', reason: format('flow.unreadable', { reason: asked.reason }), reopensAt: null, remedy: null });
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    unwind: async () => null,
    measure: async (receipt) => {
      const got = sharedOutcome(receipt.logs, diamond, borrowingId);
      if (got === 'set') return [{ status: 'done', label: text('sharedTopUp.legSet') }];
      if (got === 'queued') return [{ status: 'done', label: text('sharedTopUp.legQueued') }];
      if (got === 'cleared') return [{ status: 'done', label: text('sharedTopUp.legCleared') }];
      return [missing(text(target?.on ? 'sharedTopUp.legSet' : 'sharedTopUp.legCleared'), text('sharedTopUp.legMissing'))];
    },
  });

  const close = () => {
    setTarget(null);
    setOpenedFor(null);
    setKeepText(null);
    tx.reset();
    read.refetch();
  };

  const section = (body: React.ReactNode) => (
    <section className="home-section position-facts" aria-labelledby="position-shared-topup" data-testid="position-shared-topup">
      <h2 id="position-shared-topup">{text('sharedTopUp.title')}</h2>
      {body}
    </section>
  );

  if (target !== null && state?.kind === 'ready') {
    const rows: ReceiptRow[] = [
      { label: text('sharedTopUp.rowBorrowing'), value: { kind: 'text', text: `#${borrowingId.toString()}` }, binding: true },
      {
        label: text('sharedTopUp.rowSetting'),
        value: { kind: 'text', text: target.on ? format('sharedTopUp.rowOn', { keep: targetKeep === null ? target.keep : hf(targetKeep) }) : text('sharedTopUp.rowOff') },
        binding: true,
      },
    ];
    const wait = target.on && targetKeep !== null ? waitFor(data?.protection, state, targetKeep) : null;
    const consequences = [
      text('sharedTopUp.noMoney'),
      text(target.on ? 'sharedTopUp.loseOn' : 'sharedTopUp.loseOff'),
      ...(wait?.waits ? [format('sharedTopUp.willWait', { delay: formatSpan(wait.delaySeconds) })] : []),
    ];
    const receipt: Receipt = { title: text('sharedTopUp.title'), rows, consequences, prompts: 1, readAt };
    const recheck = async (): Promise<Recheck> => {
      try {
        const { asked } = await ask(target);
        if (asked.kind === 'reverted') return { kind: 'refused', refusal: refusalFromError(asked.error) };
        if (asked.kind === 'unreadable') return { kind: 'unreadable', reason: asked.reason };
        return { kind: 'ok' };
      } catch (e) {
        return { kind: 'unreadable', reason: refusalFromError(e).reason };
      }
    };
    return section(
      <div data-testid="shared-topup-review">
        <ActionFlow
          tx={tx}
          identity={identity}
          reviewedFor={openedFor ?? tx.frozen?.identity ?? identity}
          receipt={receipt}
          recheck={recheck}
          describeAsset={() => null}
          explorer={chain.blockExplorer}
          next={null}
          onClose={close}
        />
      </div>,
    );
  }

  // Shown on every active ERC-20 loan with one collateral token (the shared
  // top-up is refused on a basket loan's borrowing): a failed read is stated, so an unread
  // statement is never shown as "no shared top-up".
  if ((data === null && read.state !== 'failed') || state?.kind === 'basket') return null;
  const lines = coverLines(state, read.error, copy);
  const isManager = state?.kind === 'ready' && account.toLowerCase() === state.manager.toLowerCase();
  const open = (t: Target) => {
    setReadAt(Date.now());
    setOpenedFor(identity);
    setTarget(t);
    tx.review();
  };

  let owner: React.ReactNode = null;
  if (state?.kind === 'ready' && !isManager) {
    owner = <p className="tier-b">{format('sharedTopUp.notOwner', { id: state.borrowingId.toString() })}</p>;
  } else if (state?.kind === 'ready') {
    const status = ownerStatus(state.view, state.nowSec);
    const floor = state.view.keepFloorHf;
    const typed = keepText ?? floorInput(status.kind === 'on' && status.keepHf > floor ? status.keepHf : floor);
    const keep = parseHf(typed);
    const tooLow = keep !== null && keep < floor;
    const wait = keep === null ? null : waitFor(data?.protection, state, keep);
    const needsTopUp = state.topUpTriggerHf === 0n;
    const somethingSet = state.view.live.on || state.view.pendingAt !== 0n;
    const statusLine =
      status.kind === 'lapsed'
        ? text('sharedTopUp.statusLapsed')
        : status.kind === 'on'
          ? format('sharedTopUp.statusOn', { keep: hf(status.keepHf) })
          : status.kind === 'waiting' && status.current.on
            ? format('sharedTopUp.statusOn', { keep: hf(status.current.keepHf) })
            : text('sharedTopUp.statusOff');
    owner = (
      <div data-testid="shared-topup-owner" data-status={status.kind}>
        <p className="tier-a">{format('sharedTopUp.ownerLead', { id: state.borrowingId.toString(), count: String(state.countedLoans.length) })}</p>
        <p className={status.kind === 'lapsed' ? 'tier-a' : 'tier-b'} data-testid="shared-topup-status">
          {statusLine}
        </p>
        {status.kind === 'waiting' && (
          <p className="tier-a" data-testid="shared-topup-waiting">
            {format('sharedTopUp.statusWaiting', { keep: hf(status.next), when: formatUtc(status.at) })}
          </p>
        )}
        {needsTopUp ? (
          <p className="tier-b">{text('sharedTopUp.needsTopUp')}</p>
        ) : (
          <p className="tier-b">{format('sharedTopUp.topUpLine', { trigger: hf(state.topUpTriggerHf), target: hf(state.topUpTargetHf) })}</p>
        )}
        {!state.enabled && (
          <p className="tier-a notice-warn" data-testid="shared-topup-switch-off">
            {text('sharedTopUp.switchOff')}
          </p>
        )}
        {state.enabled && !needsTopUp && (
          <>
            <label>
              <span className="tier-b">{text('sharedTopUp.keepLabel')}</span>
              <input inputMode="decimal" value={typed} onChange={(e) => setKeepText(e.target.value)} data-testid="shared-topup-keep" />
            </label>
            <p className="tier-b">
              {keep === null ? text('sharedTopUp.keepInvalid') : tooLow ? format('sharedTopUp.keepTooLow', { floor: hf(floor) }) : format('sharedTopUp.keepHint', { floor: hf(floor) })}
            </p>
            {wait === undefined ? (
              <p className="tier-a">{text('sharedTopUp.protectionUnread')}</p>
            ) : wait?.locked ? (
              <p className="tier-b">{text('sharedTopUp.locked')}</p>
            ) : wait?.waits ? (
              <p className="tier-a" data-testid="shared-topup-wait">
                {format('sharedTopUp.willWait', { delay: formatSpan(wait.delaySeconds) })}
              </p>
            ) : null}
            <button type="button" className="btn" disabled={keep === null || tooLow || wait?.locked === true} onClick={() => open({ on: true, keep: typed })} data-testid="shared-topup-set">
              {text(status.kind === 'on' ? 'sharedTopUp.saveKeep' : 'sharedTopUp.turnOn')}
            </button>
          </>
        )}
        {somethingSet && (
          <>
            <button type="button" className="btn" onClick={() => open({ on: false })} data-testid="shared-topup-clear">
              {text('sharedTopUp.turnOff')}
            </button>
            <p className="tier-b">{text('sharedTopUp.turnOffHint')}</p>
          </>
        )}
      </div>
    );
  }

  return section(
    <>
      {lines.map((l) => (
        <p key={l} className="tier-a">
          {l}
        </p>
      ))}
      {owner}
    </>,
  );
}

/** Whether setting `keep` waits the owner's protection delay: undefined when
 *  the record could not be read; a contract with no record for the account
 *  (null) has no delay to wait. */
function waitFor(protection: SharedTopUpRead['protection'], state: Extract<SharedTopUpState, { kind: 'ready' }>, keep: bigint) {
  if (protection === undefined) return undefined;
  if (protection === null) return { waits: false, delaySeconds: 0, locked: false };
  return setWaits(protection, state.view.inForce, keep);
}
