/**
 * The public position lookup — the read-only position page anyone can open
 * without a wallet, and the trust surface behind every position NFT. These
 * NFTs carry claim rights and role authority, so anyone offered one
 * (secondary market, OTC) needs a one-look answer: is this token a live
 * Vaipakam position, on which network, who holds it, which loan does it
 * control, and is anything holding it in place?
 *
 * #4358 — ONE paste box, no typed token id. It takes either:
 *   - a token link from a marketplace or explorer, read into network,
 *     contract and token id (`lib/nftPaste.ts`). A link to any contract that
 *     is not ours gets a red verdict that names the contract it points to;
 *   - a wallet address (EIP-55 checked). The page then lists ONLY the
 *     Vaipakam positions that wallet holds, on every network this site
 *     serves (mainnets on the live site, testnets on the test site), one card
 *     each, checked on chain before it is shown (`data/walletPositions.ts`).
 *     A network that could not be read says so and is never shown as empty.
 *
 * A bare token id is refused on purpose: ids repeat on every network and
 * every NFT contract, so an id alone cannot say which token was offered.
 *
 * Routes: `/lookup` (the box), `/positions/wallet/<address>`,
 * `/positions/token/<chainId>/<id>` (the full check of one token, which the
 * app's position pages link to). The old `/nft` paths redirect here; the
 * old `/nft/<id>` reads as the token on the network reads target.
 *
 * Existence honesty: a token with no live holder was retired or never
 * minted, so the negative verdict asks the contract's
 * `highestTokenId` which it is (#2529, `data/nftAbsence.ts`). Where the
 * deployment predates that view, or the read fails, the verdict states
 * both possibilities rather than guessing.
 *
 * Clone resistance (#745): a copied checker can render any verdict it
 * likes and add a "connect to confirm" step that drains the wallet. No
 * page can stop being copied, so this one states what a reader can hold
 * any copy to: the real check never asks for a wallet (it never connects
 * one, and every read goes through the app's own read transport, never a
 * wallet's provider), and it names the contract address it checked, with a
 * link to the same token on the chain's block explorer, a view Vaipakam
 * does not serve.
 */
import { useState, type ReactNode } from 'react';
import { PositionTokenShort } from '../components/PositionTokenShort';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useConfig, useEnsName, usePublicClient } from 'wagmi';
import { getPublicClient } from 'wagmi/actions';
import type { PublicClient } from 'viem';
import { BadgeCheck, Lock, ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX, Wallet } from 'lucide-react';
import { readRecipientBarred } from '../data/sanctions';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { DEFAULT_CHAIN, SUPPORTED_CHAINS, getSupportedChain, type SupportedChain } from '../chain/chains';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import {
  POSITION_NFT_ABI,
  readPositionHolder,
  readPositionRoute,
  readPositionRouteDead,
} from '../contracts/positionNft';
import { LOAN_STATUS_ACTIVE, readLoanLive } from '../contracts/loanLive';
import { isAssetIlliquidLive } from '../contracts/preflights';
import { readNftAbsence, type NftAbsence } from '../data/nftAbsence';
import { lockedCollateral, type CollateralSummary, type LockedCollateral } from '../data/positionCollateral';
import { fetchIngestAges } from '../data/indexer';
import { useNowSec } from '../hooks/useNowSec';
import {
  POSITION_STATUS,
  checkWalletOnNetwork,
  type NetworkCheck,
  type WalletPosition,
  holderHeld,
  type HoldAnswer,
} from '../data/walletPositions';
import { linkNetworkName, readPaste, resolveTokenLink, type LinkVerdict, type PasteReading } from '../lib/nftPaste';
import { AssetType } from '../lib/types';
import { shortAddress } from '../lib/format';
import { EmptyState } from '../components/EmptyState';

/** `LibPositionNFT.RouteReason` display labels (None omitted): a route does
 *  not block a transfer, and a transfer stops the route completing (#3205).
 *  A function so the copy proxy is read at render time, not frozen at
 *  import (Codex #1309 r3). */
const ROUTE_LABELS = (): Record<number, string> => ({
  1: copy.positionLookup.routePrecloseOffset,
  2: copy.positionLookup.routeSale,
  3: copy.positionLookup.routePrepayListing,
  4: copy.positionLookup.routeSwapToRepayIntent,
});

/** The networks a wallet is checked on: the live site's mainnets, or the
 *  test site's testnets — whichever kind this build reads by default. */
