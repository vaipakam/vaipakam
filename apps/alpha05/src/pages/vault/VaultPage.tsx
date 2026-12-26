import { PlaceIcon } from '../../shared/ui/Icon';
import { ServiceSection } from '../../shared/capability/ServiceSection';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { useOwnStateClient, type OwnStateClient } from '../../chain/ownRail';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { pageHandoff } from '../../routes/pageMap';
import { AddressActions } from '../../shared/address/AddressActions';
import { usePlatformToken } from '../../shared/consent/holdDiscount';
import { readPaused } from '../../shared/claims/sellerClaim';
import { useCopy } from '../../shared/copy/useCopy';
import type { CopyKey } from '../../shared/copy/useCopy';
import { WhyLink } from '../../shared/help/WhyLink';
import { usePositionBook } from '../../shared/positions/usePositionBook';
import { assetName, tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { FrozenNotice, useFrozenState, useOpeningState } from '../../shared/sanctions/FrozenNotice';
import { DisclosureCard } from '../../shared/ui/DisclosureCard';
import { SectionHeading } from '../../shared/ui/SectionHeading';
import { OwnStamp } from '../../shared/ui/OwnStamp';
import { SafetyCard } from '../../shared/protection/SafetyCard';
import { ProtectionReminder } from '../../shared/protection/ProtectionOffer';
import { readReminderFacts } from '../../shared/protection/protectPrompt';
import { EscapeNotice } from '../../shared/vault/EscapeNotice';
import { VaultCodeSection } from '../../shared/vaultCode/VaultCodeSection';
import { UnrecognisedItems } from '../../shared/vault/UnrecognisedItems';
import type { UnrecognisedItem } from '../../shared/vault/unrecognised';
import { balanceLines, readSlotCapital } from '../../shared/vault/balances';
import { holdingFigures, shownRows, type HoldingRow, type HoldingSource } from '../../shared/vault/holdings';
import { useVaultHoldings } from '../../shared/vault/useVaultHoldings';
import { CreateVault, useCreateVaultHeld } from '../../shared/vault/CreateVault';
import { DepositVault, useDepositHeld } from '../../shared/vault/DepositVault';
import { useWithdrawHeld, WithdrawVault } from '../../shared/vault/WithdrawVault';
import type { WithdrawSubject } from '../../shared/vault/withdraw';

type Hex = `0x${string}`;

const SOURCE: Record<HoldingSource, CopyKey> = { deposit: 'vault.sourceDeposit', loan: 'vault.sourceLoan', offer: 'vault.sourceOffer', intent: 'vault.sourceIntent' };

/**
 * Vault (ACC-20, ACC-21, ACC-24): the connected wallet's own vault on its
 * chain. Its address and what it is; with none yet, a way to create it. Each
 * asset the page can find, with the protocol's own figures: what the
 * protocol counts as the wallet's there, what may be withdrawn now, and what
 * the wallet's positions keep; an asset that reached the vault outside the
 * protocol is said to be uncounted, with the route to adopt it. Which assets
 * the page could not look for is said, never implied.
 *
 * A deposit moves an asset in (ACC-22) and a withdrawal takes what is free
 * back to this wallet (ACC-23), each from its own panel.
 */
export function VaultPage() {
  const copy = useCopy();
  const { text, format } = copy;
  const { status, chainId } = useAccount();
  const connected = status === 'connected';
  const served = connected && getSupportedChain(chainId) !== null;
  const own = useOwnStateClient();
  const book = usePositionBook();
  const chain = book.chain;
  const diamond = book.diamond;
  const account = book.account;
  const { holdings, offers } = useVaultHoldings(book);
  const slots = useOwnRead(['vault', 'slotCapital', diamond], (c) => readSlotCapital(c, diamond, account), { enabled: chain !== null });
  const lent = (book.loans.data?.rows ?? []).filter((r) => !r.borrowerSide).map((r) => r.loan);
  const vpfi = usePlatformToken(chain).read;
  const data = holdings.data;
  const meta = useTokenMeta(data ? [...data.rows.map((r) => r.asset), ...data.collections.map((c) => c.asset)] : []).data;
  const frozen = useFrozenState(diamond, served && own ? own.account : null);
  const opening = useOpeningState(diamond, served && own ? own.account : null);
  const depositRefused = opening === 'flagged' || opening === 'unavailable';
  const create = useCreateVaultHeld();
  const deposit = useDepositHeld();
  const withdraw = useWithdrawHeld();
  const depositButton = useRef<HTMLButtonElement>(null);
  const depositHeading = useRef<HTMLHeadingElement>(null);
  const withdrawHeading = useRef<HTMLHeadingElement>(null);
  const openWithdraw = (s: WithdrawSubject) => {
    withdraw.open(s);
    // The panel sits above the list: bring it into view on a phone.
    requestAnimationFrame(() => withdrawHeading.current?.focus());
  };
  const paused = useOwnRead(['vault', 'paused', diamond], (c) => readPaused(c, diamond), { enabled: chain !== null, perBlock: true });
  // PLT-071: depositing is never asked for the Terms (#4242). A deposit only
  // moves the wallet's own money into its own vault and opens no position;
  // the Terms are asked at the step that opens one.
  const openDeposit = () => {
    deposit.setOpen(true);
    requestAnimationFrame(() => depositHeading.current?.focus());
  };
  const closeDeposit = () => {
    deposit.setOpen(null);
    requestAnimationFrame(() => depositButton.current?.focus());
  };
  const [showAll, setShowAll] = useState(false);
  const positionsFailed = book.read.state === 'failed' || offers.state === 'failed';

  const decimals = (a: Hex) => meta?.[a.toLowerCase()]?.decimals ?? null;
  const shown = data ? shownRows(data.rows, decimals, showAll) : { rows: [], hidden: 0 };
  return (
    <main className="page vault" aria-labelledby="vault-title">
      <header className="workspace-heading vault-heading">
        <h1 id="vault-title"><PlaceIcon place="/vault" size={27} />{text('vault.title')}</h1>
        {served && chain && own && !deposit.held && paused.data !== true && !depositRefused && (
          <button ref={depositButton} type="button" className="btn btn-primary" onClick={openDeposit} data-testid="vault-deposit-open">
            {text('vaultDeposit.open')}
          </button>
        )}
      </header>
      {!connected && <p className="tier-b">{text('vault.connectPrompt')}</p>}
      {connected && !served && <p className="tier-b">{text('positions.unsupportedChain')}</p>}
      {served && chain && own && (
        <>
          <FrozenNotice state={frozen} />
          <OwnStamp reads={[holdings, book.read, offers]} />
          <nav className="section-jumps" aria-label={text('vault.sectionLinks')}>
            {data && data.vault !== null && <Link to="#vault-holdings">{text('vault.holdingsTitle')}</Link>}
            <Link to="#vault-safety">{text('safety.cardTitle')}</Link>
          </nav>
          {data === null && holdings.state !== 'failed' && <p className="tier-b">{text('vault.reading')}</p>}
          {holdings.state === 'failed' && data === null && (
            <p className="tier-a" data-testid="vault-failed">
              {format('vault.failed', { reason: holdings.error ?? '' })}
            </p>
          )}
          {(create.held || (data !== null && data.vault === null)) && (
            <section className="home-section" aria-labelledby="vault-none" data-testid="vault-none">
              {data?.vault === null && (
                <>
                  <h2 id="vault-none">{text('vault.noneTitle')}</h2>
                  <p className="tier-b">{text('vault.noneBody')}</p>
                </>
              )}
              {create.held ? (
                <CreateVault chain={chain} own={own} onClose={() => create.setOpen(null)} />
              ) : frozen === 'flagged' ? (
                <p className="tier-a">{text('vault.createFlagged')}</p>
              ) : (
                <button type="button" className="btn btn-primary" onClick={() => create.setOpen(true)} data-testid="vault-create">
                  {text('vault.create')}
                </button>
              )}
            </section>
          )}
          <EscapeNotice chain={chain} account={own.account} />
          {deposit.held && (
            <section className="home-section" aria-labelledby="vault-deposit" data-testid="vault-deposit">
              <h2 id="vault-deposit" ref={depositHeading} tabIndex={-1}>{text('vaultDeposit.formTitle')}</h2>
              <DepositVault chain={chain} own={own} onClose={closeDeposit} />
            </section>
          )}
          {!deposit.held && paused.data === true && (
            <p className="tier-a" data-testid="vault-deposit-paused">{text('vaultDeposit.paused')}</p>
          )}
          {!deposit.held && paused.data !== true && depositRefused && (
            <p className="tier-a" data-testid="vault-deposit-refused">{text(opening === 'flagged' ? 'vaultDeposit.flagged' : 'vaultDeposit.screenUnavailable')}</p>
          )}
          {data !== null && data.vault !== null && (
            <>
              {withdraw.subject !== null && (
                <section className="home-section" aria-labelledby="vault-withdraw" data-testid="vault-withdraw">
                  <h2 id="vault-withdraw" ref={withdrawHeading} tabIndex={-1}>{text('vaultWithdraw.formTitle')}</h2>
                  <WithdrawVault
                    key={`${withdraw.subject.standard}:${withdraw.subject.asset}:${withdraw.subject.tokenId}`}
                    chain={chain}
                    own={own}
                    subject={withdraw.subject}
                    onClose={() => withdraw.open(null)}
                  />
                </section>
              )}
              <section className="home-section portfolio-panel" aria-labelledby="vault-holdings">
                <div className="vault-heading vault-holdings-heading">
                  <SectionHeading id="vault-holdings">{text('vault.holdingsTitle')}</SectionHeading>
                  <WhyLink summaryKey="vault.whySummary" detailKey="vault.why" contextId="vault-holdings" />
                </div>
                {positionsFailed && <p className="tier-a">{format('vault.positionsFailed', { reason: book.read.error ?? offers.error ?? '' })}</p>}
                {!positionsFailed && !data.positionsComplete && <p className="tier-a">{text('vault.positionsIncomplete')}</p>}
                {!data.listComplete && <p className="tier-a">{text('vault.listIncomplete')}</p>}
                {shown.rows.length === 0 && shown.hidden === 0 && (
                  <p className="tier-b home-empty" data-testid="vault-empty">
                    {text('vault.empty')}
                  </p>
                )}
                {shown.rows.length > 0 && (
                  <ul className="rows" data-testid="vault-rows">
                    {shown.rows.map((r) => (
                      <HoldingCard
                        key={`${r.standard}:${r.asset}:${r.tokenId}`}
                        row={r}
                        meta={meta}
                        vpfi={vpfi.data ?? null}
                        onWithdraw={withdraw.subject === null ? openWithdraw : null}
                      />
                    ))}
                  </ul>
                )}
                {shown.hidden > 0 || showAll ? (
                  <button type="button" className="btn" onClick={() => setShowAll((v) => !v)} data-testid="vault-toggle-hidden">
                    {showAll ? text('vault.hideHidden') : format('vault.showHidden', { count: String(shown.hidden) })}
                  </button>
                ) : null}
                {data.collections.length > 0 && (
                  <div data-testid="vault-collections">
                    <h3>{text('vaultWithdraw.collectionsTitle')}</h3>
                    <p className="tier-a">{text('vault.collections')}</p>
                    <ul className="rows">
                      {data.collections.map((c) => (
                        <li key={c.asset} className="card" data-vault-collection={c.asset.toLowerCase()}>
                          <p className="row-head">{assetName(c.asset, meta)}</p>
                          <p className="vault-asset-address">
                            <code>{c.asset}</code>
                          </p>
                          {withdraw.subject === null && (
                            <div className="form-actions">
                              <button
                                type="button"
                                className="btn"
                                onClick={() => openWithdraw({ standard: c.standard, asset: c.asset, tokenId: null })}
                                data-testid={`vault-withdraw-collection-${c.asset.toLowerCase()}`}
                              >
                                {text('vaultWithdraw.withdrawToken')}
                              </button>
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <ServiceSection of="unrecognised" instead={<p className="tier-a">{text('vault.discoveryUnlisted')}</p>}>
                  <p className="tier-b">{text('vault.discoveryNote')}</p>
                </ServiceSection>
              </section>
              {book.loans.data !== null && (slots.data !== null || slots.state === 'failed') && (
                <BalanceLines lines={balanceLines(data.rows, slots.data, { loans: lent, complete: book.loans.data.complete })} meta={meta} slotsError={slots.data === null ? (slots.error ?? '') : null} slotsPartial={slots.data !== null && !slots.data.complete} />
              )}
              <DisclosureCard id="vault-address" title={text('vault.address')}>
                <p className="vault-address">
                  <AddressActions address={data.vault} explorer={chain.blockExplorer} full testId="vault-address-value" />
                </p>
              </DisclosureCard>
              <p className="tier-a">{text('vault.ownNote')}</p>
              <ServiceSection of="unrecognised">
                <UnrecognisedItems chain={chain} account={account} action={(i) => <RecoverLink item={i} />} />
              </ServiceSection>
            </>
          )}
          {/* Read on its own facts, never behind holdings discovery, so a failed
              holdings scan can never hide Lock now or a safety send in flight. */}
          {data !== null && data.vault !== null && (
            // Keyed by wallet and network, so one identity's reminder record
            // and visit state never carry over to another's.
            <ProtectionReminderSlot key={`${own.chainId}:${own.account.toLowerCase()}`} chain={chain} own={own} rows={data.rows} complete={data.listComplete && data.positionsComplete} block={data.block} />
          )}
          <SafetyCard own={own} chain={chain} />
          <VaultCodeSection own={own} chain={chain} />
        </>
      )}
    </main>
  );
}

/** One asset: the protocol's figures for it, how the page found it, and
 *  what is uncounted or short, each said in words. */
function HoldingCard({
  row: r,
  meta,
  vpfi,
  onWithdraw,
}: {
  row: HoldingRow;
  meta: TokenMetaMap | null;
  vpfi: Hex | null;
  /** Opens this asset's withdrawal; null while another one is open. */
  onWithdraw: ((s: WithdrawSubject) => void) | null;
}) {
  const { text, format } = useCopy();
  const f = holdingFigures(r);
  const nft = r.standard !== 'erc20';
  const amount = (v: bigint) => (nft ? v.toString() : tokenAmount(v, r.asset, meta, format));
  const figure = (v: bigint | null): ReactNode => (v === null ? <span className="tier-a">{text('vault.unreadFigure')}</span> : amount(v));
  const name = nft ? format('asset.nftToken', { asset: assetName(r.asset, meta), id: r.tokenId.toString() }) : assetName(r.asset, meta);
  const isVpfi = vpfi !== null && !nft && r.asset.toLowerCase() === vpfi.toLowerCase();
  const rewards = pageHandoff('/rewards');
  // The link fills in the asset only (ACC-24): Recover reads everything
  // else itself, and the reader chooses there whether to adopt or disown.
  const recoverPage = pageHandoff('/recover');
  const recover: ReturnType<typeof pageHandoff> =
    recoverPage.kind === 'here' ? { kind: 'here', to: `/recover?asset=${r.asset}${nft ? `&id=${r.tokenId.toString()}` : ''}` } : recoverPage;
  const key = `${r.standard}:${r.asset.toLowerCase()}:${r.tokenId.toString()}`;
  return (
    <li className="card" data-vault-row={key}>
      <p className="row-head">{name}</p>
      <p className="vault-asset-address">
        <code>{r.asset}</code>
      </p>
      <dl className="facts">
        <dt className="tier-b">{text('vault.colCounted')}</dt>
        <dd data-testid={`vault-counted-${key}`}>{figure(f.counted)}</dd>
        <dt className="tier-b">{text('vault.colWithdrawable')}</dt>
        <dd data-testid={`vault-withdrawable-${key}`}>{figure(f.withdrawable)}</dd>
        <dt className="tier-b">{text('vault.colHeld')}</dt>
        <dd data-testid={`vault-held-${key}`}>{figure(f.held)}</dd>
      </dl>
      {f.unread && <p className="tier-a">{text('vault.rowUnread')}</p>}
      {f.allHeld && <p className="tier-b">{text('vault.allHeld')}</p>}
      {f.listed !== null && f.listed > 0n && (
        <p className="tier-b" data-testid={`vault-listed-${key}`}>
          {format('vault.listed', { amount: amount(f.listed) })}
        </p>
      )}
      {f.short && r.inVault !== null && r.listed !== null && r.tracked !== null && (
        <p className="tier-a" data-testid={`vault-short-${key}`}>
          {format('vault.short', { held: amount(r.inVault + r.listed), tracked: amount(r.tracked) })}
        </p>
      )}
      {f.untracked !== null && f.untracked > 0n && (
        <p className="tier-a" data-testid={`vault-untracked-${key}`}>
          {format('vault.untracked', { amount: amount(f.untracked) })} <HandoffLink to={recover} label={text('vault.adopt')} />
        </p>
      )}
      {isVpfi && (
        <p className="tier-b" data-testid="vault-vpfi-note">
          {text('vault.vpfiNote')} <HandoffLink to={rewards} label={text('vault.vpfiLink')} />
        </p>
      )}
      <p className="tier-b">{format('vault.sources', { list: r.sources.map((s) => text(SOURCE[s])).join(', ') })}</p>
      {onWithdraw !== null && f.withdrawable !== null && f.withdrawable > 0n && (
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => onWithdraw({ standard: r.standard, asset: r.asset, tokenId: r.tokenId })} data-testid={`vault-withdraw-open-${key}`}>
            {text('vaultWithdraw.open')}
          </button>
        </div>
      )}
    </li>
  );
}

/** #3435 — an unrecognised item's way to Recover, which states the
 *  protocol's figure and both choices; the link names neither. */
function RecoverLink({ item }: { item: UnrecognisedItem }) {
  const { text } = useCopy();
  const page = pageHandoff('/recover');
  const to: ReturnType<typeof pageHandoff> =
    page.kind === 'here' ? { kind: 'here', to: `/recover?asset=${item.asset}${item.tokenId === null ? '' : `&id=${item.tokenId.toString()}`}` } : page;
  return (
    <p className="tier-b">
      <HandoffLink to={to} label={text('unrecognised.decide')} />
    </p>
  );
}

/** A link to where a job lives: this app's page when built, otherwise the
 *  current app's (nothing when neither has one). */
function HandoffLink({ to, label }: { to: ReturnType<typeof pageHandoff>; label: string }) {
  if (to.kind === 'here') return <Link to={to.to}>{label}</Link>;
  if (to.kind === 'currentApp')
    return (
      <a href={to.href} target="_blank" rel="noreferrer">
        {label}
      </a>
    );
  return null;
}

/** #3761 §4.3 — the three lines per token: free, waiting in Auto-lend, and
 *  in loans (not withdrawable). Withdraw offers the free balance only. */
function BalanceLines({
  lines,
  meta,
  slotsError,
  slotsPartial,
}: {
  lines: ReturnType<typeof balanceLines>;
  meta: TokenMetaMap | null;
  slotsError: string | null;
  slotsPartial: boolean;
}) {
  const { text, format } = useCopy();
  if (lines.length === 0 && slotsError === null) return null;
  const body = (
    <>
      <p className="tier-b">{text('vault.balancesLead')}</p>
      {slotsError !== null && <p className="tier-a">{format('vault.balancesSlotsFailed', { reason: slotsError })}</p>}
      {slotsPartial && <p className="tier-a">{text('vault.balancesSlotsPartial')}</p>}
      {lines.some((l) => l.inLoansPartial) && <p className="tier-a">{text('vault.balancesLoansPartial')}</p>}
      <ul className="rows">
        {lines.map((l) => {
          const key = l.asset.toLowerCase();
          const amount = (v: bigint) => tokenAmount(v, l.asset, meta, format);
          return (
            <li key={key} className="card" data-balance={key}>
              <p className="row-head">{assetName(l.asset, meta)}</p>
              <dl className="facts">
                <dt className="tier-b">{text('vault.rowFree')}</dt>
                <dd data-testid={`vault-free-${key}`}>{l.free === null ? <span className="tier-a">{text('vault.unreadFigure')}</span> : amount(l.free)}</dd>
                <dt className="tier-b">{text('vault.rowWaiting')}</dt>
                <dd data-testid={`vault-waiting-${key}`}>
                  {l.waiting === null ? (
                    <span className="tier-a">{text('vault.unreadFigure')}</span>
                  ) : l.waitingPartial ? (
                    format('vault.waitingAtLeast', { amount: amount(l.waiting) })
                  ) : (
                    amount(l.waiting)
                  )}
                </dd>
                <dt className="tier-b">{text('vault.rowInLoans')}</dt>
                <dd data-testid={`vault-in-loans-${key}`}>{l.inLoansPartial ? format('vault.waitingAtLeast', { amount: amount(l.inLoans) }) : amount(l.inLoans)}</dd>
              </dl>
              {l.waiting !== null && l.waiting > 0n && <p className="tier-b">{text('vault.waitingNote')}</p>}
            </li>
          );
        })}
      </ul>
    </>
  );
  const title = text('vault.balancesTitle');
  const needsAttention = slotsError !== null || slotsPartial ||
    lines.some((line) => line.free === null || line.waiting === null || line.waiting > 0n || line.inLoansPartial);
  if (!needsAttention) {
    return <DisclosureCard id="vault-balances" title={title}>{body}</DisclosureCard>;
  }
  return (
    <section className="home-section portfolio-panel" aria-labelledby="vault-balances" data-testid="vault-balances">
      <h2 id="vault-balances">{title}</h2>
      {body}
    </section>
  );
}

/** #4064: the one later protection reminder, read from the holdings already
 *  shown (keyed on their block, so it follows each re-read). The reminder
 *  stays mounted while a re-read loads, with its facts unknown, so a
 *  reminder already showing is not taken away by the refresh. */
function ProtectionReminderSlot({
  chain,
  own,
  rows,
  complete,
  block,
}: {
  chain: SupportedChain;
  own: OwnStateClient;
  rows: readonly HoldingRow[];
  complete: boolean;
  block: bigint;
}) {
  const diamond = chain.diamondAddress;
  const facts = useOwnRead(['vault', 'protectReminder', diamond, block.toString(), complete], (c) =>
    readReminderFacts(c, diamond, own.account, rows, complete),
  );
  return <ProtectionReminder chain={chain} own={own} protectionOn={facts.data?.protectionOn ?? null} value={facts.data?.value ?? null} reading={facts.state === 'reading'} />;
}
