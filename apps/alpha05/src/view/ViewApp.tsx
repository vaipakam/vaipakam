/**
 * #4207 — the read-only link page. It loads no wallet code (the build
 * refuses a view chunk graph that reaches one), so it has nothing to sign
 * with. It reads the link's secret from the address after `#`, asks the
 * alert service once which address and network the link shows, and then
 * reads that address on that network only, through public read endpoints.
 *
 * What the page does not show is stated: it covers one network, and a read
 * that fails is unknown, never empty or zero. A link that is withdrawn,
 * expired or was never made shows one line and nothing about the account.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPublicClient, type PublicClient } from 'viem';
import { getSupportedChain, type SupportedChain } from '../chain/chains';
import { httpTransports } from '../chain/readTransport';
import { AGENT, type AgentClient } from '../shared/alerts/agentClient';
import { useCopy } from '../shared/copy/useCopy';
import { ASSET_ERC20, loanObligations, positionKey, type Deadlines, type LiveLoanRow } from '../shared/positions/model';
import { assetName, tokenAmount, type TokenMetaMap } from '../shared/reads/tokenMeta';
import { formatBps, formatScaled, formatSpan, formatUtc } from '../shared/ui/format';
import { openViewLink, secretFromHash, type OpenResult } from '../shared/viewLinks/viewLinks';
import { offerLine } from '../shared/offers/offerLine';
import { useNow } from '../shared/ui/useNow';
import { holdingFigures, type HoldingRow } from '../shared/vault/holdings';
import { POSITIONS_UNREAD, readViewData, type ViewData } from './viewData';

type Hex = `0x${string}`;
type Active = Extract<OpenResult, { active: true }>;

export function ViewApp({ client = AGENT, hash: fixedHash }: { client?: AgentClient; hash?: string }) {
  const { text, format } = useCopy();
  const hash = useLocationHash(fixedHash);
  const secret = useMemo(() => secretFromHash(hash), [hash]);
  // The answer is kept with the secret it was asked for: a new fragment
  // hides the previous link's answer at once and checks the new one.
  const [held, setHeld] = useState<{ secret: string; opened: OpenResult } | null>(null);
  const opened = held !== null && held.secret === secret ? held.opened : null;

  useEffect(() => {
    if (secret === null) return;
    let live = true;
    void openViewLink(client, secret).then((r) => {
      if (live) setHeld({ secret, opened: r });
    });
    return () => {
      live = false;
    };
  }, [client, secret]);

  return (
    <main className="page view-link" aria-labelledby="view-title">
      <h1 id="view-title">{text('viewPage.title')}</h1>
      {secret === null ? (
        <p className="tier-a" data-testid="view-no-secret">
          {text('viewPage.noSecret')}
        </p>
      ) : opened === null ? (
        <p className="tier-b" role="status" data-testid="view-checking">
          {text('viewPage.checking')}
        </p>
      ) : opened.active === 'unreachable' ? (
        <p className="tier-a" data-testid="view-unreachable">
          {format('viewPage.unreachable', { reason: opened.message })}
        </p>
      ) : opened.active === 'unknown' ? (
        <p className="tier-a" data-testid="view-unknown">
          {format('viewPage.unknown', { status: String(opened.status) })}
        </p>
      ) : opened.active === false ? (
        <div data-testid="view-inactive">
          <p className="tier-a">{text('viewPage.inactive')}</p>
          <p className="tier-b">{text('viewPage.inactiveNote')}</p>
        </div>
      ) : (
        <ActiveView key={secret} link={opened} />
      )}
    </main>
  );
}

/** The address's fragment, kept current: opening another link in the same
 *  tab changes only the fragment, which reloads nothing. */