export function walletCheckNetworks(): SupportedChain[] {
  return SUPPORTED_CHAINS.filter((c) => c.testnet === DEFAULT_CHAIN.testnet);
}

/** `LoanPositionStatus` as words; an ordinal this build does not know is said so. */
function positionStatusLabel(status: number | null): string {
  const v = copy.positionLookup;
  switch (status) {
    case POSITION_STATUS.OfferCreated:
      return v.statusOffer;
    case POSITION_STATUS.LoanInitiated:
      return v.statusActive;
    case POSITION_STATUS.LoanRepaid:
      return v.statusRepaid;
    case POSITION_STATUS.LoanDefaulted:
      return v.statusDefaulted;
    case POSITION_STATUS.LoanLiquidated:
      return v.statusLiquidated;
    case POSITION_STATUS.LoanClosed:
      return v.statusClosed;
    case POSITION_STATUS.LoanFallbackPending:
      return v.statusFallback;
    default:
      return v.statusUnknown;
  }
}

/**
 * A FULL address, never shortened: a lookalike differs in the middle as
 * easily as at the ends. The first and last six characters are marked,
 * since those are what a reader compares first.
 */
export function FullAddress({ address }: { address: string }) {
  const head = address.slice(0, 6);
  const tail = address.slice(-6);
  const mid = address.slice(6, -6);
  return (
    <code className="addr-full" data-testid="full-address">
      <mark>{head}</mark>
      {mid}
      <mark>{tail}</mark>
    </code>
  );
}

function ContractLine({ chain }: { chain: SupportedChain }) {
  const tokenContract = chain.positionNft.nft;
  return (
    <p className="muted" style={{ marginTop: 8, overflowWrap: 'anywhere' }}>
      {copy.positionLookup.contractLabel(chain.name)}:{' '}
      <a href={`${chain.blockExplorer}/address/${tokenContract}`} target="_blank" rel="noreferrer noopener">
        <code>{tokenContract}</code>
      </a>
      . {copy.positionLookup.contractWhy}
    </p>
  );
}

interface VerifierResult {
  exists: boolean;
  /** Why the token does not exist; set only when `exists` is false. */
  absence?: NftAbsence;
  owner?: `0x${string}`;
  loanId?: string;
  offerId?: string;
  isLender?: boolean;
  /** The open route's ordinal; null = the read FAILED — unknown is not
   *  "no route". */
  lock?: number | null;
  /** #4245: whether the open route can no longer complete, by the chain's
   *  own rule (the token moved since the route opened). Asked only for a
   *  route this build knows; null = the read failed or was not made. */
  routeDead?: boolean | null;
  /** #3205: the holder's PositionNFT lock; null = unread. */
  holderLocked?: boolean | null;
  /** Holder's sanctions state: true = flagged (NFT frozen: transfers
   *  screened, claims blocked), null = the check FAILED — unknown is
   *  not "clean" on a trust surface. */
  holderFlagged?: boolean | null;
  /** True when the linked ACTIVE loan's collateral would transfer IN
   *  KIND on default (NFT collateral, or a live-illiquid ERC-20) —
   *  the main downside of buying a lender claim. Only ever asserted
   *  positively; an unreadable answer renders nothing (liveNote
   *  already disclaims vouching for the loan). For a basket, true when at
   *  least one of its assets is live-illiquid. */
  inKindRisk?: boolean;
  /** What the linked loan has locked now; null = nothing to state (no open
   *  loan, or a rental), undefined = the summary was not read. */
  collateral?: LockedCollateral | null;
}


/** What the box says about a paste it will not act on; null when it will. */
function pasteProblem(reading: PasteReading): string | null {
  const v = copy.positionLookup;
  switch (reading.kind) {
    case 'badChecksum':
      return v.pasteBadChecksum;
    case 'bareTokenId':
      return v.pasteBareTokenId;
    case 'unknownLink':
      return v.pasteUnknownLink(reading.site);
    case 'unreadable':
      return v.pasteUnreadable;
    default:
      return null;
  }
}

/** The red verdict for a link that is not to a Vaipakam position. */
function LinkVerdictCard({ verdict }: { verdict: Exclude<LinkVerdict, { kind: 'ours' }> }) {
  const v = copy.positionLookup;
  const ours = verdict.kind === 'foreignContract' ? getSupportedChain(verdict.chainId) : null;
  const network = ours?.name ?? linkNetworkName(verdict.chainId);
  return (
    <section className="card nft-verdict-red" data-testid="nft-verdict-not-ours" role="alert">
      <div className="card-title">
        <ShieldX aria-hidden />
        <h3 style={{ margin: 0 }}>{v.notOursTitle}</h3>
      </div>
      <p style={{ overflowWrap: 'anywhere' }}>
        {verdict.kind === 'foreignContract' ? v.foreignContractBody(network) : v.foreignNetworkBody(network)}
      </p>
      <p className="muted" style={{ overflowWrap: 'anywhere' }}>
        {v.linkContractLabel}: <FullAddress address={verdict.contract} />
      </p>
      {ours ? <ContractLine chain={ours} /> : null}
    </section>
  );
}

