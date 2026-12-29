import { useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import type { IntentSummary } from '../offers/intents';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { assetName, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { useStoredValue } from '../tx/txStore';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { presetLogs, readRollRunner, type RelendState } from './preset';
import { readRelendCard, relendCardCall, relendCardMoved, relendCardText } from './relendCard';
import { recordedOther } from '../tx/outcome';

interface RelendSlotCardProps {
  intent: IntentSummary;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
}

/** The switch under review: what it sets, and the setting it was opened on. */
interface Switch {
  on: boolean;
  from: RelendState;
}

/**
 * #3934 — on an active Auto-lend, whether a repaid loan's money is lent
 * again: the setting that applies and whether the lender chose it or it is
 * the usual one, read from the protocol. One button switches it, through a
 * review of the one call, dry-run from the wallet before and again right
 * before signing, and measured from the transaction's own log. The setting
 * lets anyone run the step and runs nothing by itself, so where the
 * platform's keeper does not run it here, the review says so.
 */
export function RelendSlotCard({ intent, chain, own, meta }: RelendSlotCardProps) {
  const { text, format } = useCopy();
  const config = useConfig();
  const world = useWorldRail();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const i = intent;
  const pair = [i.lendingAsset.toLowerCase(), i.collateralAsset.toLowerCase(), String(i.slot)];
  const key = `autolend.relend.${pair.join('.')}`;
  const setting = useOwnRead(['autolend', 'relend', ...pair], (c) => readRelendCard(c, diamond, account, i.lendingAsset, i.collateralAsset, i.slot));
  const runner = useOwnRead(['autolend', 'relendRunner'], () => readRollRunner(world.indexerFor(chain.chainId), chain.chainId, diamond));
  /** The switch under review, kept with the flow. */
  const [change, setChange] = useStoredValue<Switch>(`${key}:change`);
  /** The wallet and network the review was opened for, kept with it: a
   *  review opened for one wallet is never sent for another. */
  const [openedFor, setOpenedFor] = useStoredValue<string>(`${key}:openedFor`);
  const [readAt, setReadAt] = useState(() => Date.now());
  const identity = reviewIdentity(own);
  const on = change?.on ?? true;

  const ask = async (want: boolean) => {
    const call = relendCardCall(i.lendingAsset, i.collateralAsset, i.slot, want);
    return { call, asked: await askThrough(own, (cl) => cl.simulateContract({ address: diamond, ...call, account })) };
  };

  const tx = useTrackedTx({
    key,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      const { call, asked } = await ask(on);
      if (asked.kind === 'reverted') {
        const r = refusalFromError(asked.error);
        throw new StatedRefusal({ code: r.code, reason: format('autoLend.relendCardRefused', { reason: r.reason }), reopensAt: null, remedy: null });
      }
      if (asked.kind === 'unreadable') throw new StatedRefusal({ code: 'Unreadable', reason: format('flow.unreadable', { reason: asked.reason }), reopensAt: null, remedy: null });
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    unwind: async () => null,
    measure: async (receipt) => {
      const got = presetLogs(receipt.logs, diamond, account, i.lendingAsset, i.collateralAsset, i.slot).relend;
      const label = text(on ? 'autoLend.legRelend' : 'autoLend.legRelendOff');
      return [got === on ? { status: 'done', label } : recordedOther(got, label, text('autoLend.legRelendMissing'))];
    },
  });

  if (change !== null) {
    const rows: ReceiptRow[] = [
      {
        label: text('autoLend.rowWhat'),
        value: { kind: 'text', text: format('autoLend.whatValue', { lend: assetName(i.lendingAsset, meta), coll: assetName(i.collateralAsset, meta) }) },
        binding: true,
      },
      { label: text('autoLend.relendCardRowNow'), value: { kind: 'text', text: text(relendCardText(change.from)) }, binding: false },
      { label: text('autoLend.relendCardRowAfter'), value: { kind: 'text', text: text(relendCardText({ kind: 'ready', on, chosen: true })) }, binding: true },
    ];
    const consequences = [
      text('autoLend.relendCardNoMoney'),
      text(on ? 'autoLend.loseRelend' : 'autoLend.loseRelendOff'),
      ...(on && runner.data !== 'running' ? [text(runner.data === 'not-running' ? 'autoLend.loseRelendNoRun' : 'autoLend.loseRelendRunUnknown')] : []),
      text('autoLend.relendCardHolds'),
    ];
    const receipt: Receipt = { title: text('autoLend.relendCardTitle'), rows, consequences, prompts: 1, readAt };
    const recheck = async (current: () => boolean): Promise<Recheck> => {
      try {
        const now = (await own.read((c) => readRelendCard(c, diamond, account, i.lendingAsset, i.collateralAsset, i.slot))).value;
        if (relendCardMoved(change.from, now)) {
          if (current()) {
            setChange({ on, from: now });
            setReadAt(Date.now());
          }
          return { kind: 'changed', what: text('autoLend.relendCardChanged') };
        }
        const { asked } = await ask(on);
        if (asked.kind === 'reverted') return { kind: 'refused', refusal: refusalFromError(asked.error) };
        if (asked.kind === 'unreadable') return { kind: 'unreadable', reason: asked.reason };
        return { kind: 'ok' };
      } catch (e) {
        return { kind: 'unreadable', reason: refusalFromError(e).reason };
      }
    };
    const close = () => {
      setChange(null);
      setOpenedFor(null);
      tx.reset();
      setting.refetch();
    };
    return (
      <div className="autolend-relend-review" data-testid="autolend-relend-review">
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
      </div>
    );
  }

  const s = setting.data;
  if (s === null && setting.state === 'reading') return null;
  const open = (from: RelendState, want: boolean) => {
    setReadAt(Date.now());
    setOpenedFor(identity);
    setChange({ on: want, from });
    tx.review();
  };
  return (
    <div className="autolend-relend" data-testid="autolend-relend" data-state={s === null ? 'unread' : s.kind === 'ready' ? (s.on ? 'on' : 'off') : s.kind}>
      <p className="tier-b">{text('autoLend.relendCardTitle')}</p>
      {s === null ? (
        <p className="tier-a" data-testid="autolend-relend-state">
          {format('autoLend.relendCardUnread', { reason: setting.error ?? '' })}
        </p>
      ) : (
        <p className="tier-b" data-testid="autolend-relend-state">
          {text(relendCardText(s))}
        </p>
      )}
      {s !== null && s.kind === 'ready' && (
        <button type="button" className="btn" onClick={() => open(s, !s.on)} data-testid={s.on ? 'autolend-relend-off' : 'autolend-relend-on'}>
          {text(s.on ? 'autoLend.relendCardSwitchOff' : 'autoLend.relendCardSwitchOn')}
        </button>
      )}
    </div>
  );
}