function useLocationHash(fixed: string | undefined): string {
  const [hash, setHash] = useState(() => fixed ?? window.location.hash);
  useEffect(() => {
    if (fixed !== undefined) return;
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, [fixed]);
  return fixed ?? hash;
}

function ActiveView({ link }: { link: Active }) {
  const { text, format } = useCopy();
  const chain = getSupportedChain(link.chainId);
  if (!chain) {
    return (
      <p className="tier-a" data-testid="view-chain-not-served">
        {format('viewPage.chainNotServed', { chainId: String(link.chainId) })}
      </p>
    );
  }
  return (
    <div data-testid="view-active" data-chain={chain.chainId}>
      <dl className="view-facts">
        <dt>{text('viewPage.address')}</dt>
        <dd>
          <code data-testid="view-address">{link.wallet}</code>
        </dd>
        <dt>{text('viewPage.network')}</dt>
        <dd data-testid="view-network">{chain.name}</dd>
      </dl>
      <p className="tier-a" data-testid="view-scope">
        {format('viewPage.scope', { network: chain.name })}
      </p>
      <p className="tier-b">{text('viewPage.readOnly')}</p>
      <p className="tier-b" data-testid="view-expires">
        {format('viewPage.expires', { date: formatUtc(link.expiresAt) })}
      </p>
      <AccountView chain={chain} account={link.wallet} />
    </div>
  );
}

const readClients = new Map<number, PublicClient>();
function readClient(chain: SupportedChain): PublicClient {
  let c = readClients.get(chain.chainId);
  if (!c) {
    c = createPublicClient({ transport: httpTransports(chain.rpcEndpoints) }) as PublicClient;
    readClients.set(chain.chainId, c);
  }
  return c;
}

function AccountView({ chain, account }: { chain: SupportedChain; account: Hex }) {
  const { text, format } = useCopy();
  const [state, setState] = useState<{ data: ViewData; at: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const read = useCallback(async () => {
    setBusy(true);
    const data = await readViewData(readClient(chain), chain.diamondAddress, account);
    setState({ data, at: Math.floor(Date.now() / 1000) });
    setBusy(false);
  }, [chain, account]);
  useEffect(() => {
    // The first read starts when the page opens; a later one only on request.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void read();
  }, [read]);

  if (state === null) {
    return (
      <p className="tier-b" role="status" data-testid="view-reading">
        {text('viewPage.reading')}
      </p>
    );
  }
  const { data, at } = state;
  return (
    <>
      <p className="tier-b" data-testid="view-read-at">
        {format('viewPage.readAt', { time: formatUtc(at) })}{' '}
        <button type="button" className="btn" disabled={busy} onClick={() => void read()} data-testid="view-read-again">
          {text('viewPage.readAgain')}
        </button>
      </p>
      <LoansSection data={data} />
      <OffersSection data={data} />
      <VaultSection data={data} />
    </>
  );
}

function LoansSection({ data }: { data: ViewData }) {
  const { text, format } = useCopy();
  const meta = data.meta;
  const b = data.book;
  return (
    <section className="home-section" aria-labelledby="view-loans" data-testid="view-loans">
      <h2 id="view-loans">{text('viewPage.loansTitle')}</h2>
      {!b.ok ? (
        <p className="tier-a" data-testid="view-loans-failed">
          {format('viewPage.loansFailed', { reason: b.reason })}
        </p>
      ) : (
        <>
          {!b.value.loans.complete && <p className="tier-a">{text('viewPage.loansIncomplete')}</p>}
          {b.value.loans.rows.length === 0 ? (
            <p className="tier-b" data-testid="view-loans-none">
              {text('viewPage.loansNone')}
            </p>
          ) : (
            <ul className="rows" data-testid="view-loan-rows">
              {b.value.loans.rows.map((r) => {
                const l = r.loan;
                const d = b.value.loans.deadlines[positionKey(r)] ?? null;
                return (
                  <li key={positionKey(r)} className="card" data-testid="view-loan">
                    <p className="row-head">{format('viewPage.loanHead', { id: l.id.toString(), side: text(r.borrowerSide ? 'positions.sideBorrower' : 'positions.sideLender') })}</p>
                    <p className="tier-b">
                      {l.assetType === ASSET_ERC20
                        ? format('positions.loanTerms', { amount: tokenAmount(l.principal, l.principalAsset, meta, format), rate: formatBps(l.interestRateBps), days: l.durationDays.toString() })
                        : format('positions.loanRental', { asset: legAmount(l.principalAsset, l.assetType, l.principal, l.tokenId, meta, format), days: l.durationDays.toString() })}
                    </p>
                    {/* An NFT rental carries no collateral leg. */}
                    {l.assetType === ASSET_ERC20 && (
                      <p className="tier-b">{format('positions.loanCollateral', { amount: legAmount(l.collateralAsset, l.collateralAssetType, l.collateralAmount, l.collateralTokenId, meta, format) })}</p>
                    )}
                    <ObligationLines row={r} deadlines={d} meta={meta} />
                    {d?.periodic && !d.periodic.enforced && <p className="tier-b">{text('positions.interestCheckpointsOff')}</p>}
                    {d && d.pauseCredit > 0n && <p className="tier-b">{format('positions.loanPauseCredit', { credit: formatSpan(Number(d.pauseCredit)) })}</p>}
                    <p className="tier-b">{r.healthFactor !== null ? format('positions.loanHealth', { hf: formatScaled(r.healthFactor) }) : text('positions.loanHealthNone')}</p>
                  </li>
                );
              })}
            </ul>
          )}
          {(b.value.ended.rows.length > 0 || !b.value.ended.complete) && (
            <p className="tier-b">
              {format('viewPage.endedCount', { count: `${b.value.ended.rows.length}${b.value.ended.complete ? '' : '+'}` })}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function OffersSection({ data }: { data: ViewData }) {
  const copy = useCopy();
  const { text, format } = copy;
  const o = data.offers;
  return (
    <section className="home-section" aria-labelledby="view-offers" data-testid="view-offers">
      <h2 id="view-offers">{text('viewPage.offersTitle')}</h2>
      {!o.ok ? (
        <p className="tier-a" data-testid="view-offers-failed">
          {format('viewPage.offersFailed', { reason: o.reason })}
        </p>
      ) : (
        <>
          {!o.value.complete && <p className="tier-a">{text('viewPage.offersIncomplete')}</p>}
          {o.value.rows.length === 0 ? (
            <p className="tier-b" data-testid="view-offers-none">
              {text('viewPage.offersNone')}
            </p>
          ) : (
            <ul className="rows" data-testid="view-offer-rows">
              {o.value.rows.map((r) => (
                <li key={r.id.toString()} className="card" data-testid="view-offer">
                  {offerLine(r, data.meta, copy)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function VaultSection({ data }: { data: ViewData }) {
  const { text, format } = useCopy();
  const h = data.holdings;
  return (
    <section className="home-section" aria-labelledby="view-vault" data-testid="view-vault">
      <h2 id="view-vault">{text('viewPage.vaultTitle')}</h2>
      {!h.ok ? (
        <p className="tier-a" data-testid="view-vault-failed">
          {h.reason === POSITIONS_UNREAD ? text('viewPage.vaultNoPositions') : format('viewPage.vaultFailed', { reason: h.reason })}
        </p>
      ) : h.value.vault === null ? (
        <p className="tier-b" data-testid="view-vault-none">
          {text('viewPage.vaultNone')}
        </p>
      ) : (
        <>
          {(!h.value.listComplete || !h.value.positionsComplete) && <p className="tier-a">{text('viewPage.vaultIncomplete')}</p>}
          {h.value.rows.length === 0 && h.value.collections.length === 0 ? (
            <p className="tier-b" data-testid="view-vault-empty">
              {text('viewPage.vaultEmpty')}
            </p>
          ) : (
            <ul className="rows" data-testid="view-vault-rows">
              {h.value.rows.map((r) => (
                <HoldingLine key={`${r.standard}:${r.asset}:${r.tokenId}`} row={r} meta={data.meta} />
              ))}
            </ul>
          )}
          {h.value.collections.length > 0 && (
            <div data-testid="view-vault-collections">
              <p className="tier-a">{text('viewPage.collections')}</p>
              <ul className="rows">
                {h.value.collections.map((c) => (
                  <li key={c.asset} className="card">
                    {assetName(c.asset, data.meta)} <code>{c.asset}</code>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** Both obligations a live loan answers to (`loanObligations`, the Positions
 *  page's rule): the final due date and, where an enforced interest cadence
 *  has interest owed, the current checkpoint. Either can let collateral be
 *  sold first, so neither is hidden behind the other. Worded for a viewer,
 *  not the owner. */
function ObligationLines({ row, deadlines, meta }: { row: LiveLoanRow; deadlines: Deadlines | null; meta: TokenMetaMap }) {
  const { text, format } = useCopy();
  const nowSec = Math.floor(useNow() / 1000);
  const o = loanObligations(row, deadlines, nowSec);
  const l = row.loan;
  const rental = l.assetType !== ASSET_ERC20;
  const owed = (v: bigint) => tokenAmount(v, l.principalAsset, meta, format);
  const s = o.stage;
  const stage =
    s.kind === 'fallback'
      ? text('viewPage.stageFallback')
      : s.kind === 'deadline-unknown'
        ? text('viewPage.stageUnknown')
        : s.kind === 'running' || s.kind === 'due-soon'
          ? format(rental ? 'viewPage.stageRentalRunning' : 'viewPage.stageRunning', { when: formatUtc(s.dueAt) })
          : s.kind === 'in-grace'
            ? format('viewPage.stageInGrace', { due: formatUtc(s.dueAt), graceEnd: formatUtc(s.graceEndsAt) })
            : format('viewPage.stageGraceOver', { when: formatUtc(s.graceEndedAt) });
  const i = o.interest;
  const interest =
    i === null
      ? null
      : i.kind === 'interest-later' || i.kind === 'interest-soon'
        ? format('viewPage.interestLater', { amount: owed(i.shortfall), when: formatUtc(i.dueAt) })
        : i.kind === 'interest-in-grace'
          ? format('viewPage.interestInGrace', { amount: owed(i.shortfall), due: formatUtc(i.dueAt), graceEnd: formatUtc(i.graceEndsAt) })
          : format('viewPage.interestOverdue', { amount: owed(i.shortfall), when: formatUtc(i.graceEndedAt) });
  const urgent = (k: string) => k !== 'running' && k !== 'due-soon' && k !== 'interest-later' && k !== 'interest-soon';
  return (
    <>
      <p className={urgent(s.kind) ? 'tier-a' : 'tier-b'} data-testid="view-loan-stage" data-stage={s.kind}>
        {stage}
      </p>
      {i !== null && interest !== null && (
        <p className={urgent(i.kind) ? 'tier-a' : 'tier-b'} data-testid="view-loan-interest" data-stage={i.kind}>
          {interest}
        </p>
      )}
    </>
  );
}

/** One vault row by the Vault page's own rule (`holdingFigures`): what is
 *  counted is the smaller of the vault's balance and the protocol's count, a
 *  shortfall and an uncounted part are stated, and a row with any figure
 *  unread shows none as free or held. */
function HoldingLine({ row: r, meta }: { row: HoldingRow; meta: TokenMetaMap }) {
  const { text, format } = useCopy();
  const f = holdingFigures(r);
  const nft = r.standard !== 'erc20';
  const amount = (v: bigint) => (nft ? v.toString() : tokenAmount(v, r.asset, meta, format));
  const figure = (v: bigint | null) => (v === null ? text('viewPage.unreadFigure') : amount(v));
  const name = nft ? `${assetName(r.asset, meta)} #${r.tokenId.toString()}` : assetName(r.asset, meta);
  return (
    <li className="card" data-testid="view-holding">
      <p className="row-head">{name}</p>
      <dl className="facts">
        <dt className="tier-b">{text('viewPage.colCounted')}</dt>
        <dd>{figure(f.counted)}</dd>
        <dt className="tier-b">{text('viewPage.colWithdrawable')}</dt>
        <dd>{figure(f.withdrawable)}</dd>
        <dt className="tier-b">{text('viewPage.colHeld')}</dt>
        <dd>{figure(f.held)}</dd>
      </dl>
      {f.unread && <p className="tier-a">{text('viewPage.rowUnread')}</p>}
      {f.listed !== null && f.listed > 0n && <p className="tier-b">{format('viewPage.listed', { amount: amount(f.listed) })}</p>}
      {f.short && r.inVault !== null && r.listed !== null && r.tracked !== null && <p className="tier-a">{format('viewPage.short', { held: amount(r.inVault + r.listed), tracked: amount(r.tracked) })}</p>}
      {f.untracked !== null && f.untracked > 0n && <p className="tier-a">{format('viewPage.untracked', { amount: amount(f.untracked) })}</p>}
    </li>
  );
}

/** A loan or offer leg: an ERC-20 amount with its symbol, or an NFT by token id. */
function legAmount(asset: Hex, assetType: number, amount: bigint, tokenId: bigint, meta: TokenMetaMap, format: ReturnType<typeof useCopy>['format']): string {
  if (assetType === ASSET_ERC20) return tokenAmount(amount, asset, meta, format);
  return format('asset.nft', { id: tokenId.toString(), asset: assetName(asset, meta) });
}