/** The paste box and, below it, the results the current route shows.
 *  `results` belong to the previous paste: once a new paste is refused
 *  (a link to another contract, or a paste that is not a link or wallet),
 *  they are hidden until the next paste that opens a check, so an earlier
 *  "live" verdict is never shown beside the refusal of a different token. */
function PasteBox({ initial, results }: { initial: string; results: ReactNode }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [input, setInput] = useState(initial);
  const [shown, setShown] = useState<{ problem: string } | { verdict: Exclude<LinkVerdict, { kind: 'ours' }> } | null>(null);
  const [resultsReplaced, setResultsReplaced] = useState(false);
  const reading = readPaste(input);
  const submit = () => {
    if (reading.kind === 'wallet') {
      setShown(null);
      setResultsReplaced(false);
      // Pasting the same wallet again is how a visitor retries after
      // "couldn't check" or "too many checks": the route does not change,
      // so the checks would otherwise stay as they were. Ask again.
      void queryClient.invalidateQueries({ queryKey: ['nftIngestAges'] });
      void queryClient.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === 'nftWalletCheck' &&
          String(q.queryKey[2]).toLowerCase() === reading.address.toLowerCase(),
      });
      navigate(`/positions/wallet/${reading.address}`);
      return;
    }
    if (reading.kind === 'link') {
      const verdict = resolveTokenLink(
        reading,
        SUPPORTED_CHAINS.map((c) => ({ chainId: c.chainId, nft: c.positionNft.nft })),
      );
      if (verdict.kind === 'ours') {
        setShown(null);
        setResultsReplaced(false);
        // Same reason as the wallet: a repeated paste re-reads the token.
        void queryClient.invalidateQueries({ queryKey: ['nftVerify', verdict.chainId, verdict.tokenId] });
        navigate(`/positions/token/${verdict.chainId}/${verdict.tokenId}`);
      } else {
        setShown({ verdict });
        setResultsReplaced(true);
      }
      return;
    }
    const problem = pasteProblem(reading);
    setShown(problem ? { problem } : null);
    if (problem) setResultsReplaced(true);
  };
  return (
    <>
      <section className="card">
        <form
          className="cluster"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <input
            className="input"
            style={{ flex: 1, minWidth: 0 }}
            placeholder={copy.positionLookup.placeholder2}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setShown(null);
            }}
            aria-label={copy.positionLookup.placeholder2}
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="btn btn-primary" disabled={reading.kind === 'empty'}>
            {copy.positionLookup.check}
          </button>
        </form>
        <p className="muted" style={{ marginTop: 8 }}>
          {copy.positionLookup.pasteHelp}
        </p>
        {shown && 'problem' in shown ? (
          <p className="nft-paste-problem" role="alert" data-testid="nft-paste-problem">
            {shown.problem}
          </p>
        ) : null}
      </section>
      {shown && 'verdict' in shown ? <LinkVerdictCard verdict={shown.verdict} /> : null}
      {resultsReplaced ? null : results}
    </>
  );
}

/** One position, with our own picture: the token's own image is whatever
 *  its contract says, and a copy can say anything. */
