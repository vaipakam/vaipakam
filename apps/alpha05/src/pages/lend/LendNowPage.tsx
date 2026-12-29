import { flowKey, type FlowScope, useFlowScope } from '../../shared/tx/flowKey';
import { SkippedCollateral } from '../../shared/offers/SkippedCollateral';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { formatUnits, getAddress, isAddress, parseUnits } from 'viem';
import { useAccount } from 'wagmi';
import { useOwnStateClient } from '../../chain/ownRail';
import { getSupportedChain } from '../../chain/chains';
import { useMode } from '../../app/ModeContext';
import { AcceptOffer } from '../../shared/accept/AcceptOffer';
import { storedSource } from '../../shared/accept/acceptSource';
import { useCopy } from '../../shared/copy/useCopy';
import { guideUrl } from '../../shared/help/guide';
import { WhyLink } from '../../shared/help/WhyLink';
import { saveLastPair, suggestedAssets } from '../../shared/offers/assets';
import { useTokenMeta } from '../../shared/reads/tokens';
import { tokenAmount } from '../../shared/reads/tokenMeta';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { useWorldRail } from '../../shared/reads/world/WorldRailContext';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { inFlight, useStoredValue, useTxEntries, useTxEntry, useTxStore } from '../../shared/tx/txStore';
import { transition } from '../../shared/tx/track';
import type { LegOutcome, TxPhase } from '../../shared/tx/outcome';
import { Notice } from '../../shared/ui/Notice';
import { IndexNote, NoneFound } from '../../shared/ui/IndexNote';
import { indexMayMiss } from '../../shared/reads/world/ingestHealth';
import { reviewIdentity } from '../../shared/ui/ActionFlow';
import { formatBps, shortAddress } from '../../shared/ui/format';
import {
  byTimeWaited,
  confirmationsOf,
  filtersFromSlot,
  NO_FILTERS,
  passes,
  pickRefusals,
  togglePick,
  totalsOf,
  unaccountedPicks,
  picksOutside,
  dropPicks,
  type LendFilters,
  type LendPick,
  type PickRefusal,
} from '../../shared/lendnow/model';
import { LEND_NOW_BATCH, readLendNow, readRequestIds, readResetFirst } from '../../shared/lendnow/reads';
import { SlotFill } from '../../shared/lendnow/SlotFill';
import { WaitingRow } from '../../shared/lendnow/WaitingRow';
import { LEND_PAIR_STORE } from './LendPage';

type Hex = `0x${string}`;

const KEY = 'lend.now';

/** The store key one pick's own flow keeps its review and tracker under. A
 *  slot pick's key names the slot, so a later pick of the same request
 *  through another slot never reuses a review read for the first. */
export function lendNowFlowKey(scope: FlowScope, p: LendPick): string {
  return p.source.kind === 'wallet'
    ? flowKey(`${KEY}.accept`, scope, p.offerId)
    : flowKey(`${KEY}.slot`, scope, `${p.offerId.toString()}.${p.source.collateral.toLowerCase()}.${p.source.slot}`);
}

/** The lender's picks, with the wallet and network they were made under
 *  (`reviewIdentity`) and the lending asset whose list they were made from:
 *  an offer id names a request on one network only, and the totals, checks
 *  and confirmations are read for one asset's list, so picks never carry
 *  over to another wallet, network or asset. */
interface Picked {
  identity: string;
  /** The lending asset, lower case. */
  asset: string;
  picks: LendPick[];
}

/** The picks being sent, one after another, and how far the sending got. */
interface Sending {
  /** The wallet and network the batch was started under. Under any other,
   *  nothing in it is opened or advanced: its picks name requests and
   *  transactions on that network only. */
  identity: string;
  /** What each pick's flow key names beside the pick: where the batch was
   *  started, whatever is connected now. */
  scope: FlowScope;
  picks: LendPick[];
  /** The pick whose own flow is open now; `picks.length` once every pick
   *  was offered or the lender stopped. */
  at: number;
  stopped: boolean;
  /** A pick left open by "Stop" whose transaction is still out (with the
   *  wallet, sent, or its receipt unread), reopened from the results so its
   *  own flow can follow it to its outcome. */
  open?: string;
  /** Each closed pick's last phase, by its flow key, taken as its flow
   *  closed (the flow resets its tracker then, so the result list cannot
   *  read it back afterwards). A pick left open by "Stop" has none here and
   *  is read from its own tracker. */
  results?: Record<string, TxPhase>;
}

