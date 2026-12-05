/**
 * Position-NFT verifier — the trust surface behind every clickable
 * position-NFT id. These NFTs carry claim rights and role authority,
 * so anyone offered one (secondary market, OTC) needs a one-look
 * answer: does this token currently exist on THIS network, who holds
 * it, which loan does it control, and is it transfer-locked?
 *
 * Existence honesty: `ownerOf` reverts identically for a retired token
 * and one never minted, so the negative verdict asks the contract's
 * `highestTokenId` which it is (#2529, `data/nftAbsence.ts`). Where the
 * deployment predates that view, or the read fails, the verdict states
 * both possibilities rather than guessing.
 *
 * Clone resistance (#745): a copied verifier can render any verdict it
 * likes and add a "connect to confirm" step that drains the wallet. No
 * page can stop being copied, so this one states what a reader can hold
 * any copy to: the real check never asks for a wallet, and it names the
 * contract address it checked, with a link to the same token on the
 * chain's block explorer, a view Vaipakam does not serve.
 */
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useEnsName, usePublicClient } from 'wagmi';
import { BadgeCheck, ShieldAlert, ShieldCheck, ShieldQuestion, ShieldX } from 'lucide-react';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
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
import { AssetType } from '../lib/types';
import { shortAddress } from '../lib/format';
import { EmptyState } from '../components/EmptyState';

/** `LibPositionNFT.RouteReason` display labels (None omitted): a route does
 *  not block a transfer, and a transfer stops the route completing (#3205).
 *  A function so the copy proxy is read at render time, not frozen at
 *  import (Codex #1309 r3). */
const ROUTE_LABELS = (): Record<number, string> => ({
  1: copy.nftVerifier.routePrecloseOffset,
  2: copy.nftVerifier.routeSale,
  3: copy.nftVerifier.routePrepayListing,
  4: copy.nftVerifier.routeSwapToRepayIntent,
});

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
   *  already disclaims vouching for the loan). */
  inKindRisk?: boolean;
}