function PositionCard({ position, chain, holderLocked }: { position: WalletPosition; chain: SupportedChain; holderLocked: boolean | null }) {
  const v = copy.positionLookup;
  const side = position.isLender === null ? v.sideUnknown : position.isLender ? v.sideLender : v.sideBorrower;
  const sideClass = position.isLender === null ? 'nft-art' : position.isLender ? 'nft-art nft-art-lender' : 'nft-art nft-art-borrower';
  return (
    <Link
      to={`/positions/token/${chain.chainId}/${position.tokenId}`}
      className="nft-card"
      data-testid="nft-position-card"
      aria-label={v.cardOpen(position.tokenId, chain.name)}
    >
      <div className={sideClass} aria-hidden>
        <BadgeCheck />
        <span>#{position.tokenId}</span>
      </div>
      <div className="nft-card-body">
        <strong>{v.cardTitle(position.tokenId)}</strong>
        <PositionTokenShort tokenId={position.tokenId} chainId={chain.chainId} networkName={chain.name} />
        <span className="muted">{chain.name}</span>
        <span>{side}</span>
        <span>{positionStatusLabel(position.status)}</span>
        {position.loanId ? (
          <span>{v.cardLoan(position.loanId)}</span>
        ) : position.offerId ? (
          <span>{v.cardOffer(position.offerId)}</span>
        ) : null}
        {position.route === null ? (
          <span className="nft-card-risk">{v.cardRouteUnknown}</span>
        ) : position.route !== 0 ? (
          <span className="nft-card-risk">{v.cardRouteOpen}</span>
        ) : null}
        {holderLocked === true ? (
          <span className="nft-card-risk">
            <Lock aria-hidden style={{ width: 14, height: 14, verticalAlign: '-2px' }} /> {v.cardLocked}
          </span>
        ) : holderLocked === null ? (
          <span className="nft-card-risk">{v.cardLockUnknown}</span>
        ) : null}
      </div>
    </Link>
  );
}

/** One network's line: count, none, or why it could not be checked. */
function networkLine(chain: SupportedChain, check: NetworkCheck | undefined): string {
  const v = copy.positionLookup;
  if (!check) return v.networkChecking(chain.name);
  if (check.state === 'unavailable') {
    return check.reason === 'limited' ? v.networkLimited(chain.name) : v.networkFailed(chain.name);
  }
  const parts = [
    check.positions.length === 0 ? v.networkNone(chain.name) : v.networkPositions(chain.name, check.positions.length),
  ];
  if (check.unverified > 0) parts.push(v.networkUnverified(check.unverified));
  if (check.truncated) parts.push(v.networkTruncated);
  return parts.join(' — ');
}

function WalletResults({ address }: { address: `0x${string}` }) {
  const v = copy.positionLookup;
  const config = useConfig();
  const networks = walletCheckNetworks();
  const checks = useQueries({
    queries: networks.map((chain) => ({
      queryKey: ['nftWalletCheck', chain.chainId, address],
      staleTime: 30_000,
      retry: false,
      queryFn: () =>
        checkWalletOnNetwork(
          // The app's own read transport for that network (the read proxy
          // first), never the visitor's wallet: this page connects none.
          getPublicClient(config, { chainId: chain.chainId }) as PublicClient | undefined,
          chain,
          address,
        ),
    })),
  });
  // The record's age is read again every minute while the page is open, and
  // each age shown adds the time since that read, so a stalled record never
  // keeps saying "under a minute ago" (Codex r7).
  const ages = useQuery({
    queryKey: ['nftIngestAges'],
    staleTime: 60_000,
    refetchInterval: 60_000,
    retry: false,
    queryFn: () => fetchIngestAges(),
  });
  const nowSec = useNowSec();
  const sinceRead = ages.dataUpdatedAt > 0 ? Math.max(0, nowSec - Math.floor(ages.dataUpdatedAt / 1000)) : 0;
  const results = checks.map((q) => q.data);
  const done = results.every((r) => r !== undefined);
  const found = results.flatMap((r) => (r?.state === 'checked' ? r.positions.map((p) => ({ p, holderLocked: r.holderLocked })) : []));
  // Any network not read in full (unavailable, a candidate unconfirmed, or a
  // list cut short) keeps the page off the definitive "none anywhere".
  const unreadable = results.some(
    (r) => r?.state === 'unavailable' || (r?.state === 'checked' && (r.unverified > 0 || r.truncated)),
  );
  const limited = results.some((r) => r?.state === 'unavailable' && r.reason === 'limited');

  const ageParts = networks.flatMap((chain) => {
    const read = ages.data?.get(chain.chainId);
    if (read === undefined || read === null || read < 0) return [];
    const age = read + sinceRead;
    return [age < 60 ? v.lagAgeUnderMinute(chain.name) : v.lagAgeMinutes(chain.name, Math.floor(age / 60))];
  });

  return (
    <section className="card" data-testid="nft-wallet-results">
      <div className="card-title">
        <Wallet aria-hidden />
        <h3 style={{ margin: 0 }}>{v.walletTitle}</h3>
      </div>
      <p style={{ overflowWrap: 'anywhere' }}>
        {v.walletLabel}: <FullAddress address={address} />
      </p>
      <ul className="nft-network-lines" data-testid="nft-network-lines">
        {networks.map((chain, i) => (
          <li key={chain.chainId} data-state={results[i]?.state ?? 'checking'}>
            {networkLine(chain, results[i])}
          </li>
        ))}
      </ul>
      {limited ? (
        <p className="nft-paste-problem" role="alert">
          {v.tooManyChecks}
        </p>
      ) : null}
      {found.length > 0 ? (
        <div className="nft-grid">
          {found.map(({ p, holderLocked }) => {
            const chain = getSupportedChain(p.chainId)!;
            return <PositionCard key={`${p.chainId}:${p.tokenId}`} position={p} chain={chain} holderLocked={holderLocked} />;
          })}
        </div>
      ) : done && !unreadable ? (
        <div data-testid="nft-wallet-none">
          <p>
            <strong>{v.noneAnywhere}</strong>
          </p>
          <p>{v.noneAnywhereOffer}</p>
        </div>
      ) : done ? (
        <p data-testid="nft-wallet-none-partial">{v.nonePartial}</p>
      ) : null}
      <p className="muted" style={{ marginTop: 12 }}>
        {v.onlyOursNote}
      </p>
      <p className="muted">
        {v.lagNote} {ageParts.length > 0 ? v.lagAges(ageParts.join(' · ')) : ages.isFetched ? v.lagUnknown : null}
      </p>
    </section>
  );
}

