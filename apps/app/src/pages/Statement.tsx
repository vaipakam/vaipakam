/**
 * #4103 — the activity statement (LenderKitDesign §6, §10, §12).
 *
 * The connected wallet's payments and receipts on the network it reads, for
 * a period of up to one year, as the indexer states them: one row per money
 * event, the value at the event where the index has a price, and the reason
 * wherever a cell is empty. Filters by asset and loan, the per-loan view, and
 * the two downloads (CSV from the indexer, JSON from the joined pages).
 *
 * This page computes no figure. Every amount, value and total is the
 * indexer's; the page only words the codes it sends.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, ExternalLink, FileText, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useWalletModal } from '../chain/walletModal';
import { formatUnits } from 'viem';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useTokenMeta } from '../contracts/erc20';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { fetchStatementPage, fetchWholeStatement, statementCsvUrl } from '../data/statement';
import { fetchLenderShare, type LenderShareQuery } from '../data/lenderShare';
import type { LeftOutCount, LenderOwnShareLeftOutReason } from '@vaipakam/lib/lenderOwnShareAnswer';
import { formatBpsAsPercent } from '../lib/format';
import {
  KIND_KEYS,
  MARK_KEYS,
  PERIOD_PRESETS,
  REASON_KEYS,
  REFUSAL_KEYS,
  checkPeriod,
  joinPages,
  jsonFileName,
  presetPeriod,
  type StatementMark,
  type StatementPage,
  type StatementPeriod,
  type StatementQuery,
  type StatementRefusal,
  type StatementRow,
  type StatementTotal,
} from '../lib/statement';

const ROWS_PER_VIEW = 100;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

const words = <T,>(group: unknown, key: string | undefined): T | undefined =>
  key === undefined ? undefined : (group as Record<string, T>)[key];

function kindText(kind: string): string {
  return words<string>(copy.statement.kinds, KIND_KEYS[kind]) ?? kind;
}

function refusalText(r: StatementRefusal): string {
  return words<string>(copy.statement.refusals, REFUSAL_KEYS[r]) ?? r;
}

function markText(m: Pick<StatementMark, 'code' | 'block' | 'text'>): string {
  const w = words<string | ((block: number) => string)>(copy.statement.marks, MARK_KEYS[m.code]);
  if (w === undefined) return m.text;
  return typeof w === 'function' ? w(m.block ?? 0) : w;
}

/** Base units in whole units; anything that is not a whole number is shown as given. */
const whole = (u: string, decimals: number) => (/^\d+$/.test(u) ? formatUnits(BigInt(u), decimals) : u);

const utc = (at: number) => new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ');

/** A short form of an address, for a token whose details were not read. */
const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * A token amount in base units, with the token's symbol and decimals read
 * from the chain. Until they are read (or when they cannot be), the figure is
 * labelled as base units of that token, never shown as if it were whole units.
 */
function TokenAmount({ asset, units }: { asset: string | null; units: string }) {
  const meta = useTokenMeta(asset ?? undefined);
  if (!meta.data) {
    return asset ? <span title={asset}>{copy.statement.baseUnitsOf(units, shortAddress(asset))}</span> : <>{copy.statement.baseUnits(units)}</>;
  }
  return (
    <>
      {whole(units, meta.data.decimals)} {meta.data.symbol}
    </>
  );
}

function TokenSymbol({ asset }: { asset: string | null }) {
  const meta = useTokenMeta(asset ?? undefined);
  return <>{meta.data?.symbol ?? (asset ? `${asset.slice(0, 6)}…${asset.slice(-4)}` : '')}</>;
}

function ValueCell({ row }: { row: StatementRow }) {
  if (row.value !== null) return <>{`${row.value} ${row.unit ?? ''}`.trim()}</>;
  const reason = row.valueReason ? words<string>(copy.statement.reasons, REASON_KEYS[row.valueReason]) ?? row.valueReason : '';
  return (
    <span className="muted">
      {reason}
      {row.priceDetail ? ` (${row.priceDetail})` : ''}
    </span>
  );
}