/** A transaction that may still run: with the wallet, sent, or sent with
 *  its receipt unread. Its result cannot be stated as sent or not sent. */
function outstanding(phase: TxPhase): boolean {
  return phase.kind === 'signing' || phase.kind === 'submitted' || phase.kind === 'mined' || phase.kind === 'receipt-unknown';
}

function parsePart(v: string, decimals: number): bigint | null {
  const t = v.trim();
  if (t === '' || !/^\d+(\.\d+)?$/.test(t)) return null;
  try {
    return parseUnits(t, decimals);
  } catch {
    return null;
  }
}

/**
 * #4436 — Lend now (LenderKitDesign section 18): lending at once, by hand, to
 * borrowers who are already waiting, beside the Auto-lend slot that waits
 * for them. Facts only: the list opens ordered by how long each request has
 * waited and says so; the filters start empty; nothing is pre-selected,
 * ranked or recommended. Each pick is its own loan through a route that
 * exists today, a direct accept from the wallet or a fill from the lender's
 * own Auto-lend slot paid from the lending balance, each with its own
 * review and dry run, sent one after another; stopping part way leaves the
 * fills already sent standing.
 */
export function LendNowPage() {
  const copy = useCopy();
  const { text, format } = copy;
  const { mode } = useMode();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const chain = getSupportedChain(chainId);
  const own = useOwnStateClient();
  const flowScope = useFlowScope();
  const terms = useTerms();
  const termsGate = useTermsGate(`${KEY}.terms`, chain, own);
  const world = useWorldRail();
  const diamond = (chain?.diamondAddress ?? '0x') as Hex;

  const suggested = chain ? suggestedAssets(chain) : [];
  const fromLink = params.get('asset');
  // The lender's own pick, with the network it was made on (null for one a
  // link carried, which holds on any network). Without a pick that holds
  // here, the network's first suggested asset is shown, so a page opened
  // before the wallet connected settles once the network is known.
  const [picked, setPicked] = useState<{ chainId: number | null; asset: Hex } | null>(fromLink && isAddress(fromLink) ? { chainId: null, asset: getAddress(fromLink) } : null);
  const asset: Hex | null = picked !== null && (picked.chainId === null || picked.chainId === chain?.chainId) ? picked.asset : (suggested[0]?.address ?? null);
  const [shown, setShown] = useState(LEND_NOW_BATCH);
  const [filters, setFilters] = useState<LendFilters>(NO_FILTERS);
  const [typed, setTyped] = useState({ maxLtv: '', maxTerm: '', minRate: '', amountMin: '', amountMax: '' });
  const [picks, setPicks] = useStoredValue<Picked>(`${KEY}:picked`);
  const [sending, setSending] = useStoredValue<Sending>(`${KEY}:batch`);
  const [pendingStart, setPendingStart] = useState(false);
  const identity = own !== null ? reviewIdentity(own) : null;
  const assetKey = asset?.toLowerCase() ?? null;
  // Picks made under another wallet or network, or from another asset's
  // list, are not shown or sent here.
  const chosen = picks !== null && picks.identity === identity && picks.asset === assetKey ? picks.picks : [];
  const txStore = useTxStore();
  /** Clears the finished trackers of a batch's picks, so a later pick of the
   *  same request through the same source opens a new review instead of
   *  showing the earlier outcome. A tracker still in flight is never
   *  touched (the reset is refused for it). */
  const clearFinished = (scope: FlowScope, ps: readonly LendPick[]) => {
    for (const p of ps) {
      const key = lendNowFlowKey(scope, p);
      const phase = txStore.get(key).phase;
      if (phase.kind === 'idle' || inFlight(phase) || phase.kind === 'receipt-unknown') continue;
      txStore.update(key, (e) => ({ ...e, phase: transition(e.phase, { type: 'reset' }), frozen: null, submission: null, note: null }));
    }
  };
  // A batch started under another wallet or network is held, not opened.
  const foreign = sending !== null && sending.identity !== identity;

  const base = connected && chain !== null && own !== null;
  const ready = base && asset !== null;
  const mayMiss = chain !== null && indexMayMiss(world.freshnessFor(chain.chainId));
  const ids = useOwnRead(['lendNow', 'ids', asset?.toLowerCase(), mayMiss], (c) => readRequestIds(world.indexerFor(chain!.chainId), chain!.chainId, c, diamond, asset!, mayMiss), {
    enabled: ready,
  });
  const batch = ids.data?.ids.slice(0, shown) ?? [];
  const read = useOwnRead(['lendNow', 'rows', asset?.toLowerCase(), batch.map(String).join(',')], (c) => readLendNow(c, diamond, own!.account, asset!, batch), {
    enabled: ready && ids.data !== null,
  });
  const data = read.data;
  const allowance = data?.allowance ?? null;
  const reset = useOwnRead(['lendNow', 'reset', asset?.toLowerCase(), String(allowance)], (c) => readResetFirst(c, asset!, own!.account, diamond, allowance!), {
    enabled: ready && allowance !== null && allowance > 0n,
  });
  const resetFirst = allowance === 0n ? false : (reset.data ?? null);

  const collaterals = useMemo(() => [...new Set((data?.rows ?? []).map((r) => r.offer.collateralAsset.toLowerCase()))].map((a) => getAddress(a)), [data]);
  const meta = useTokenMeta([...suggested.map((s) => s.address), ...(asset ? [asset] : []), ...collaterals]).data;
  const decimals = asset ? (meta?.[asset.toLowerCase()]?.decimals ?? null) : null;
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const amt = (v: bigint) => (asset ? tokenAmount(v, asset, meta, format) : v.toString());

  const rowsById = useMemo(() => new Map((data?.rows ?? []).map((r) => [r.offer.id, r])), [data]);
  const listed = byTimeWaited((data?.rows ?? []).filter((r) => passes(r, filters)));
  const slots = data?.settings?.running ?? [];
  const refusals = data ? pickRefusals(chosen, rowsById, data.funds, slots) : [];
  const unaccounted = unaccountedPicks(chosen, rowsById);
  const outside = data ? picksOutside(chosen, rowsById, filters, data.funds.wallet) : [];
  const totals = totalsOf(chosen, rowsById);
  const confirms = confirmationsOf(chosen, rowsById, allowance ?? 0n, allowance === null ? null : resetFirst);

  const applyTyped = (next: typeof typed) => {
    setTyped(next);
    setFilters((f) => ({
      ...f,
      maxLtvBps: parsePart(next.maxLtv, 2),
      maxTermDays: /^\d+$/.test(next.maxTerm.trim()) ? BigInt(next.maxTerm.trim()) : null,
      minRateBps: parsePart(next.minRate, 2),
      amountMin: decimals === null ? null : parsePart(next.amountMin, decimals),
      amountMax: decimals === null ? null : parsePart(next.amountMax, decimals),
    }));
  };
  const clearFilters = () => {
    setFilters(NO_FILTERS);
    setTyped({ maxLtv: '', maxTerm: '', minRate: '', amountMin: '', amountMax: '' });
  };

  const refusalText = (r: PickRefusal): string => {
    if (r.kind === 'wallet') return r.have === null ? format('lendNow.overWalletUnread', { total: amt(r.total) }) : format('lendNow.overWallet', { total: amt(r.total), have: amt(r.have) });
    if (r.kind === 'balance') return r.have === null ? format('lendNow.overBalanceUnread', { total: amt(r.total) }) : format('lendNow.overBalance', { total: amt(r.total), have: amt(r.have) });
    return format('lendNow.overSlot', { slot: String(r.slot + 1), coll: symbol(r.collateral), total: amt(r.total), have: amt(r.have) });
  };

  const begin = () => {
    if (identity === null || unaccounted.length > 0 || outside.length > 0) return;
    clearFinished(flowScope, chosen);
    setSending({ identity, scope: flowScope, picks: chosen, at: 0, stopped: false });
  };
  const start = () => {
    if (terms.data?.kind === 'needed') {
      setPendingStart(true);
      termsGate.start(terms.data);
      return;
    }
    begin();
  };
  const next = (last?: TxPhase) =>
    setSending((s) => {
      if (s === null) return s;
      const pick = s.picks[s.at];
      const results = pick !== undefined && last !== undefined ? { ...s.results, [lendNowFlowKey(s.scope, pick)]: last } : s.results;
      return { ...s, at: s.at + 1, results };
    });
  const stop = () => setSending((s) => (s === null ? s : { ...s, at: s.picks.length, stopped: true }));
  const reopen = (key: string) => setSending((s) => (s === null ? s : { ...s, open: key }));
  const closeReopened = (last?: TxPhase) =>
    setSending((s) => {
      if (s === null || s.open === undefined) return s;
      const results = last !== undefined ? { ...s.results, [s.open]: last } : s.results;
      return { ...s, open: undefined, results };
    });
  const finish = () => {
    if (sending !== null) clearFinished(sending.scope, sending.picks);
    setSending(null);
    setPicks(null);
    read.refetch();
  };

  const termsOpen = termsGate.session !== null;
  const current = sending !== null && !foreign && sending.at < sending.picks.length ? sending.picks[sending.at]! : null;
  const after = sending !== null && !foreign && sending.at >= sending.picks.length;
  const entries = useTxEntries();
  // Each pick's phase as the results state it: the one stored as its flow
  // closed, else its live tracker (a pick left open by "Stop").
  const livePhase = (p: LendPick): TxPhase => {
    const key = lendNowFlowKey(sending?.scope ?? flowScope, p);
    return sending?.results?.[key] ?? entries.find(([k]) => k === key)?.[1].phase ?? { kind: 'idle' };
  };
  const reopened = sending !== null && after && sending.open !== undefined ? (sending.picks.find((p) => lendNowFlowKey(sending.scope, p) === sending.open) ?? null) : null;
  // Done drops the batch, and with it the only way back to a flow still out.
  const anyOut = sending !== null && sending.picks.some((p) => sending.results?.[lendNowFlowKey(sending.scope, p)] === undefined && outstanding(livePhase(p)));
  const stillOut = after && anyOut;
  const busy = sending !== null;

  /** A pick's own flow: the wallet-funded accept or the slot fill. */
  const flowFor = (p: LendPick, c: NonNullable<typeof chain>, o: NonNullable<typeof own>, onClose: (last?: TxPhase) => void) =>
    p.source.kind === 'wallet' ? (
      <AcceptOffer key={lendNowFlowKey(flowScope, p)} flowKey={lendNowFlowKey(flowScope, p)} source={storedSource(p.offerId)} chain={c} own={o} meta={meta} terms={terms.data} onClose={onClose} />
    ) : (
      <SlotFill key={lendNowFlowKey(flowScope, p)} flowKey={lendNowFlowKey(flowScope, p)} offerId={p.offerId} collateral={p.source.collateral} slot={p.source.slot} chain={c} own={o} onClose={onClose} />
    );

  return (
    <main className="page lend lend-now" aria-labelledby="lend-now-title">
      <h1 id="lend-now-title">{text('lendNow.title')}</h1>
      <p className="tier-a">{text('lendNow.intro')}</p>
      <WhyLink summaryKey="lendNow.howSummary" detailKey="lendNow.howWhy" />
      <p className="tier-b">
        <Link to="/lend">{text('lendNow.backToLend')}</Link>
      </p>
      {!connected && <p className="tier-b">{text('lend.connect')}</p>}
      {connected && chain === null && <p className="tier-b">{text('lend.unsupported')}</p>}
      {base && !busy && (
        <section className="borrow-section" aria-labelledby="lend-now-asset">
          <h2 id="lend-now-asset">{text('lendNow.assetTitle')}</h2>
          <label className="field">
            <span>{text('lendNow.assetLabel')}</span>
            <select
              value={asset ?? ''}
              onChange={(e) => {
                if (e.target.value === '') return;
                setPicked({ chainId: chain?.chainId ?? null, asset: getAddress(e.target.value) });
                setShown(LEND_NOW_BATCH);
                setPicks(null);
                clearFilters();
              }}
            >
              {asset === null && <option value="">{text('lendNow.assetNone')}</option>}
              {[...suggested.map((s) => s.address), ...(asset && !suggested.some((s) => s.address.toLowerCase() === asset.toLowerCase()) ? [asset] : [])].map((a) => (
                <option key={a} value={a}>
                  {symbol(a)}
                </option>
              ))}
            </select>
          </label>
          {data && (
            <ul className="tier-b" data-testid="lend-now-funds">
              <li>{data.funds.wallet === null ? text('lendNow.walletBalanceUnread') : format('lendNow.walletBalance', { amount: amt(data.funds.wallet) })}</li>
              <li>{data.funds.balance === null ? text('lendNow.lendingBalanceUnread') : format('lendNow.lendingBalance', { amount: amt(data.funds.balance) })}</li>
              <li>
                {data.settings === null
                  ? format('lendNow.lentNowUnread', { reason: data.settingsError ?? '' })
                  : format(data.settings.partial ? 'lendNow.lentNowPartial' : 'lendNow.lentNow', { amount: amt(data.settings.lentNow) })}
              </li>
              <li>{format('lendNow.readAt', { block: data.block.toString() })}</li>
            </ul>
          )}
        </section>
      )}

      {ready && !busy && (
        <section className="borrow-section" aria-labelledby="lend-now-filters">
          <h2 id="lend-now-filters">{text('lendNow.filtersTitle')}</h2>
          <p className="tier-b">{text('lendNow.filtersLead')}</p>
          <label className="field">
            <span>{text('lendNow.filterCollateral')}</span>
            <select value={filters.collateral ?? ''} onChange={(e) => setFilters((f) => ({ ...f, collateral: e.target.value === '' ? null : getAddress(e.target.value) }))}>
              <option value="">{text('lendNow.filterAny')}</option>
              {collaterals.map((a) => (
                <option key={a} value={a}>
                  {symbol(a)}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{text('lendNow.filterLtv')}</span>
            <input inputMode="decimal" value={typed.maxLtv} onChange={(e) => applyTyped({ ...typed, maxLtv: e.target.value })} />
          </label>
          <label className="field">
            <span>{text('lendNow.filterTerm')}</span>
            <input inputMode="numeric" value={typed.maxTerm} onChange={(e) => applyTyped({ ...typed, maxTerm: e.target.value })} />
          </label>
          <label className="field">
            <span>{text('lendNow.filterRate')}</span>
            <input inputMode="decimal" value={typed.minRate} onChange={(e) => applyTyped({ ...typed, minRate: e.target.value })} />
          </label>
          <label className="field">
            <span>{text('lendNow.filterAmountMin')}</span>
            <input inputMode="decimal" value={typed.amountMin} onChange={(e) => applyTyped({ ...typed, amountMin: e.target.value })} />
          </label>
          <label className="field">
            <span>{text('lendNow.filterAmountMax')}</span>
            <input inputMode="decimal" value={typed.amountMax} onChange={(e) => applyTyped({ ...typed, amountMax: e.target.value })} />
          </label>
          {slots.map((s) => (
            <button
              key={`${s.collateralAsset}:${s.slot}`}
              type="button"
              className="btn"
              onClick={() => {
                const slotFilters = filtersFromSlot(s);
                const f = decimals === null ? { ...slotFilters, amountMin: null } : slotFilters;
                setFilters(f);
                setTyped({
                  maxLtv: f.maxLtvBps === null ? '' : formatBps(f.maxLtvBps),
                  maxTerm: f.maxTermDays === null ? '' : f.maxTermDays.toString(),
                  minRate: f.minRateBps === null ? '' : formatBps(f.minRateBps),
                  // The slot's smallest fill, in the lending token's own
                  // units; left blank (and unfiltered) while they are unread.
                  amountMin: f.amountMin === null || decimals === null ? '' : formatUnits(f.amountMin, decimals),
                  amountMax: '',
                });
              }}
            >
              {format('lendNow.fillFromSlot', { slot: String(s.slot + 1), coll: symbol(s.collateralAsset) })}
            </button>
          ))}
          <button type="button" className="btn" onClick={clearFilters}>
            {text('lendNow.filterClear')}
          </button>
        </section>
      )}

      {ready && !busy && (
        <section className="borrow-section" aria-labelledby="lend-now-list">
          <h2 id="lend-now-list">{text('lendNow.listTitle')}</h2>
          <p className="tier-b">{text('lendNow.order')}</p>
          {ids.state === 'reading' && <p className="tier-b">{text('lendNow.reading')}</p>}
          {ids.state === 'failed' && (
            <Notice tone="warn" tier="A">
              {format('lendNow.listFailed', { reason: ids.error ?? '' })}
            </Notice>
          )}
          {ids.data?.source === 'chain' && (
            <Notice tone="warn" tier="A">
              {format('lendNow.fromChain', { reason: ids.data.indexError ?? '' })}
            </Notice>
          )}
          {ids.data !== null && ids.data.source !== 'chain' && chain !== null && <IndexNote chainId={chain.chainId} />}
          {ids.data?.source === 'both' && <p className="tier-b">{text('lendNow.alsoChain')}</p>}
          {ids.data !== null && ids.data.source !== 'chain' && ids.data.partial && (
            <Notice tone="warn" tier="A">
              {text('lendNow.indexPartial')}
            </Notice>
          )}
          {read.state === 'failed' && (
            <Notice tone="warn" tier="A">
              {format('lendNow.rowsFailed', { reason: read.error ?? '' })}
            </Notice>
          )}
          {data && data.unread.length > 0 && (
            <Notice tone="warn" tier="A">
              {format('lendNow.unread', { count: String(data.unread.length), ids: data.unread.map((u) => `#${u.id.toString()}`).join(', ') })}
            </Notice>
          )}
          {data && (
            <p className="tier-b">
              {format('lendNow.counts', {
                shown: String(listed.length),
                read: String(data.rows.length),
                skipped: String(Object.values(data.skipped).reduce((a, b) => a + b, 0)),
              })}
            </p>
          )}
          {data && <SkippedCollateral skipped={data.skipped} />}
          {data && data.rows.length === 0 && chain !== null && (
            <p className="tier-b">
              {ids.data?.source === 'index' ? <NoneFound chainId={chain.chainId}>{text('lendNow.none')}</NoneFound> : text('lendNow.none')}
            </p>
          )}
          {data && (
            <ul className="lend-now-list">
              {listed.map((r) => (
                <WaitingRow
                  key={r.offer.id.toString()}
                  row={r}
                  time={data.time}
                  block={data.block}
                  walletBalance={data.funds.wallet}
                  meta={meta}
                  picks={chosen}
                  disabled={termsOpen}
                  onPick={(s) => {
                    if (identity !== null && assetKey !== null)
                      setPicks((p) => ({ identity, asset: assetKey, picks: togglePick(p !== null && p.identity === identity && p.asset === assetKey ? p.picks : [], r.offer.id, s) }));
                  }}
                  limits={filters}
                />
              ))}
            </ul>
          )}
          {ids.data && ids.data.ids.length > shown && (
            <button type="button" className="btn" onClick={() => setShown((n) => n + LEND_NOW_BATCH)}>
              {format('lendNow.more', { count: String(ids.data.ids.length - shown) })}
            </button>
          )}
        </section>
      )}

      {ready && !busy && chosen.length > 0 && (
        <section className="borrow-section" aria-labelledby="lend-now-picks" data-testid="lend-now-picks">
          <h2 id="lend-now-picks">{format('lendNow.picksTitle', { count: String(chosen.length) })}</h2>
          {totals.wallet > 0n && <p className="tier-b">{format('lendNow.totalWallet', { total: amt(totals.wallet) })}</p>}
          {totals.balance > 0n && <p className="tier-b">{format('lendNow.totalBalance', { total: amt(totals.balance) })}</p>}
          {refusals.map((r) => (
            <Notice key={`${r.kind}:${r.kind === 'slot' ? `${r.collateral}:${r.slot}` : ''}`} tone="danger" tier="A">
              {refusalText(r)}
            </Notice>
          ))}
          <p className="tier-b">
            {format('lendNow.confirmations', {
              approvals: String(confirms.approvals),
              signatures: String(confirms.signatures),
              transactions: String(confirms.transactions),
            })}
          </p>
          {allowance !== null && resetFirst === null && confirms.approvals > 0 && <p className="tier-b">{text('lendNow.resetUnread')}</p>}
          <p className="tier-a">
            {text('lendNow.oneByOne')} <a href={guideUrl(mode, 'lend-risks')}>{text('lendNow.riskLink')}</a>
          </p>
          {unaccounted.length > 0 && (
            <Notice tone="danger" tier="A">
              {format('lendNow.picksUnread', { count: String(unaccounted.length) })}
            </Notice>
          )}
          {outside.length > 0 && (
            <Notice tone="danger" tier="A">
              {format('lendNow.picksOutside', { count: String(outside.length) })}{' '}
              <button
                type="button"
                className="btn"
                onClick={() => {
                  if (identity !== null && assetKey !== null) setPicks({ identity, asset: assetKey, picks: dropPicks(chosen, outside) });
                }}
              >
                {text('lendNow.dropOutside')}
              </button>
            </Notice>
          )}
          <button type="button" className="btn btn-primary" disabled={!data || unaccounted.length > 0 || outside.length > 0 || refusals.length > 0 || termsOpen || terms.state !== 'ready'} onClick={start}>
            {text('lendNow.start')}
          </button>
          <button type="button" className="btn" onClick={() => setPicks(null)}>
            {text('lendNow.clearPicks')}
          </button>
        </section>
      )}

      {termsOpen && termsGate.session && chain && own && (
        <TermsPrompt
          asker={text('lendNow.asker')}
          gate={termsGate}
          session={termsGate.session}
          chain={chain}
          own={own}
          onAccepted={() => {
            termsGate.end();
            if (pendingStart) begin();
            setPendingStart(false);
          }}
          onClose={() => {
            setPendingStart(false);
            termsGate.end();
          }}
        />
      )}

      {chain && own && sending !== null && current !== null && (
        <section className="borrow-section" aria-labelledby="lend-now-sending" data-testid="lend-now-sending">
          <h2 id="lend-now-sending">{format('lendNow.sendingTitle', { n: String(sending.at + 1), total: String(sending.picks.length) })}</h2>
          <p className="tier-b">{text('lendNow.sendingLead')}</p>
          {chain && own && flowFor(current, chain, own, next)}
          <button type="button" className="btn" onClick={stop}>
            {text('lendNow.stop')}
          </button>
        </section>
      )}

      {foreign && (
        <section className="borrow-section" aria-labelledby="lend-now-foreign" data-testid="lend-now-foreign">
          <h2 id="lend-now-foreign">{text('lendNow.foreignTitle')}</h2>
          <p className="tier-a">{text('lendNow.foreignNote')}</p>
          {anyOut && <p className="tier-b">{text('lendNow.foreignOut')}</p>}
          <button type="button" className="btn" onClick={finish} disabled={anyOut}>
            {text('lendNow.foreignDrop')}
          </button>
        </section>
      )}

      {sending !== null && after && (
        <section className="borrow-section" aria-labelledby="lend-now-after" data-testid="lend-now-after">
          <h2 id="lend-now-after">{text('lendNow.afterTitle')}</h2>
          {sending.stopped && <p className="tier-a">{text('lendNow.stoppedNote')}</p>}
          {chain && own && reopened !== null && <div data-testid="lend-now-reopened">{flowFor(reopened, chain, own, closeReopened)}</div>}
          <ul>
            {sending.picks.map((p) => (
              <PickResult key={lendNowFlowKey(sending.scope, p)} scope={sending.scope} pick={p} last={sending.results?.[lendNowFlowKey(sending.scope, p)] ?? null} onOpen={reopened === null ? () => reopen(lendNowFlowKey(sending.scope, p)) : null} />
            ))}
          </ul>
          {chain &&
            asset &&
            [...new Set(sending.picks.map((p) => rowsById.get(p.offerId)?.offer.collateralAsset.toLowerCase()).filter((a): a is string => a !== undefined))].map((c) => (
              <button
                key={c}
                type="button"
                className="btn"
                disabled={stillOut}
                onClick={() => {
                  saveLastPair(LEND_PAIR_STORE, chain.chainId, { lending: asset, collateral: getAddress(c) });
                  finish();
                  navigate('/lend');
                }}
              >
                {format('lendNow.setUp', { lend: symbol(asset), coll: symbol(getAddress(c)) })}
              </button>
            ))}
          {stillOut && <p className="tier-b" data-testid="lend-now-still-out">{text('lendNow.stillOut')}</p>}
          <button type="button" className="btn btn-primary" onClick={finish} disabled={stillOut}>
            {text('lendNow.done')}
          </button>
        </section>
      )}
    </main>
  );
}

/** One pick's result: the phase stored as its flow closed, else its own
 *  flow's live tracker. A transaction that may still run is never stated
 *  as sent or not sent; while its tracker holds it, it can be reopened. */
function PickResult({ scope, pick, last, onOpen }: { scope: FlowScope; pick: LendPick; last: TxPhase | null; onOpen: (() => void) | null }) {
  const { text, format } = useCopy();
  const entry = useTxEntry(lendNowFlowKey(scope, pick));
  const phase = last ?? entry.phase;
  const id = pick.offerId.toString();
  const follow =
    last === null && outstanding(entry.phase) && onOpen !== null ? (
      <button type="button" className="btn" onClick={onOpen} data-testid={`lend-now-follow-${id}`}>
        {format('lendNow.follow', { id })}
      </button>
    ) : null;
  if (phase.kind === 'measured') {
    return (
      <li data-testid={`lend-now-result-${id}`}>
        {format('lendNow.resultMeasured', { id })}
        <ResultLegs legs={phase.outcome.legs} />
      </li>
    );
  }
  if (phase.kind === 'signing') {
    return (
      <li data-testid={`lend-now-result-${id}`}>
        {format('lendNow.resultSigning', { id })} {follow}
      </li>
    );
  }
  if (phase.kind === 'receipt-unknown') {
    return (
      <li data-testid={`lend-now-result-${id}`}>
        {format('lendNow.resultUnknown', { id })} {follow}
      </li>
    );
  }
  if (phase.kind === 'submitted' || phase.kind === 'mined') {
    return (
      <li data-testid={`lend-now-result-${id}`}>
        {format('lendNow.resultOut', { id })} {follow}
      </li>
    );
  }
  if (phase.kind === 'superseded') {
    // The flow's clean-up (an approval put back, or not) and any earlier
    // step that landed are stated here: the pick cannot be reopened, and
    // Done clears its tracker, so this is the last place they are shown.
    const unwound = phase.unwound ?? [];
    const landed = phase.landed ?? [];
    return (
      <li data-testid={`lend-now-result-${id}`}>
        {format('lendNow.resultSuperseded', { id })}
        {unwound.length > 0 && <ResultLegs legs={unwound} />}
        {landed.length > 0 && (
          <>
            <p className="tier-b">{text('flow.earlierSteps')}</p>
            <ResultLegs legs={landed} />
          </>
        )}
      </li>
    );
  }
  if (phase.kind === 'failed') {
    // As above: what was put back, or left because the step may still land,
    // is stated here for the last time.
    const unwound = phase.unwound ?? [];
    return (
      <li data-testid={`lend-now-result-${id}`}>
        {phase.maybeSent
          ? `${format('lendNow.resultMaybeSent', { id, why: phase.message })}${phase.approvalLeft ? ` ${text('flow.approvalLeft')}` : ''}`
          : format('lendNow.resultNotSent', { id, why: text('lendNow.resultFailed') })}
        {unwound.length > 0 && <ResultLegs legs={unwound} />}
      </li>
    );
  }
  return <li data-testid={`lend-now-result-${id}`}>{format('lendNow.resultNotSent', { id, why: text('lendNow.resultNone') })}</li>;
}

/** One pick's legs as its result states them: each done, or why not. */
function ResultLegs({ legs }: { legs: readonly LegOutcome[] }) {
  const { text } = useCopy();
  return (
    <ul className="legs">
      {legs.map((l) => (
        <li key={l.label} data-status={l.status}>
          <span className="leg-label">{l.label}</span>
          {': '}
          {l.status === 'done' ? text('finish.legDone') : l.reason}
        </li>
      ))}
    </ul>
  );
}