/** The full check of one token on one network (`/positions/token/<chainId>/<id>`). */
function TokenCheck({ chain, tokenId }: { chain: SupportedChain; tokenId: string }) {
  // The app's own read transport for this network, never a wallet's.
  const readClient = usePublicClient({ chainId: chain.chainId });
  const { readChain } = useActiveChain();
  const explorerHost = new URL(chain.blockExplorer).host;
  // #3205: tokens live at the PositionNFT.
  const tokenContract = chain.positionNft.nft;
  const explorerTokenUrl = `${chain.blockExplorer}/nft/${tokenContract}/${tokenId}`;
  // Offered on both verdicts: it is the reader's own cross-check, and a
  // "does not exist" answer deserves one as much as a "live" answer does.
  const explorerCheck = (
    <p className="muted" style={{ marginTop: 8 }}>
      <a href={explorerTokenUrl} target="_blank" rel="noreferrer noopener">
        {copy.positionLookup.explorerLink(tokenId, explorerHost)}
      </a>
      <span style={{ display: 'block' }}>{copy.positionLookup.explorerNote}</span>
    </p>
  );

  const result = useQuery({
    queryKey: ['nftVerify', chain.chainId, tokenId],
    enabled: Boolean(readClient),
    staleTime: 30_000,
    queryFn: async (): Promise<VerifierResult> => {
      const diamond = chain.diamondAddress;
      const id = BigInt(tokenId);
      // One block for the existence read and, when nobody holds it, the read that
      // says why — see `readNftAbsence`.
      const blockNumber = await readClient!.getBlockNumber();
      // #3205: a retired token keeps its owner but no longer represents a
      // position; `readPositionHolder` reads it as gone, as it does a token
      // never minted. A read that failed throws.
      const holder = await readPositionHolder(readClient!, chain.positionNft, id, blockNumber);
      if (holder === 'gone') {
        return {
          exists: false,
          absence: await readNftAbsence(readClient!, diamond, id, blockNumber),
        };
      }
      const owner = holder;
      // Summary + route are best-effort embellishments; owner alone
      // already proves live existence.
      const [summary, lock] = await Promise.all([
        readClient!
          .readContract({
            address: diamond,
            abi: DIAMOND_ABI_VIEM,
            functionName: 'getNFTPositionSummary',
            args: [id],
          })
          .catch(() => null) as Promise<
          (CollateralSummary & { offerId: bigint; isLender: boolean }) | null
        >,
        // A failed route read is UNKNOWN, never "no route" — the route
        // is exactly what a prospective transferee checks.
        // Pinned to the block the existence read used, so the route and its
        // verdict below describe one state (#4245).
        readPositionRoute(readClient!, chain.positionNft, id, blockNumber).catch(() => null),
      ]);
      // #4245 — the chain's verdict on that route: a route whose token moved
      // after it opened can never complete. Asked only for a route this
      // build knows (the read answers "dead" for a token with no route), and
      // at the SAME block as the route read: a route that completed or was
      // cancelled after that block would otherwise read as dead, as if the
      // token had moved.
      const routeDead =
        lock !== null && lock in ROUTE_LABELS()
          ? await readPositionRouteDead(readClient!, chain.positionNft, id, Number(lock), blockNumber).catch(
              () => null,
            )
          : null;
      // #3205 — the holder's own lock, or their vault while it is locked or
      // the account was moved, stops every transfer out of their wallet.
      // null = unread, or a vault that did not answer the token contract.
      const holderLocked = await readClient!
        .readContract({
          address: chain.positionNft.nft,
          abi: POSITION_NFT_ABI,
          functionName: 'holdOf',
          args: [owner],
        })
        .then((hold) => holderHeld(hold as HoldAnswer))
        .catch(() => null);
      // Compliance freeze — a flagged holder can't move the NFT
      // (transferFrom/safeTransferFrom screen from AND to) and its
      // claims stay frozen while flagged. An OTC buyer relying on
      // this page must see that; a failed check reads as UNKNOWN,
      // never as clean.
      const holderFlagged = await readRecipientBarred(readClient!, diamond, owner as `0x${string}`).catch(() => null);
      // In-kind default disclosure for LENDER claims: if the linked
      // loan is Active and its collateral is an NFT or a live-illiquid
      // ERC-20, default hands over the raw collateral — not the lent
      // asset. Positive assertion only (see VerifierResult). A basket's
      // loan record names no single asset, so each of its assets is asked.
      const collateral = summary ? lockedCollateral(summary) : undefined;
      let inKindRisk = false;
      if (summary?.isLender && summary.loanId !== 0n) {
        try {
          const loan = await readLoanLive(
            readClient!,
            diamond,
            Number(summary.loanId),
          );
          if (loan.status === LOAN_STATUS_ACTIVE) {
            const illiquid = (asset: string) =>
              isAssetIlliquidLive({
                publicClient: readClient!,
                diamondAddress: diamond,
                asset,
                failClosed: true,
              });
            inKindRisk = collateral?.basket
              ? // Settled one by one: a leg that could not be asked must not
                // hide another leg's answer.
                (
                  await Promise.all(collateral.assets.map((a) => illiquid(a.asset).catch(() => false)))
                ).some(Boolean)
              : loan.collateralAssetType !== AssetType.ERC20 || (await illiquid(loan.collateralAsset));
          }
        } catch {
          // Unreadable — assert nothing (never a false alarm, never a
          // false all-clear; liveNote carries the blanket disclaimer).
        }
      }
      return {
        exists: true,
        owner,
        loanId:
          summary && summary.loanId !== 0n ? summary.loanId.toString() : undefined,
        offerId:
          summary && summary.offerId !== 0n ? summary.offerId.toString() : undefined,
        isLender: summary?.isLender,
        lock: lock === null ? null : Number(lock),
        routeDead,
        holderLocked,
        holderFlagged,
        inKindRisk,
        collateral,
      };
    },
  });

  // Human-readable owner where one exists: ENS lives on Ethereum
  // mainnet regardless of which network the token is verified on —
  // display-only sugar, never part of the verdict.
  const ensName = useEnsName({
    address: result.data?.exists ? result.data.owner : undefined,
    chainId: 1,
    query: {
      // Same session-static caching as AddressName: one resolution
      // per owner address, no retry storm against the shared
      // mainnet endpoint when a lookup fails — retryOnMount included,
      // or every revisit of a failed lookup would re-fire it.
      staleTime: Infinity,
      gcTime: 24 * 60 * 60 * 1000,
      retry: false,
      retryOnMount: false,
    },
  });

  return (
    <>
      <p className="muted">{copy.positionLookup.tokenNetwork(chain.name)}</p>
      <ContractLine chain={chain} />
      {result.isError ? (
        <EmptyState
          icon={ShieldQuestion}
          title={copy.positionLookup.checkFailed}
        />
      ) : !result.data ? (
        <EmptyState icon={ShieldQuestion} title={copy.positionLookup.checking} />
      ) : result.data.exists ? (
        <section className="card">
          <div className="card-title">
            <BadgeCheck aria-hidden />
            <h3 style={{ margin: 0 }}>{copy.positionLookup.liveTitle(tokenId)}</h3>
          </div>
          <PositionTokenShort tokenId={tokenId} chainId={chain.chainId} networkName={chain.name} />
          <dl className="receipt" style={{ margin: 0 }}>
            <div className="receipt-row">
              <dt>{copy.positionLookup.ownerLabel}</dt>
              <dd style={{ overflowWrap: 'anywhere' }}>
                {ensName.data ? <span style={{ display: 'block' }}>{ensName.data}</span> : null}
                <FullAddress address={result.data.owner!} />
              </dd>
            </div>
            <div className="receipt-row">
              <dt>{copy.positionLookup.roleLabel}</dt>
              <dd>
                {result.data.isLender === undefined
                  ? copy.positionLookup.roleUnknown
                  : result.data.isLender
                    ? copy.positionLookup.roleLender
                    : copy.positionLookup.roleBorrower}
              </dd>
            </div>
            {result.data.loanId ? (
              <div className="receipt-row">
                <dt>{copy.positionLookup.loanLabel}</dt>
                <dd>
                  {/* The loan page reads the network reads target, so it is
                      linked only when that is this token's network. */}
                  {chain.chainId === readChain.chainId ? (
                    <Link to={`/positions/${result.data.loanId}`}>#{result.data.loanId}</Link>
                  ) : (
                    copy.positionLookup.loanOnNetwork(result.data.loanId, chain.name)
                  )}
                </dd>
              </div>
            ) : result.data.offerId ? (
              // Offer-stage mint: the token isn't attached to a loan
              // yet — say what it IS attached to.
              <div className="receipt-row">
                <dt>{copy.positionLookup.offerLabel}</dt>
                <dd>{copy.positionLookup.offerValue(result.data.offerId)}</dd>
              </div>
            ) : null}
            {result.data.collateral ? (
              <div className="receipt-row">
                <dt>{copy.positionLookup.collateralLabel}</dt>
                <dd data-testid="nft-collateral">
                  {/* Each asset with its own contract: a symbol is whatever
                      the token calls itself. */}
                  {result.data.collateral.assets.map((a) => (
                    <div key={a.asset} style={{ overflowWrap: 'anywhere' }}>
                      {[a.amount ?? '', a.symbol].filter(Boolean).join(' ')}{' '}
                      <a href={`${chain.blockExplorer}/address/${a.asset}`} target="_blank" rel="noreferrer noopener">
                        <code title={a.asset}>{shortAddress(a.asset)}</code>
                      </a>
                    </div>
                  ))}
                </dd>
              </div>
            ) : result.data.collateral === undefined ? (
              <div className="receipt-row">
                <dt>{copy.positionLookup.collateralLabel}</dt>
                <dd className="muted">{copy.positionLookup.collateralUnknown}</dd>
              </div>
            ) : null}
            {result.data.lock === null ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.positionLookup.routeLabel}</dt>
                <dd>{copy.positionLookup.routeUnknown}</dd>
              </div>
            ) : result.data.lock ? (
              // RouteReason is append-only on-chain: a value this build
              // does not know is still an open route.
              <div className="receipt-row receipt-risk">
                <dt>{copy.positionLookup.routeLabel}</dt>
                <dd>
                  {ROUTE_LABELS()[result.data.lock] ?? copy.positionLookup.routeUnrecognized}
                  {/* #4245 — this token's own verdict, beside the general
                      rule: dead, or the check did not answer. */}
                  {result.data.lock in ROUTE_LABELS() && result.data.routeDead !== false ? (
                    <span style={{ display: 'block', marginTop: 4 }}>
                      {result.data.routeDead === true
                        ? copy.positionLookup.routeDead
                        : copy.positionLookup.routeDeadUnknown}
                    </span>
                  ) : null}
                </dd>
              </div>
            ) : null}
            {result.data.holderLocked === true || result.data.holderLocked === null ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.positionLookup.holderLockLabel}</dt>
                <dd>
                  {result.data.holderLocked === null
                    ? copy.positionLookup.holderLockUnknown
                    : copy.positionLookup.holderLocked}
                </dd>
              </div>
            ) : null}
            {result.data.holderFlagged === true ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.positionLookup.sanctionsLabel}</dt>
                <dd>{copy.positionLookup.sanctionsFlagged}</dd>
              </div>
            ) : result.data.holderFlagged === null ? (
              <div className="receipt-row">
                <dt>{copy.positionLookup.sanctionsLabel}</dt>
                <dd className="muted">{copy.positionLookup.sanctionsUnknown}</dd>
              </div>
            ) : null}
            {result.data.inKindRisk ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.positionLookup.inKindLabel}</dt>
                <dd>
                  {result.data.collateral?.basket
                    ? copy.positionLookup.inKindBasketNote
                    : copy.positionLookup.inKindNote}
                </dd>
              </div>
            ) : null}
          </dl>
          <p className="muted" style={{ marginTop: 8 }}>
            {copy.positionLookup.liveNote}
          </p>
          {explorerCheck}
        </section>
      ) : result.data.absence === 'retired' ? (
        // A WARNING, not an error (the spec): the token was real here,
        // and what it no longer carries is any claim or role.
        <section className="card" data-testid="nft-verdict-retired">
          <div className="card-title">
            <ShieldAlert aria-hidden />
            <h3 style={{ margin: 0 }}>
              {copy.positionLookup.retiredTitle(tokenId)}
            </h3>
          </div>
          <PositionTokenShort tokenId={tokenId} chainId={chain.chainId} networkName={chain.name} />
          <p className="muted">{copy.positionLookup.retiredBody}</p>
          {explorerCheck}
        </section>
      ) : result.data.absence === 'never-minted' ? (
        <section className="card" data-testid="nft-verdict-never-minted">
          <div className="card-title">
            <ShieldX aria-hidden />
            <h3 style={{ margin: 0 }}>
              {copy.positionLookup.neverMintedTitle(tokenId, chain.name)}
            </h3>
          </div>
          <p className="muted">{copy.positionLookup.neverMintedBody2(chain.name)}</p>
          {explorerCheck}
        </section>
      ) : (
        // The chain could not say which: either this deployment predates
        // the view, or the read that would say failed.
        <section className="card" data-testid="nft-verdict-gone">
          <div className="card-title">
            <ShieldQuestion aria-hidden />
            <h3 style={{ margin: 0 }}>
              {copy.positionLookup.goneTitle(tokenId)}
            </h3>
          </div>
          <p className="muted">
            {result.data.absence === 'unchecked'
              ? copy.positionLookup.goneBodyUnchecked
              : copy.positionLookup.goneBody}
          </p>
          {explorerCheck}
        </section>
      )}
    </>
  );
}