function StatementRowView({ row, explorer }: { row: StatementRow; explorer: string | undefined }) {
  return (
    <tr>
      <td>{utc(row.at)}</td>
      <td>
        {kindText(row.kind)}
        {row.markCodes.length > 0 ? (
          <>
            {row.markCodes.map((c, i) => (
              <span key={c} className="row-sub" style={{ display: 'block' }}>
                {/* A code this app does not know keeps the indexer's own text. */}
                {markText({ code: c, block: null, text: row.marks[i] ?? c })}
              </span>
            ))}
          </>
        ) : null}
        {row.note ? (
          <span className="row-sub" style={{ display: 'block' }}>
            {row.note}
          </span>
        ) : null}
      </td>
      <td>
        {row.direction === 'in' ? copy.statement.directionIn : copy.statement.directionOut}{' '}
        {row.amount === null ? (
          <span className="muted">
            {copy.statement.amountNotStated} <TokenSymbol asset={row.asset} />
          </span>
        ) : row.amountDecimal !== null ? (
          <>
            {row.amountDecimal} <TokenSymbol asset={row.asset} />
          </>
        ) : (
          <TokenAmount asset={row.asset} units={row.amount} />
        )}
        {row.fee !== null ? (
          <span className="row-sub" style={{ display: 'block' }}>
            {copy.statement.feeLabel}{' '}
            <TokenAmount asset={row.feeAsset ?? row.asset} units={row.fee} />
          </span>
        ) : row.feeReason ? (
          <span className="row-sub" style={{ display: 'block' }}>
            {copy.statement.feeUnstated}
          </span>
        ) : null}
        {row.counterAsset !== null && row.counterAmount !== null ? (
          <span className="row-sub" style={{ display: 'block' }}>
            {copy.statement.counterLabel}{' '}
            <TokenAmount asset={row.counterAsset} units={row.counterAmount} />
          </span>
        ) : null}
      </td>
      <td>
        <ValueCell row={row} />
      </td>
      <td>
        {row.loanId !== null ? <Link to={`/positions/${row.loanId}`}>{copy.statement.loanNumber(row.loanId)}</Link> : null}
        {explorer ? (
          <a href={`${explorer}/tx/${row.txHash}`} target="_blank" rel="noreferrer" className="row-sub" style={{ display: 'block' }}>
            {copy.statement.viewTx} <ExternalLink size={12} aria-hidden="true" />
          </a>
        ) : null}
      </td>
    </tr>
  );
}

function TotalsView({ totals }: { totals: StatementTotal[] }) {
  if (totals.length === 0) return null;
  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h2 className="card-title">{copy.statement.totalsTitle}</h2>
      <p className="muted">{copy.statement.totalsNote}</p>
      <ul>
        {totals.map((t, i) => (
          <li key={i}>
            {t.direction === 'in' ? copy.statement.directionIn : copy.statement.directionOut}{' '}
            <TokenAmount asset={t.asset} units={t.amount} />
            {t.value !== null ? ` · ${t.value} ${t.unit ?? ''}` : ''}
            {t.incomplete ? ` · ${copy.statement.totalIncomplete}` : ''}
            {t.valueIncomplete ? ` · ${copy.statement.valueIncomplete}` : ''}
          </li>
        ))}
      </ul>
    </section>
  );
}

const LEFT_OUT_KEYS: Readonly<Record<LenderOwnShareLeftOutReason, keyof typeof copy.statement.ownShare.leftOut>> = {
  'index-not-past': 'indexNotPast',
  'loan-asset-unknown': 'loanAssetUnknown',
  'principal-after-match-not-read': 'principalAfterMatchNotRead',
  'holder-not-placed': 'holderNotPlaced',
  'loan-principal-unknown': 'loanPrincipalUnknown',
  'offer-amount-unknown': 'offerAmountUnknown',
};

