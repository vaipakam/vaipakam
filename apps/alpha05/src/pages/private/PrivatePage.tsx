import { Fragment } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { useAccount, usePublicClient } from 'wagmi';
import { getSupportedChain, type SupportedChain } from '../../chain/chains';
import { useOwnStateClient } from '../../chain/ownRail';
import { AcceptOffer } from '../../shared/accept/AcceptOffer';
import { useContacts } from '../../shared/contacts/contacts';
import { withNickname } from '../../shared/contacts/contactText';
import { useCopy, type CopyAccess, type CopyKey } from '../../shared/copy/useCopy';
import { lapseText, orderSentence } from '../../shared/desk/cancelSigned';
import { bookOrderFromLink, checkMakerSignature, linkWallet, namesList, parsePrivateLink, type PrivateLinkOffer, type PrivateLinkProblem } from '../../shared/desk/privateLink';
import { openToAllTime, opensToAll } from '../../shared/desk/signNew';
import { stageFor } from '../../shared/desk/takerStages';
import { SIGNED_LENDER } from '../../shared/desk/signedOrder';
import { tokenAmount, useTokenMeta } from '../../shared/reads/tokens';
import { useWorldRail } from '../../shared/reads/world/WorldRailContext';
import { TermsPrompt } from '../../shared/terms/TermsPrompt';
import { useTerms } from '../../shared/terms/useTerms';
import { useTermsGate } from '../../shared/terms/useTermsGate';
import { useStoredValue } from '../../shared/tx/txStore';
import { formatBps, formatUtc } from '../../shared/ui/format';
import { Notice } from '../../shared/ui/Notice';

type Hex = `0x${string}`;

/** The store key the private fill keeps its review, consent and transaction
 *  under, so a navigation never drops one in flight. */
export const PRIVATE_FILL_KEY = 'private.fill';

const PROBLEM_TEXT: Readonly<Record<PrivateLinkProblem, CopyKey>> = {
  version: 'privateLink.refusedVersion',
  malformed: 'privateLink.refusedMalformed',
  'no-taker': 'privateLink.refusedNoTaker',
};

/** The one private fill open: the order under review, or waiting on a Terms
 *  acceptance first. */
interface Slot {
  orderHash: Hex;
  awaitingTerms: boolean;
}

/**
 * #4204 — the page a private link opens. It reads the signed order from the
 * link's fragment (never sent to a server) and states, before any wallet
 * step, what the chain will enforce: who signed it, the one wallet that may
 * take it, the terms, until when, the fee limits the signature carries, what
 * happens if the loan is not repaid, and that the platform knows neither
 * party. Only the named wallet is offered the review, which is the ordinary
 * signed-order acceptance with every check it runs (Terms, sanctions, risk
 * consent, collateral, fees, the protocol's own preview of the fill); any
 * other wallet is told the offer is for another wallet, and the protocol
 * would refuse its fill anyway. An order that opens to any wallet (#4810)
 * says from when, and from that time on the chain's clock any wallet but
 * the signer is offered the same review. A link to one of several wallets
 * (#4811) carries that wallet's proof: the page says when that wallet may
 * take it and that others may too, and names none of them.
 */
export function PrivatePage() {
  const copy = useCopy();
  const { text, format } = copy;
  const location = useLocation();
  const read = useQuery({
    queryKey: ['privateLink', location.hash],
    queryFn: () => parsePrivateLink(location.hash),
    staleTime: Infinity,
    retry: false,
  });

  if (read.data === undefined) {
    return (
      <main className="page private" data-testid="private-page" data-state="reading">
        <h1>{text('privateLink.pageTitle')}</h1>
        <p className="tier-b">{text(read.isError ? 'privateLink.refusedMalformed' : 'privateLink.pageReading')}</p>
      </main>
    );
  }
  if ('problem' in read.data) {
    return (
      <main className="page private" data-testid="private-page" data-state="refused" data-problem={read.data.problem}>
        <h1>{text('privateLink.pageTitle')}</h1>
        <Notice tone="warn" tier="A">
          {text(PROBLEM_TEXT[read.data.problem])}
        </Notice>
        <Link to="/">{text('privateLink.home')}</Link>
      </main>
    );
  }
  const chain = getSupportedChain(read.data.chainId);
  if (chain === null) {
    return (
      <main className="page private" data-testid="private-page" data-state="unserved">
        <h1>{text('privateLink.pageTitle')}</h1>
        <Notice tone="warn" tier="A">
          {format('privateLink.unservedChain', { chain: String(read.data.chainId) })}
        </Notice>
        <Link to="/">{text('privateLink.home')}</Link>
      </main>
    );
  }
  return <PrivateOffer offer={read.data} chain={chain} />;
}