/** The positive whole number a route segment carries, or null. */
function routeTokenId(raw: string | undefined): string | null {
  return raw !== undefined && /^[1-9]\d{0,77}$/.test(raw) ? raw : null;
}

/** The lookup's old `/nft/wallet/<address>` and `/nft/<chainId>/<id>`
 *  paths, carried to the same view under `/positions`. */
export function LegacyNftPathRedirect() {
  const { chainId, tokenId, address } = useParams();
  const to = address
    ? `/positions/wallet/${address}`
    : chainId && tokenId
      ? `/positions/token/${chainId}/${tokenId}`
      : '/lookup';
  return <Navigate to={to} replace />;
}

/** `/nft/<id>` from before networks were named: the token on the network
 *  reads target, at its full address. */
export function LegacyNftRedirect() {
  const { tokenId } = useParams();
  const { readChain } = useActiveChain();
  const id = routeTokenId(tokenId);
  return <Navigate to={id ? `/positions/token/${readChain.chainId}/${id}` : '/lookup'} replace />;
}

export function PositionLookup() {
  const { chainId: chainParam, tokenId: tokenParam, address: addressParam } = useParams();
  const v = copy.positionLookup;

  let body: ReactNode = null;
  let initial = '';
  if (addressParam !== undefined) {
    const reading = readPaste(addressParam);
    initial = addressParam;
    body =
      reading.kind === 'wallet' ? (
        <WalletResults key={reading.address} address={reading.address} />
      ) : (
        <p className="nft-paste-problem" role="alert">
          {pasteProblem(reading) ?? v.pasteUnreadable}
        </p>
      );
  } else if (chainParam !== undefined) {
    const chain = /^\d+$/.test(chainParam) ? getSupportedChain(Number(chainParam)) : null;
    const id = routeTokenId(tokenParam);
    body =
      chain && id ? (
        <TokenCheck key={`${chain.chainId}:${id}`} chain={chain} tokenId={id} />
      ) : (
        <EmptyState icon={ShieldQuestion} title={chain ? v.badTokenRoute : v.unknownNetworkRoute} />
      );
  }

  return (
    <div className="stack">
      <div>
        <h1 className="page-title">{v.title}</h1>
        <p className="page-lede">{v.lede2}</p>
      </div>

      {/* #745 — permanent, not dismissible: the statement only protects a
          reader who has seen it before a copy asks them to sign. */}
      <div className="banner banner-info" role="note">
        <ShieldCheck aria-hidden />
        <div className="banner-body">
          <div className="banner-title">{v.readOnlyTitle}</div>
          {v.readOnlyBody}
          <strong style={{ display: 'block', marginTop: 6 }} data-testid="nft-fake-page-line">
            {v.fakePageLine}
          </strong>
        </div>
      </div>

      <PasteBox key={addressParam ?? `${chainParam}/${tokenParam}`} initial={initial} results={body} />
    </div>
  );
}