function LeftOutList({ items }: { items: readonly LeftOutCount[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="muted">
      {items.map((x) => (
        <li key={x.reason}>{copy.statement.ownShare.leftOut[LEFT_OUT_KEYS[x.reason]](x.days)}</li>
      ))}
    </ul>
  );
}

/**
 * #4145 part 2b — of the money the wallet had out to lend in each asset over
 * the period, the share that was lent, with the days counted, both sums and
 * every day left out by its reason. The figure is the indexer's, checked by
 * the shared parser; this panel words it and computes nothing.
 */
function OwnShareView({ query, readNo }: { query: LenderShareQuery; readNo: number }) {
  const t = copy.statement.ownShare;
  const read = useQuery({
    queryKey: ['lenderOwnShare', query, readNo],
    queryFn: () => fetchLenderShare(query),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const r = read.data;
  let body: React.ReactNode;
  if (read.isLoading || r === undefined) body = <p className="muted">{copy.statement.loading}</p>;
  else if (r.kind === 'unavailable') body = <p className="muted">{t.unavailable}</p>;
  else if (r.kind === 'malformed') body = <p className="muted">{t.malformed}</p>;
  else if (r.kind === 'refused') body = <p className="muted">{r.refusal === 'index-incomplete' ? t.incomplete : t.tooBusy}</p>;
  else {
    const a = r.answer;
    body = (
      <>
        {a.assets.length === 0 && a.daysLeftOut.length === 0 ? <p className="muted">{t.empty}</p> : null}
        <ul>
          {a.assets.map((x) => (
            <li key={x.lendingAsset} data-testid="own-share-asset">
              <strong>
                <TokenSymbol asset={x.lendingAsset} />
              </strong>
              {x.shareBps !== null ? (
                <p>
                  <strong>{t.share(formatBpsAsPercent(x.shareBps))}</strong>
                </p>
              ) : (
                <p className="muted">{t.noneCounted}</p>
              )}
              <p className="muted">{t.daysCounted(x.daysCounted)}</p>
              {x.daysCounted > 0 ? (
                <p className="muted">
                  {t.lentSum} <TokenAmount asset={x.lendingAsset} units={x.lentSum} /> · {t.waitingSum}{' '}
                  <TokenAmount asset={x.lendingAsset} units={x.waitingSum} />
                </p>
              ) : null}
              <LeftOutList items={x.daysLeftOut} />
            </li>
          ))}
        </ul>
        {a.daysLeftOut.length > 0 ? (
          <>
            <h3 style={{ margin: '8px 0 4px' }}>{t.wholeDaysTitle}</h3>
            <LeftOutList items={a.daysLeftOut} />
          </>
        ) : null}
        {a.daysLeftOut.length > 0 || a.assets.some((x) => x.daysLeftOut.length > 0) ? (
          <p className="muted">{t.leftOutNote}</p>
        ) : null}
      </>
    );
  }
  return (
    <section className="card" style={{ marginTop: 16 }} data-testid="own-share" data-state={r?.kind ?? 'loading'}>
      <h2 className="card-title">{t.title}</h2>
      <p className="muted">{t.lede}</p>
      <p className="muted" style={{ fontSize: '0.85rem' }}>
        {t.scope}
      </p>
      {body}
    </section>
  );
}

/** How a loan ended, from the loan status its closing edge set (1 Repaid, 2 Defaulted, 3 Settled, 5 InternalMatched). */
function endedHow(status: number): string {
  const h = copy.statement.loanView.endedHow;
  if (status === 1) return h.repaid;
  if (status === 2) return h.defaulted;
  if (status === 3) return h.settled;
  if (status === 5) return h.matched;
  return h.other(String(status));
}

function LoanViewPanel({ page }: { page: StatementPage }) {
  const v = page.loanView;
  if (!v) return null;
  const s = copy.statement.loanView;
  // The seller claim is in the loan's lending asset: whole units when the
  // token answers, else base units labelled as such, with the asset.
  const claimAsset = v.terms?.principalAsset ?? null;
  return (
    <section className="card" style={{ marginTop: 16 }}>
      <h2 className="card-title">{s.title(v.loanId)}</h2>
      <p>
        {s.sides}:{' '}
        {v.sides.length === 0
          ? s.noSide
          : v.sides.map((x) => (x === 'lender' ? s.lender : x === 'borrower' ? s.borrower : x)).join(', ')}
      </p>
      {v.terms?.interestRateBps != null ? <p>{s.rate((v.terms.interestRateBps / 100).toString())}</p> : null}
      {v.terms?.durationDays != null ? <p>{s.term(v.terms.durationDays)}</p> : null}
      <p>{v.terms?.openedAt != null ? s.opened(utc(v.terms.openedAt).slice(0, 10)) : s.openedUnknown}</p>
      <p>{v.terms?.dueTimestamp != null ? s.due(utc(v.terms.dueTimestamp).slice(0, 10)) : s.dueUnknown}</p>
      <p>{v.closed ? s.ended(utc(v.closed.at).slice(0, 10), endedHow(v.closed.status)) : s.open}</p>
      {v.sellerClaim ? (
        <p>
          {s.sellerClaimPaid} <TokenAmount asset={claimAsset} units={v.sellerClaim.grossPaid} /> · {s.sellerClaimOwed}{' '}
          <TokenAmount asset={claimAsset} units={v.sellerClaim.grossOwed} />
          {v.sellerClaim.open ? ` · ${s.sellerClaimOpen}` : ''}
        </p>
      ) : null}
      {v.sellerClaim?.incomplete ? <p className="muted">{s.sellerClaimIncomplete}</p> : null}
      {/* Each close as it paid: in its own asset (the collateral for an
          in-kind close), on the claim's net figure, beside what the claim
          still owed then. Never added to the amount paid while open. */}
      {v.sellerClaim?.paidAtClose.map((c, i) => (
        <p key={i}>
          {s.sellerClaimClosePaid} <TokenAmount asset={c.asset === 'unknown' ? null : c.asset} units={c.paid} /> ·{' '}
          {s.sellerClaimCloseGross} <TokenAmount asset={claimAsset} units={c.grossOwed} /> · {s.sellerClaimCloseNet}{' '}
          <TokenAmount asset={claimAsset} units={c.netOwed} />
          {c.fullyPaid ? '' : ` · ${s.sellerClaimCloseShort}`}
        </p>
      ))}
    </section>
  );
}

/** Serialise and hand the file to the browser (as the data-rights export does). */
function downloadJson(filename: string, payload: unknown): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function Statement() {
  const { isConnected, readChain, address } = useActiveChain();
  const { setOpen } = useWalletModal();
  const [period, setPeriod] = useState<StatementPeriod>(() => presetPeriod('last30', new Date()));
  const [asset, setAsset] = useState('');
  const [loan, setLoan] = useState('');
  const [query, setQuery] = useState<StatementQuery | null>(null);
  // Each "Show statement" is its own read: the count is part of the query's
  // key, so a statement asked for again (the same one, or one shown earlier
  // and switched back to) is always read fresh, never answered from a cache.
  const [readNo, setReadNo] = useState(0);
  const [pages, setPages] = useState<StatementPage[]>([]);
  const [visible, setVisible] = useState(ROWS_PER_VIEW);
  const [jsonState, setJsonState] = useState<'idle' | 'busy' | 'failed' | 'partial'>('idle');
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreFailed, setMoreFailed] = useState(false);

  const periodRefusal = checkPeriod(period);
  const assetBad = asset.trim() !== '' && !ADDRESS_RE.test(asset.trim());
  const loanBad = loan.trim() !== '' && !/^\d{1,18}$/.test(loan.trim());

  // Each statement asked for is one generation: a page or file still in
  // flight from an earlier one is dropped when it arrives, never joined to
  // the statement now shown.
  const generation = useRef(0);

  // A different wallet or network is a different statement: drop the old one.
  const identity = `${address ?? ''}|${readChain.chainId}`;
  const [seenIdentity, setSeenIdentity] = useState(identity);
  if (seenIdentity !== identity) {
    setSeenIdentity(identity);
    setQuery(null);
    setPages([]);
    setMoreBusy(false);
    setJsonState('idle');
  }
  useEffect(() => {
    generation.current += 1;
  }, [identity]);

  // The first page is the statement's snapshot: its totals and index marks
  // describe the rows the continuation pages carry. It is read again only
  // when the reader asks (Show again), never on a reconnect or a remount, and
  // any refresh of it starts the continuation over below.
  const first = useQuery({
    queryKey: ['statement', query, readNo],
    enabled: query !== null,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    refetchOnMount: false,
    queryFn: () => fetchStatementPage(query!),
  });

  // Continuation pages belong to the snapshot they followed. When the first
  // page is replaced, the pages fetched after the old one are dropped and any
  // still in flight is ignored, so totals and rows always come from one read.
  const snapshot = first.dataUpdatedAt;
  const [seenSnapshot, setSeenSnapshot] = useState(snapshot);
  if (seenSnapshot !== snapshot) {
    setSeenSnapshot(snapshot);
    setPages([]);
    setVisible(ROWS_PER_VIEW);
    setMoreBusy(false);
    setMoreFailed(false);
    setJsonState('idle');
  }
  useEffect(() => {
    generation.current += 1;
  }, [snapshot]);

  const statement = useMemo(() => {
    if (!first.data?.ok) return null;
    return joinPages([first.data.page, ...pages]);
  }, [first.data, pages]);

  const show = () => {
    if (!address || periodRefusal || assetBad || loanBad) return;
    setPages([]);
    setVisible(ROWS_PER_VIEW);
    setJsonState('idle');
    setMoreFailed(false);
    setMoreBusy(false);
    generation.current += 1;
    const next: StatementQuery = {
      chainId: readChain.chainId,
      address,
      period,
      asset: asset.trim() || undefined,
      loan: loan.trim() ? Number(loan.trim()) : undefined,
    };
    setQuery(next);
    setReadNo((n) => n + 1);
  };

  const showMore = async () => {
    if (!statement || !query) return;
    if (visible < statement.rows.length) {
      setVisible((v) => v + ROWS_PER_VIEW);
      return;
    }
    if (statement.nextAfter === null) return;
    const gen = generation.current;
    setMoreBusy(true);
    const r = await fetchStatementPage(query, statement.nextAfter);
    if (gen !== generation.current) return;
    setMoreBusy(false);
    if (!r.ok) {
      setMoreFailed(true);
      return;
    }
    setPages((p) => [...p, r.page]);
    setVisible((v) => v + ROWS_PER_VIEW);
  };

  const downloadWholeJson = async () => {
    if (!query) return;
    const gen = generation.current;
    setJsonState('busy');
    const r = await fetchWholeStatement(query);
    // A file for a statement no longer shown is dropped; whatever replaced
    // that statement has already set the button back.
    if (gen !== generation.current) return;
    if (!r.ok) {
      setJsonState('failed');
      return;
    }
    downloadJson(jsonFileName(query), { ...r.statement, nextAfter: undefined, complete: r.complete });
    setJsonState(r.complete ? 'idle' : 'partial');
  };

  if (!isConnected || !address) {
    return (
      <div>
        <h1 className="page-title">{copy.statement.title}</h1>
        <p className="page-lede">{copy.statement.lede}</p>
        <EmptyState
          icon={FileText}
          title={copy.wallet.connectFirst}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
              {copy.wallet.connect}
            </button>
          }
        />
      </div>
    );
  }

  const csvUrl = query ? statementCsvUrl(query) : null;
  const refusal = first.data && !first.data.ok ? first.data.refusal : null;
  const rows = statement?.rows ?? [];
  const canShowMore = statement !== null && (visible < rows.length || statement.nextAfter !== null);

  return (
    <div>
      <h1 className="page-title">{copy.statement.title}</h1>
      <p className="page-lede">{copy.statement.lede}</p>

      <section className="card">
        <fieldset style={{ border: 0, padding: 0 }}>
          <legend>{copy.statement.periodLabel}</legend>
          <div className="cluster">
            {PERIOD_PRESETS.map((p) => (
              <button key={p} type="button" className="btn btn-secondary" onClick={() => setPeriod(presetPeriod(p, new Date()))}>
                {copy.statement.presets[p]}
              </button>
            ))}
          </div>
          <div className="cluster" style={{ marginTop: 8 }}>
            <label>
              {copy.statement.fromLabel}{' '}
              <input type="date" value={period.from} onChange={(e) => setPeriod((x) => ({ ...x, from: e.target.value }))} />
            </label>
            <label>
              {copy.statement.toLabel}{' '}
              <input type="date" value={period.to} onChange={(e) => setPeriod((x) => ({ ...x, to: e.target.value }))} />
            </label>
          </div>
          <p className="muted">{copy.statement.utcNote}</p>
          {periodRefusal ? (
            <p role="alert" className="muted">
              {refusalText(periodRefusal)}
            </p>
          ) : null}
        </fieldset>
        <div className="cluster">
          <label>
            {copy.statement.assetLabel}{' '}
            <input value={asset} placeholder={copy.statement.assetPlaceholder} onChange={(e) => setAsset(e.target.value)} spellCheck={false} />
          </label>
          <label>
            {copy.statement.loanLabel}{' '}
            <input value={loan} inputMode="numeric" placeholder={copy.statement.loanPlaceholder} onChange={(e) => setLoan(e.target.value)} />
          </label>
        </div>
        {assetBad ? <p role="alert" className="muted">{refusalText('bad-asset')}</p> : null}
        {loanBad ? <p role="alert" className="muted">{refusalText('bad-loan')}</p> : null}
        <button type="button" className="btn btn-primary" style={{ marginTop: 12 }} disabled={Boolean(periodRefusal || assetBad || loanBad)} onClick={show}>
          {copy.statement.show}
        </button>
      </section>

      {query === null ? null : first.isLoading || first.data === undefined ? (
        <EmptyState icon={LoaderCircle} title={copy.statement.loading} />
      ) : refusal !== null ? (
        <p role="alert">{refusalText(refusal)}</p>
      ) : statement === null ? (
        <UnavailableState body={copy.statement.unavailable} />
      ) : (
        <>
          {statement.marks.length > 0 ? (
            <section className="card" style={{ marginTop: 16 }} role="status">
              <h2 className="card-title">{copy.statement.marksTitle}</h2>
              <ul>
                {statement.marks.map((m, i) => (
                  <li key={i}>{markText(m)}</li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="cluster" style={{ marginTop: 16 }}>
            {csvUrl ? (
              <a className="btn btn-secondary" href={csvUrl} download>
                <Download size={14} aria-hidden="true" /> {copy.statement.downloadCsv}
              </a>
            ) : null}
            <button type="button" className="btn btn-secondary" disabled={jsonState === 'busy'} onClick={downloadWholeJson}>
              <Download size={14} aria-hidden="true" /> {jsonState === 'busy' ? copy.statement.preparing : copy.statement.downloadJson}
            </button>
          </div>
          <p className="muted">{copy.statement.downloadNote}</p>
          {jsonState === 'failed' ? <p role="alert">{copy.statement.downloadFailed}</p> : null}
          {jsonState === 'partial' ? <p role="status">{copy.statement.jsonPartial}</p> : null}

          <LoanViewPanel page={statement} />

          {rows.length === 0 ? (
            <EmptyState icon={FileText} title={copy.statement.empty} />
          ) : (
            <div className="rc-table-wrap st-table-wrap">
              <table className="rc-table st-table">
                <thead>
                  <tr>
                    <th>{copy.statement.colDate}</th>
                    <th>{copy.statement.colKind}</th>
                    <th>{copy.statement.colAmount}</th>
                    <th>{copy.statement.colValue}</th>
                    <th>{copy.statement.colLoan}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, visible).map((r) => (
                    <StatementRowView key={`${r.block}:${r.logIndex}:${r.rule}:${r.kind}:${r.asset}`} row={r} explorer={readChain.blockExplorer} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > 0 ? (
            <p className="muted">
              {copy.statement.rowsShown(Math.min(visible, rows.length))}
            </p>
          ) : null}
          {canShowMore ? (
            <button type="button" className="btn btn-secondary" disabled={moreBusy} onClick={showMore}>
              {moreBusy ? copy.statement.loading : copy.statement.loadMore}
            </button>
          ) : null}
          {moreFailed ? <p role="alert">{copy.statement.unavailable}</p> : null}

          <TotalsView totals={statement.totals} />
          <OwnShareView query={{ chainId: query.chainId, address: query.address, period: query.period }} readNo={readNo} />
        </>
      )}
    </div>
  );
}