/** #4811 — when the wallet a list order's link is for may take it, as the
 *  order signs it, and that others may too, without saying who. */
function whenText(offer: PrivateLinkOffer, { text, format }: Pick<CopyAccess, 'text' | 'format'>): string {
  const at = offer.order.listOpenAt;
  if (offer.proof === undefined) return format('privateLink.whenFirst', { at: formatUtc(BigInt(at)) });
  return at === '0' ? text('privateLink.whenList') : format('privateLink.whenListFrom', { at: formatUtc(BigInt(at)) });
}

function PrivateOffer({ offer, chain }: { offer: PrivateLinkOffer; chain: SupportedChain }) {
  const copy = useCopy();
  const { text, format } = copy;
  const o = offer.order;
  const chainName = chain.name;
  // A link is only text: the maker it names is presented as the one offering
  // the loan only once the signature is read as theirs, on the link's own
  // network (which has a read transport whether or not a wallet is there).
  const client = usePublicClient({ chainId: offer.chainId });
  const sigRead = useQuery({
    queryKey: ['privateMakerSignature', offer.chainId, chain.diamondAddress, offer.orderHash, offer.signature],
    queryFn: () => checkMakerSignature(client!, chain.diamondAddress, offer),
    enabled: client !== undefined,
    staleTime: Infinity,
    retry: 1,
  });
  const signature: 'checking' | 'valid' | 'invalid' | 'unread' = sigRead.data ?? (sigRead.isError || client === undefined ? 'unread' : 'checking');
  const { status, address, chainId } = useAccount();
  const own = useOwnStateClient();
  const world = useWorldRail();
  const walletChain = getSupportedChain(own?.chainId);
  // Token names are read on the network the app shows; for another
  // network's link the amounts are stated in base units with the token's
  // address rather than read from the wrong chain.
  const metaRead = useTokenMeta(world.chainId === offer.chainId ? [o.lendingAsset as Hex, o.collateralAsset as Hex] : []);
  const meta = world.chainId === offer.chainId ? metaRead.data : null;
  const amount = (asset: Hex, v: bigint, exact = false) => tokenAmount(v, asset, meta, format, exact);
  const terms = useTerms();
  const termsGate = useTermsGate(`${PRIVATE_FILL_KEY}.terms`, walletChain, own);
  const termsOpen = termsGate.session !== null;
  const [stored, setSlot] = useStoredValue<Slot>(`${PRIVATE_FILL_KEY}:order`);
  const slot = stored !== null && stored.orderHash === offer.orderHash && !(stored.awaitingTerms && !termsOpen) ? stored : null;

  const lender = o.offerType === SIGNED_LENDER;
  const connected = status === 'connected';
  const onNetwork = connected && chainId === offer.chainId && own !== null && walletChain !== null && own.chainId === offer.chainId;
  const viewer = own?.account ?? address ?? null;
  const signerIsYou = viewer !== null && viewer.toLowerCase() === o.signer;
  // #4810 — an order may open to any wallet at a stated time. Who may take
  // it is decided on the chain's clock, so the page reads the latest block
  // rather than this device's clock; until that read answers, only the named
  // wallet is offered the review (the protocol's own preview checks again).
  const opens = opensToAll(o);
  const opensAt = openToAllTime(o);
  const chainNow = useQuery({
    queryKey: ['privateChainNow', offer.chainId],
    queryFn: async () => (await client!.getBlock({ blockTag: 'latest' })).timestamp,
    enabled: (opens || o.listOpenAt !== '0') && client !== undefined,
    refetchInterval: 60_000,
    retry: 1,
  });
  const openNow = opens && chainNow.data !== undefined && chainNow.data >= opensAt;
  // #4811 — the wallet this link is for: the one the order names, or the one
  // listed wallet whose proof the link carries. The page never says who else
  // the order is for.
  const forWallet = linkWallet(offer);
  const list = namesList(o);
  // #4810 (Codex #4884 r3) — who may take it, by the one off-chain copy of
  // the contract's taker rule (`stageFor` reads it), at the chain's clock.
  // Before that read answers, no stated time counts as reached (clock 0), so
  // a wallet whose turn needs a time to pass is not offered the review.
  const onList = offer.proof !== undefined && viewer !== null && viewer.toLowerCase() === offer.proof.wallet;
  const stage = viewer === null ? null : stageFor(o, viewer, onList, chainNow.data ?? 0n);
  const mayTake = stage?.kind === 'openNow';
  // #4811: the maker under the reader's own nickname for them, only once the
  // signature proves the link came from that wallet; an unproven link names
  // a maker it may not be from, and a familiar name would lend it trust.
  const contacts = useContacts();
  const maker = signature === 'valid' ? withNickname(o.signer, contacts, copy) : o.signer;

  const review = () => {
    if (terms.data?.kind === 'needed') {
      setSlot({ orderHash: offer.orderHash, awaitingTerms: true });
      termsGate.start(terms.data);
      return;
    }
    setSlot({ orderHash: offer.orderHash, awaitingTerms: false });
  };

  const rows: { label: CopyKey; value: string; testId: string }[] = [
    { label: 'privateLink.rowNetwork', value: chainName, testId: 'private-network' },
    { label: signature === 'valid' ? 'privateLink.rowMaker' : 'privateLink.rowMakerNamed', value: maker, testId: 'private-maker' },
    { label: list ? 'privateLink.rowLinkFor' : opens ? 'privateLink.rowTakerUntil' : 'privateLink.rowTaker', value: forWallet, testId: 'private-taker' },
    ...(list ? [{ label: 'privateLink.rowWhen' as CopyKey, value: whenText(offer, copy), testId: 'private-when' }] : []),
    ...(opens
      ? [{ label: 'privateLink.rowOpensToAll' as CopyKey, value: format(openNow ? 'privateLink.openedToAll' : 'privateLink.opensToAllAt', { at: formatUtc(opensAt) }), testId: 'private-opens' }]
      : []),
    { label: 'privateLink.rowOrder', value: orderSentence(o, amount, copy, true), testId: 'private-terms' },
    { label: 'privateLink.rowLapses', value: lapseText(o, copy), testId: 'private-lapses' },
    {
      label: 'privateLink.rowFees',
      value: format('privateLink.feesLend', { start: formatBps(BigInt(o.maxLoanInitiationFeeBps)), interest: formatBps(BigInt(o.maxTreasuryFeeBps)) }),
      testId: 'private-fees',
    },
    { label: 'privateLink.rowDefault', value: text('privateLink.defaultText'), testId: 'private-default' },
    { label: 'privateLink.rowVouch', value: text('privateLink.vouch'), testId: 'private-vouch' },
  ];

  return (
    <main className="page private" data-testid="private-page" data-state="ready" data-order={offer.orderHash} data-signature={signature}>
      <h1>{text('privateLink.pageTitle')}</h1>
      {signature === 'valid' && (
        <p className="tier-a" data-testid="private-lead">
          {format(lender ? 'privateLink.leadLend' : 'privateLink.leadBorrow', { maker, taker: forWallet })}
        </p>
      )}
      {signature === 'checking' && (
        <p className="tier-b" data-testid="private-signature-checking">
          {text('privateLink.sigChecking')}
        </p>
      )}
      {signature === 'invalid' && (
        <div data-testid="private-signature-invalid">
          <Notice tone="danger" tier="A">
            {text('privateLink.sigInvalid')}
          </Notice>
        </div>
      )}
      {signature === 'unread' && (
        <div data-testid="private-signature-unread">
          <Notice tone="warn" tier="A">
            {text('privateLink.sigUnread')}
          </Notice>
        </div>
      )}
      <dl className="facts" data-testid="private-facts">
        {rows.map((r) => (
          <Fragment key={r.testId}>
            <dt>{text(r.label)}</dt>
            <dd data-testid={r.testId}>{r.value}</dd>
          </Fragment>
        ))}
      </dl>
      {!connected && <p className="tier-a" data-testid="private-connect">{text(list ? 'privateLink.connectList' : 'privateLink.connect')}</p>}
      {connected && !onNetwork && (
        <div data-testid="private-other-network">
          <Notice tone="warn" tier="A">
            {format('privateLink.wrongNetwork', { chain: chainName })}
          </Notice>
        </div>
      )}
      {onNetwork && signerIsYou && (
        <p className="tier-a" data-testid="private-yours">
          {format(list ? 'privateLink.signerIsYouList' : 'privateLink.signerIsYou', { taker: forWallet })}
        </p>
      )}
      {onNetwork && !signerIsYou && stage?.kind === 'from' && chainNow.data !== undefined && (
        <p className="tier-a" data-testid="private-stage" data-kind="from">
          {format('privateLink.stageFrom', { at: formatUtc(stage.at) })}
        </p>
      )}
      {onNetwork && !signerIsYou && stage?.kind === 'from' && chainNow.data === undefined && (
        <p className="tier-a" data-testid="private-stage" data-kind="unread">
          {text(chainNow.isError ? 'privateLink.stageUnread' : 'privateLink.stageReading')}
        </p>
      )}
      {onNetwork && !signerIsYou && stage?.kind === 'openNow' && (list || stage.onlyUntil !== null) && (
        <p className="tier-a" data-testid="private-stage" data-kind={stage.onlyUntil === null ? 'open' : 'only-you'}>
          {stage.onlyUntil === null ? text('privateLink.stageOpenNow') : format('privateLink.stageOnlyYou', { at: formatUtc(stage.onlyUntil) })}
        </p>
      )}
      {onNetwork && !signerIsYou && stage?.kind === 'notThisWallet' && (
        <div data-testid="private-other-wallet">
          <Notice tone="danger" tier="A">
            {opens
              ? format(list ? 'privateLink.otherWalletListUntil' : 'privateLink.otherWalletUntil', { taker: forWallet, viewer: viewer ?? '', at: formatUtc(opensAt) })
              : format(list ? 'privateLink.otherWalletList' : 'privateLink.otherWallet', { taker: forWallet, viewer: viewer ?? '' })}
          </Notice>
        </div>
      )}
      {onNetwork && !signerIsYou && mayTake && own !== null && walletChain !== null && signature !== 'invalid' && signature !== 'checking' && (
        <>
          {termsOpen && termsGate.session && (
            <TermsPrompt
              asker={text('privateLink.pageTitle')}
              gate={termsGate}
              session={termsGate.session}
              chain={walletChain}
              own={own}
              onAccepted={() => {
                termsGate.end();
                setSlot((s) => (s === null ? null : { orderHash: s.orderHash, awaitingTerms: false }));
              }}
              onClose={() => {
                setSlot((s) => (s !== null && s.awaitingTerms ? null : s));
                termsGate.end();
              }}
            />
          )}
          {slot !== null && !slot.awaitingTerms ? (
            <div data-testid="private-fill">
              <AcceptOffer
                flowKey={PRIVATE_FILL_KEY}
                source={{ kind: 'signed', order: bookOrderFromLink(offer) }}
                chain={walletChain}
                own={own}
                meta={meta}
                terms={terms.data}
                onClose={() => setSlot(null)}
              />
            </div>
          ) : (
            !termsOpen && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={terms.state !== 'ready'}
                onClick={review}
                data-testid="private-review"
              >
                {text('privateLink.review')}
              </button>
            )
          )}
        </>
      )}
    </main>
  );
}
