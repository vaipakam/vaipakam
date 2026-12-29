import { useState } from 'react';
import { useCopy } from '../copy/useCopy';
import { readText, textCut, type Receipt as ReceiptModel, type ReceiptRow, type ReceiptText, type ReceiptValue } from '../receipt/types';
import { formatAge, formatFigure, formatUnits, shortAddress } from './format';
import { Icon } from './Icon';
import { RiskBar } from './RiskBar';
import { RISKS_PATH } from '../risk/keyRisks';

/** What a surface knows about an asset; `null` when it has not identified it. */
export interface AssetInfo {
  symbol: string;
  decimals: number;
}

export interface ReceiptProps {
  receipt: ReceiptModel;
  describeAsset: (asset: `0x${string}`) => AssetInfo | null;
  /** The clock the age of the read is measured against (unix ms). */
  nowMs: number;
}

/** A value rendered as the receipt states it: a figure only where the
 *  asset is identified (RB-FUNDS: never a figure the surface cannot
 *  substantiate), and an unknown as an unknown with its reason. An amount
 *  is shown short (`formatFigure`, marked "≈" when digits were dropped)
 *  unless `exact` asks for every digit; `cut` says the two differ. */
export function renderValue(
  value: ReceiptValue,
  describeAsset: ReceiptProps['describeAsset'],
  unknownWord: string,
  exact = false,
): { text: string; unknown: boolean; cut: boolean; full: string | null } {
  switch (value.kind) {
    case 'amount': {
      const asset = describeAsset(value.asset);
      if (!asset) return { text: `${unknownWord}: asset ${shortAddress(value.asset)} not identified`, unknown: true, cut: false, full: null };
      const full = `${formatUnits(value.amount, asset.decimals)} ${asset.symbol}`;
      const f = formatFigure(value.amount, asset.decimals);
      const short = `${f.cut ? '≈ ' : ''}${f.text} ${asset.symbol}`;
      return { text: exact ? full : short, unknown: false, cut: f.cut, full };
    }
    case 'text':
      // A text that embeds a shortened figure carries its exact version.
      if (value.exact === undefined || value.exact === value.text) return { text: value.text, unknown: false, cut: false, full: null };
      return { text: exact ? value.exact : value.text, unknown: false, cut: true, full: value.exact };
    case 'time':
      return { text: new Date(value.unixSeconds * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC', unknown: false, cut: false, full: null };
    case 'unknown':
      return { text: `${unknownWord}: ${value.why}`, unknown: true, cut: false, full: null };
  }
}

function Rows({ rows, describeAsset, exact }: { rows: readonly ReceiptRow[]; describeAsset: ReceiptProps['describeAsset']; exact: boolean }) {
  const { text } = useCopy();
  const unknownWord = text('receipt.unknown');
  return (
    <dl className="facts">
      {rows.map((row) => {
        const v = renderValue(row.value, describeAsset, unknownWord, exact);
        return [
          <dt key={`${row.label}-t`} className={row.binding ? 'tier-a' : 'tier-b'} data-moves-out={row.movesOut ? 'true' : undefined}>
            {row.movesOut && <Icon meaning="money-out" size={16} />}
            {row.label}
          </dt>,
          <dd
            key={`${row.label}-d`}
            className={[v.unknown ? 'value-unknown' : '', row.value.kind === 'amount' ? 'value-amount' : ''].filter(Boolean).join(' ') || undefined}
            data-binding={row.binding ? 'true' : undefined}
            title={v.cut && !exact ? (v.full ?? undefined) : undefined}
          >
            {v.unknown && <Icon meaning="unknown" size={16} />}
            {v.text}
            {row.note !== undefined && (
              <span className="receipt-note tier-a" data-testid="receipt-row-note">
                {readText(row.note, exact)}
              </span>
            )}
            {row.sum && (
              <details className="receipt-sum" data-testid="receipt-row-sum">
                <summary>{row.sum.label}</summary>
                {row.sum.body.map((b) => (
                  <p key={readText(b, false)}>{readText(b, exact)}</p>
                ))}
              </details>
            )}
          </dd>,
        ];
      })}
    </dl>
  );
}

function Consequences({ lines, exact, label }: { lines: readonly ReceiptText[]; exact: boolean; label: string }) {
  if (lines.length === 0) return null;
  return (
    <ul className="consequences tier-a" aria-label={label}>
      {lines.map((c) => (
        <li key={readText(c, false)} title={textCut(c) && !exact ? readText(c, true) : undefined}>
          {readText(c, exact)}
        </li>
      ))}
    </ul>
  );
}

/**
 * RB-CONFIDENCE — the receipt shown before signing: every row the protocol
 * will act on, the binding rows marked, every consequence stated, the
 * number of wallet prompts, and when its inputs were last read.
 */
export function Receipt({ receipt, describeAsset, nowMs }: ReceiptProps) {
  const { text, format } = useCopy();
  const [exact, setExact] = useState(false);
  const rows = [...receipt.rows, ...(receipt.groups?.flatMap((g) => g.rows) ?? [])];
  const consequences = [...receipt.consequences, ...(receipt.groups?.flatMap((g) => g.consequences) ?? [])];
  const anyCut =
    rows.some(
      (row) => renderValue(row.value, describeAsset, '').cut || (row.note !== undefined && textCut(row.note)) || (row.sum?.body.some(textCut) ?? false),
    ) ||
    consequences.some(textCut) ||
    (receipt.sections?.some((sec) => sec.body.some(textCut)) ?? false) ||
    (receipt.ifWrong !== undefined && textCut(receipt.ifWrong));
  return (
    <section className="receipt" aria-label={receipt.title}>
      <div className="receipt-heading">
        <h2>{receipt.title}</h2>
        <p className="receipt-prompts tier-b">
          {receipt.afterPrompts
            ? format('receipt.promptsThen', { count: String(receipt.prompts), after: String(receipt.afterPrompts) })
            : format('receipt.prompts', { count: String(receipt.prompts) })}
        </p>
      </div>
      <Rows rows={receipt.rows} describeAsset={describeAsset} exact={exact} />
      {receipt.groups?.map((g) => (
        <div className="receipt-group" key={g.title} data-testid="receipt-group">
          <h3>{g.title}</h3>
          <Rows rows={g.rows} describeAsset={describeAsset} exact={exact} />
          <Consequences lines={g.consequences} exact={exact} label={text('receipt.consequences')} />
        </div>
      ))}
      {[receipt.risk ?? []].flat().map((risk) => (
        <RiskBar key={risk.of ?? 'loan'} risk={risk} />
      ))}
      {anyCut && (
        <button type="button" className="btn btn-link receipt-exact" aria-pressed={exact} onClick={() => setExact((x) => !x)} data-testid="receipt-exact">
          {text(exact ? 'receipt.showShort' : 'receipt.showExact')}
        </button>
      )}
      {receipt.ifWrong !== undefined && (
        <p className="if-wrong tier-a" data-testid="receipt-if-wrong">
          <strong>{text('keyRisks.ifWrong')}:</strong> {readText(receipt.ifWrong, exact)}{' '}
          <a href={RISKS_PATH} target="_blank" rel="noreferrer">
            {text('keyRisks.all')}
          </a>
        </p>
      )}
      {receipt.sections?.map((sec) => (
        <div className="receipt-section tier-a" key={sec.title} data-testid="receipt-section">
          <h4>{sec.title}</h4>
          {sec.body.map((b) => (
            <p key={readText(b, false)}>{readText(b, exact)}</p>
          ))}
        </div>
      ))}
      <Consequences lines={receipt.consequences} exact={exact} label={text('receipt.consequences')} />
      <p className="receipt-read tier-b">{format('receipt.readAt', { age: formatAge((nowMs - receipt.readAt) / 1000) })}</p>
    </section>
  );
}
