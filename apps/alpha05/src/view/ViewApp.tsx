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
import { OFFER_TYPE_LENDER, positionKey } from '../shared/positions/model';
import { assetName, tokenAmount, type TokenMetaMap } from '../shared/reads/tokenMeta';
import { formatBps, formatUtc, formatUtcDate } from '../shared/ui/format';
import { openViewLink, secretFromHash, type OpenResult } from '../shared/viewLinks/viewLinks';
import { POSITIONS_UNREAD, readViewData, type ViewData } from './viewData';

type Hex = `0x${string}`;
type Active = Extract<OpenResult, { active: true }>;

export function ViewApp({ client = AGENT, hash = window.location.hash }: { client?: AgentClient; hash?: string }) {
  const { text, format } = useCopy();
  const secret = useMemo(() => secretFromHash(hash), [hash]);
  const [opened, setOpened] = useState<OpenResult | null>(null);

  useEffect(() => {
    if (secret === null) return;
    let live = true;
    void openViewLink(client, secret).then((r) => {
      if (live) setOpened(r);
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
        <ActiveView link={opened} />
      )}
    </main>
  );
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
                    <p>
                      {format(r.borrowerSide ? 'viewPage.loanBorrower' : 'viewPage.loanLender', {
                        id: l.id.toString(),
                        principal: legAmount(l.principalAsset, l.assetType, l.principal, l.tokenId, meta, format),
                        collateral: legAmount(l.collateralAsset, l.collateralAssetType, l.collateralAmount, l.collateralTokenId, meta, format),
                      })}
                    </p>
                    <p className="tier-b">{d === null ? text('viewPage.loanDueUnread') : format('viewPage.loanDue', { date: formatUtcDate(Number(d.maturity)) })}</p>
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
  const { text, format } = useCopy();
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
                  {format(r.offerType === OFFER_TYPE_LENDER ? 'viewPage.offerLend' : 'viewPage.offerBorrow', {
                    id: r.id.toString(),
                    amount: legAmount(r.lendingAsset, r.assetType, r.amount, r.tokenId, data.meta, format),
                    rate: `${formatBps(r.interestRateBps)}%`,
                    days: r.durationDays.toString(),
                  })}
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
          {h.value.rows.length === 0 ? (
            <p className="tier-b" data-testid="view-vault-empty">
              {text('viewPage.vaultEmpty')}
            </p>
          ) : (
            <ul className="rows" data-testid="view-vault-rows">
              {h.value.rows.map((r) => {
                const asset = assetName(r.asset, data.meta);
                const key = `${r.standard}:${r.asset}:${r.tokenId}`;
                const line =
                  r.tracked === null
                    ? format('viewPage.vaultRowUnread', { asset })
                    : r.standard === 'erc20'
                      ? format('viewPage.vaultRow', { asset, amount: tokenAmount(r.tracked, r.asset, data.meta, format) })
                      : format('viewPage.vaultRowNft', { asset, tokenId: r.tokenId.toString(), amount: r.tracked.toString() });
                return (
                  <li key={key} className="card" data-testid="view-holding">
                    {line}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** A loan or offer leg: an ERC-20 amount with its symbol, or an NFT by token id. */
function legAmount(asset: Hex, assetType: number, amount: bigint, tokenId: bigint, meta: TokenMetaMap, format: ReturnType<typeof useCopy>['format']): string {
  if (assetType === 0) return tokenAmount(amount, asset, meta, format);
  return `${assetName(asset, meta)} #${tokenId.toString()}`;
}