export function NftVerifier() {
  const { tokenId: tokenIdParam } = useParams();
  const navigate = useNavigate();
  const { readChain } = useActiveChain();
  const readClient = usePublicClient({ chainId: readChain.chainId });
  const [input, setInput] = useState(tokenIdParam ?? '');
  // The route element is reused across /nft/:id transitions (back/forward,
  // in-page links), so the input has to follow the verdict being shown. Done as
  // a render-phase adjustment rather than an effect (#1520): an effect commits
  // one frame in which the box still holds the PREVIOUS token id beside the new
  // token's verdict, which reads as the page having mismatched the two.
  const [seenTokenIdParam, setSeenTokenIdParam] = useState(tokenIdParam);
  if (seenTokenIdParam !== tokenIdParam) {
    setSeenTokenIdParam(tokenIdParam);
    if (tokenIdParam !== undefined) setInput(tokenIdParam);
  }

  const validId = tokenIdParam !== undefined && /^[1-9]\d*$/.test(tokenIdParam);
  const explorerHost = new URL(readChain.blockExplorer).host;
  // #3205: tokens live at the PositionNFT.
  const tokenContract = readChain.positionNft.nft;
  const explorerTokenUrl = `${readChain.blockExplorer}/nft/${tokenContract}/${tokenIdParam}`;
  // Offered on both verdicts: it is the reader's own cross-check, and a
  // "does not exist" answer deserves one as much as a "live" answer does.
  const explorerCheck = (
    <p className="muted" style={{ marginTop: 8 }}>
      <a href={explorerTokenUrl} target="_blank" rel="noreferrer noopener">
        {copy.nftVerifier.explorerLink(tokenIdParam ?? '', explorerHost)}
      </a>
      <span style={{ display: 'block' }}>{copy.nftVerifier.explorerNote}</span>
    </p>
  );

  const result = useQuery({
    queryKey: ['nftVerify', readChain.chainId, tokenIdParam],
    enabled: Boolean(readClient) && validId,
    staleTime: 30_000,
    queryFn: async (): Promise<VerifierResult> => {
      const diamond = readChain.diamondAddress;
      const id = BigInt(tokenIdParam!);
      // One block for the existence read and, on a revert, the read that
      // says why — see `readNftAbsence`.
      const blockNumber = await readClient!.getBlockNumber();
      // #3205: a retired token keeps its owner but no longer represents a
      // position; `readPositionHolder` reads it as gone, as an `ownerOf`
      // revert is. A transport error throws.
      const holder = await readPositionHolder(readClient!, readChain.positionNft, id, blockNumber);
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
          .catch(() => null) as Promise<{
          loanId: bigint;
          offerId: bigint;
          isLender: boolean;
        } | null>,
        // A failed route read is UNKNOWN, never "no route" — the route
        // is exactly what a prospective transferee checks.
        // Pinned to the block the existence read used, so the route and its
        // verdict below describe one state (#4245).
        readPositionRoute(readClient!, readChain.positionNft, id, blockNumber).catch(() => null),
      ]);
      // #4245 — the chain's verdict on that route: a route whose token moved
      // after it opened can never complete. Asked only for a route this
      // build knows (the read answers "dead" for a token with no route), and
      // at the SAME block as the route read: a route that completed or was
      // cancelled after that block would otherwise read as dead, as if the
      // token had moved.
      const routeDead =
        lock !== null && lock in ROUTE_LABELS()
          ? await readPositionRouteDead(readClient!, readChain.positionNft, id, Number(lock), blockNumber).catch(
              () => null,
            )
          : null;
      // #3205 — the holder's own lock at the PositionNFT stops every
      // transfer out of their wallet. null = unread.
      const holderLocked = (await readClient!
        .readContract({
          address: readChain.positionNft.nft,
          abi: POSITION_NFT_ABI,
          functionName: 'isLocked',
          args: [owner],
        })
        .catch(() => null)) as boolean | null;
      // Compliance freeze — a flagged holder can't move the NFT
      // (transferFrom/safeTransferFrom screen from AND to) and its
      // claims stay frozen while flagged. An OTC buyer relying on
      // this page must see that; a failed check reads as UNKNOWN,
      // never as clean.
      const holderFlagged = (await readClient!
        .readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'isSanctionedAddress',
          args: [owner],
        })
        .catch(() => null)) as boolean | null;
      // In-kind default disclosure for LENDER claims: if the linked
      // loan is Active and its collateral is an NFT or a live-illiquid
      // ERC-20, default hands over the raw collateral — not the lent
      // asset. Positive assertion only (see VerifierResult).
      let inKindRisk = false;
      if (summary?.isLender && summary.loanId !== 0n) {
        try {
          const loan = await readLoanLive(
            readClient!,
            diamond,
            Number(summary.loanId),
          );
          if (loan.status === LOAN_STATUS_ACTIVE) {
            inKindRisk =
              loan.collateralAssetType !== AssetType.ERC20 ||
              (await isAssetIlliquidLive({
                publicClient: readClient!,
                diamondAddress: diamond,
                asset: loan.collateralAsset,
                failClosed: true,
              }));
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
    <div className="stack">
      <div>
        <h1 className="page-title">{copy.nftVerifier.title}</h1>
        <p className="page-lede">{copy.nftVerifier.lede}</p>
      </div>

      {/* #745 — permanent, not dismissible: the statement only protects a
          reader who has seen it before a copy asks them to sign. */}
      <div className="banner banner-info" role="note">
        <ShieldCheck aria-hidden />
        <div className="banner-body">
          <div className="banner-title">{copy.nftVerifier.readOnlyTitle}</div>
          {copy.nftVerifier.readOnlyBody}
        </div>
      </div>

      <section className="card">
        <div className="cluster">
          <input
            className="input"
            style={{ flex: 1 }}
            inputMode="numeric"
            placeholder={copy.nftVerifier.placeholder}
            value={input}
            onChange={(e) => setInput(e.target.value.trim())}
            aria-label={copy.nftVerifier.placeholder}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={!/^[1-9]\d*$/.test(input)}
            onClick={() => navigate(`/nft/${input}`)}
          >
            {copy.nftVerifier.check}
          </button>
        </div>
        <p className="muted" style={{ marginTop: 8 }}>
          {copy.nftVerifier.chainNote(readChain.name)}
        </p>
        {/* The full address, never shortened: a lookalike differs in the
            middle as easily as at the ends. */}
        <p className="muted" style={{ marginTop: 8, overflowWrap: 'anywhere' }}>
          {copy.nftVerifier.contractLabel(readChain.name)}:{' '}
          <a
            href={`${readChain.blockExplorer}/address/${tokenContract}`}
            target="_blank"
            rel="noreferrer noopener"
          >
            <code>{tokenContract}</code>
          </a>
          . {copy.nftVerifier.contractWhy}
        </p>
      </section>

      {!validId ? null : result.isError ? (
        <EmptyState
          icon={ShieldQuestion}
          title={copy.nftVerifier.checkFailed}
        />
      ) : !result.data ? (
        <EmptyState icon={ShieldQuestion} title={copy.nftVerifier.checking} />
      ) : result.data.exists ? (
        <section className="card">
          <div className="card-title">
            <BadgeCheck aria-hidden />
            <h3 style={{ margin: 0 }}>{copy.nftVerifier.liveTitle(tokenIdParam!)}</h3>
          </div>
          <dl className="receipt" style={{ margin: 0 }}>
            <div className="receipt-row">
              <dt>{copy.nftVerifier.ownerLabel}</dt>
              <dd>
                {ensName.data
                  ? `${ensName.data} (${shortAddress(result.data.owner!)})`
                  : shortAddress(result.data.owner!)}
              </dd>
            </div>
            <div className="receipt-row">
              <dt>{copy.nftVerifier.roleLabel}</dt>
              <dd>
                {result.data.isLender === undefined
                  ? copy.nftVerifier.roleUnknown
                  : result.data.isLender
                    ? copy.nftVerifier.roleLender
                    : copy.nftVerifier.roleBorrower}
              </dd>
            </div>
            {result.data.loanId ? (
              <div className="receipt-row">
                <dt>{copy.nftVerifier.loanLabel}</dt>
                <dd>
                  <Link to={`/positions/${result.data.loanId}`}>
                    #{result.data.loanId}
                  </Link>
                </dd>
              </div>
            ) : result.data.offerId ? (
              // Offer-stage mint: the token isn't attached to a loan
              // yet — say what it IS attached to.
              <div className="receipt-row">
                <dt>{copy.nftVerifier.offerLabel}</dt>
                <dd>{copy.nftVerifier.offerValue(result.data.offerId)}</dd>
              </div>
            ) : null}
            {result.data.lock === null ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.nftVerifier.routeLabel}</dt>
                <dd>{copy.nftVerifier.routeUnknown}</dd>
              </div>
            ) : result.data.lock ? (
              // RouteReason is append-only on-chain: a value this build
              // does not know is still an open route.
              <div className="receipt-row receipt-risk">
                <dt>{copy.nftVerifier.routeLabel}</dt>
                <dd>
                  {ROUTE_LABELS()[result.data.lock] ?? copy.nftVerifier.routeUnrecognized}
                  {/* #4245 — this token's own verdict, beside the general
                      rule: dead, or the check did not answer. */}
                  {result.data.lock in ROUTE_LABELS() && result.data.routeDead !== false ? (
                    <span style={{ display: 'block', marginTop: 4 }}>
                      {result.data.routeDead === true
                        ? copy.nftVerifier.routeDead
                        : copy.nftVerifier.routeDeadUnknown}
                    </span>
                  ) : null}
                </dd>
              </div>
            ) : null}
            {result.data.holderLocked === true || result.data.holderLocked === null ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.nftVerifier.holderLockLabel}</dt>
                <dd>
                  {result.data.holderLocked === null
                    ? copy.nftVerifier.holderLockUnknown
                    : copy.nftVerifier.holderLocked}
                </dd>
              </div>
            ) : null}
            {result.data.holderFlagged === true ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.nftVerifier.sanctionsLabel}</dt>
                <dd>{copy.nftVerifier.sanctionsFlagged}</dd>
              </div>
            ) : result.data.holderFlagged === null ? (
              <div className="receipt-row">
                <dt>{copy.nftVerifier.sanctionsLabel}</dt>
                <dd className="muted">{copy.nftVerifier.sanctionsUnknown}</dd>
              </div>
            ) : null}
            {result.data.inKindRisk ? (
              <div className="receipt-row receipt-risk">
                <dt>{copy.nftVerifier.inKindLabel}</dt>
                <dd>{copy.nftVerifier.inKindNote}</dd>
              </div>
            ) : null}
          </dl>
          <p className="muted" style={{ marginTop: 8 }}>
            {copy.nftVerifier.liveNote}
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
              {copy.nftVerifier.retiredTitle(tokenIdParam!)}
            </h3>
          </div>
          <p className="muted">{copy.nftVerifier.retiredBody}</p>
          {explorerCheck}
        </section>
      ) : result.data.absence === 'never-minted' ? (
        <section className="card" data-testid="nft-verdict-never-minted">
          <div className="card-title">
            <ShieldX aria-hidden />
            <h3 style={{ margin: 0 }}>
              {copy.nftVerifier.neverMintedTitle(tokenIdParam!, readChain.name)}
            </h3>
          </div>
          <p className="muted">{copy.nftVerifier.neverMintedBody(readChain.name)}</p>
          {explorerCheck}
        </section>
      ) : (
        // The chain could not say which: either this deployment predates
        // the view, or the read that would say failed.
        <section className="card" data-testid="nft-verdict-gone">
          <div className="card-title">
            <ShieldQuestion aria-hidden />
            <h3 style={{ margin: 0 }}>
              {copy.nftVerifier.goneTitle(tokenIdParam!)}
            </h3>
          </div>
          <p className="muted">
            {result.data.absence === 'unchecked'
              ? copy.nftVerifier.goneBodyUnchecked
              : copy.nftVerifier.goneBody}
          </p>
          {explorerCheck}
        </section>
      )}
    </div>
  );
}
