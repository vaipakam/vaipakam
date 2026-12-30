/**
 * NFT rental — journeys N1 (owner lists an NFT) and N2 (user rents
 * one), kept deliberately separate from debt lending: nothing here is
 * called a loan, there is no "repay", and the custody model (NFT
 * stays vaulted; renter gets temporary use rights only) is stated
 * before anything is signed.
 *
 * Money model (mirrors OfferFacet): the renter prepays
 * `dailyFee × days` plus a refundable buffer (live
 * `rentalBufferBps`); rentals settle prepaid fees, not APR interest,
 * so listings are created with a 0% rate.
 *
 * NOTE on units: the on-chain daily fee is RAW wei of the prepay
 * asset (`toCreateOfferPayload` does `BigInt(amount)` for NFT legs).
 * This page converts the human "10 USDC per day" input with the
 * payment asset's live decimals BEFORE building the payload —
 * apps/defi's form writes the typed number through unscaled, which
 * this page intentionally does NOT copy (candidate
 * _CodeVsDocsAudit entry).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Images, KeyRound } from 'lucide-react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { encodeFunctionData, type Address, type PublicClient } from 'viem';
import { copy } from '../content/copy';
import {
  permit2SendFailed,
  usePermit2Signing,
} from '../contracts/usePermit2Signing';
import { AmountPrecisionHint } from '../components/AmountPrecisionHint';
import { FlowDoneCard, ReviewFooter } from '../components/FlowFinish';
import { SelectMenu } from '../components/SelectMenu';
import { useActiveChain } from '../chain/useActiveChain';
import { getSupportedChain } from '../chain/chains';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import {
  PREVIEW_PROOF,
  offerStake,
  sendOfferPostCommitment,
  signOfferPostProof,
  type VaultProof,
} from '../contracts/offerPostProof';
import { ensureOwnVault, nftSendCounts, readNftWhere, sendNftToVault, useNftWhere } from '../contracts/nftSend';
import { TxNotSettledError } from '../contracts/ownReceipt';
import { failedListingNote } from '../data/failedListing';
import { acceptLoanStep } from '../data/networkFeeConfirm';
import { SimulationPreview } from '../components/SimulationPreview';
import type { TxSimInput } from '../contracts/useTxSimulation';
import { PREVIEW_VALID_UNTIL, readTxValidUntil } from '../contracts/txDeadline';
import { useAcceptTermsSigning } from '../contracts/useAcceptTerms';
import {
  lifecycleFromOffer,
  rentalNamesCollateral,
  type CollateralFields,
  type LifecycleTerms,
  type ReviewedAcceptTerms,
} from '../contracts/acceptReview';
import { LifecycleTermsList } from '../components/LifecycleTermsList';
import { ensureAllowance, isAddressLike, useTokenBalance, useTokenMeta } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import {
  permit2RouteOpen,
  makeStepper,
  plannedApprovePrompts,
  readAllowance,
  useAllowanceForPlan,
  type SubmitProgress,
} from '../lib/submitProgress';
import { screenTargets, useTokenScreen } from '../contracts/acceptTokenScreen';
import { TokenScreenBanner } from '../components/TokenScreenBanner';
import { flowDisabled } from '../lib/killSwitch';
import { idleAware } from '../lib/idle';
import { useNftRentalSupport } from '../contracts/nft';
import { useActiveOffers, useOffer } from '../data/hooks';
import {
  readRentalBufferBps,
  totalRentalPrepay,
  useRentalBufferBps,
} from '../data/protocol';
import { useProtocolFees, readLiveProtocolFees } from '../data/fees';
import { readVpfiTokenLive, useVpfi } from '../data/vpfi';
import { checkOpeningStep } from '../contracts/openingChecks';
import type { IndexedOffer } from '../data/indexer';
import {
  OFFER_DURATION_BUCKETS_DAYS,
  initialOfferForm,
  toCreateOfferPayload,
  validateOfferForm,
  NO_STAMP_BOUND,
  type OfferFormState,
} from '../lib/offerSchema';
import { AssetType } from '../lib/types';
import {
  exactUnitsOrNull,
  formatBpsAsPercent,
  formatDurationDays,
  formatTokenAmount,
  formatTokenAmountExact,
  shortAddress,
} from '../lib/format';
import { captureTxError } from '../lib/errors';
import { WindowedRowList } from '../lib/visibleWindow';
import { AssetPicker } from '../components/AssetPicker';
import { MarketFreshnessNote } from '../components/MarketFreshnessNote';
import { Checklist, allChecksPass, type CheckItem } from '../components/Checklist';
import { ReviewReceipt, type ReceiptData } from '../components/ReviewReceipt';
import { StepNav } from '../components/StepNav';
import { useEligibility } from '../components/useEligibility';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { FailedReadNote } from '../components/ServiceReference';
import { offerTermNow } from '../lib/dueBy';

type Path = 'own' | 'want' | null;

/** A listing whose NFT was sent to the vault but which did not post: the
 *  send's commitment still authorizes exactly that listing until its
 *  deadline, so posting again needs no second send. */
interface SentListing {
  /** The exact listing and account it names. */
  key: string;
  vault: Address;
  commitment: `0x${string}`;
  validUntil: bigint;
  proof: VaultProof;
}

const listingKeyOf = (chainId: number, owner: string, form: OfferFormState): string =>
  JSON.stringify([chainId, owner.toLowerCase(), { ...form, riskAndTermsConsent: true }]);

/** `sent` when it still stands for this listing, else null: the same terms,
 *  time left on it, and the vault still counts the send. An unread answer is
 *  null, and the ordinary route then decides. */
async function reusableSend(
  publicClient: PublicClient,
  sent: SentListing | null,
  key: string,
  contract: Address,
): Promise<SentListing | null> {
  if (sent === null || sent.key !== key) return null;
  try {
    const { timestamp } = await publicClient.getBlock({ blockTag: 'latest' });
    if (timestamp + SENT_MARGIN_SECONDS > sent.validUntil) return null;
    return (await nftSendCounts(publicClient, sent.vault, sent.commitment, contract)) ? sent : null;
  } catch {
    return null;
  }
}

/** Whether the NFT is somewhere else than in the wallet after a send whose
 *  result was not read; true when that cannot be read either. */
async function nftMayHaveLeft(readWhere: () => Promise<{ place: string }>): Promise<boolean> {
  try {
    return (await readWhere()).place !== 'wallet';
  } catch {
    return true;
  }
}

/** Stop reusing a sent commitment this many seconds before it ends. */
const SENT_MARGIN_SECONDS = 60n;

// ---------------------------------------------------------------- N1
function ListNftFlow() {
  const { address, walletChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write, checkOpening } = useDiamondWrite();
  const queryClient = useQueryClient();
  const { bps: bufferBps } = useRentalBufferBps();
  const fees = useProtocolFees();

  const [step, setStep] = useState<'details' | 'review' | 'done'>('details');
  const [standard, setStandard] = useState<'erc721' | 'erc1155'>('erc721');
  const [contract, setContract] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [prepayAsset, setPrepayAsset] = useState('');
  const [dailyFee, setDailyFee] = useState('');
  const [durationDays, setDurationDays] = useState('30');
  // #1037 — staged submit progress (busy derives from it).
  const [progress, setProgress] = useState<SubmitProgress | null>(null);
  const busy = progress !== null;
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);

  const prepayMeta = useTokenMeta(prepayAsset || undefined);
  const standardEnum =
    standard === 'erc721' ? AssetType.ERC721 : AssetType.ERC1155;
  // Where the NFT is, and whether the wallet has a vault: both decide which
  // confirmations the listing takes.
  const where = useNftWhere(contract, standardEnum, tokenId, standard === 'erc1155' ? quantity : '1');
  const place = where.isError ? null : where.data?.place;
  const [sent, setSent] = useState<SentListing | null>(null);
  // ERC-4907 is a heads-up, not a gate: the vault rents non-4907 NFTs
  // via its own renter registry (VaipakamVaultImplementation.setUser
  // only forwards when the collection supports it) — same first-party
  // semantic every ERC-1155 rental uses. We warn the owner that
  // external apps won't see the renter, and let them list.
  const rentalSupport = useNftRentalSupport(contract, standardEnum);

  const dailyFeeWei = useMemo(() => {
    if (!prepayMeta.data) return null;
    // #2390 — exact: excess precision is refused, never rounded.
    const wei = exactUnitsOrNull(dailyFee, prepayMeta.data.decimals);
    return wei !== null && wei > 0n ? wei : null;
  }, [dailyFee, prepayMeta.data]);

  // Live createOffer duration cap (OfferDurationExceedsCap) — filter
  // the picker and refuse review when the selected length exceeds it.
  const durationOptions = OFFER_DURATION_BUCKETS_DAYS.filter(
    (d) => d <= fees.maxOfferDurationDays,
  );
  const durationValid = Number(durationDays) <= fees.maxOfferDurationDays;

  // Consent covers exactly what the review shows (#1696): every listed
  // term, the fee it is charged, the token it is paid in, the rental
  // support disclosure and the account signing. Keyed on the values and
  // cleared in the same render they change, so an edit or a background
  // refresh never leaves a tick from the earlier terms.
  const consent = useReviewConsent([
    standard,
    contract.toLowerCase(),
    tokenId,
    standard === 'erc1155' ? quantity : '1',
    prepayAsset.toLowerCase(),
    dailyFeeWei,
    durationDays,
    fees.treasuryFeeBps,
    prepayMeta.data?.symbol,
    prepayMeta.data?.decimals,
    rentalSupport.data,
    address,
    walletChain?.chainId,
  ]);

  const form = useMemo((): OfferFormState | null => {
    if (!dailyFeeWei || !isAddressLike(contract) || !/^\d+$/.test(tokenId)) return null;
    // '0' is truthy as a string — a zero-edition ERC-1155 listing must
    // not pass the client gates only to revert after the approval tx.
    if (standard === 'erc1155' && !(/^\d+$/.test(quantity) && Number(quantity) > 0)) {
      return null;
    }
    return {
      ...initialOfferForm,
      offerType: 'lender',
      assetType: standard,
      lendingAsset: contract,
      // RAW prepay-asset wei — see the units note in the file header.
      amount: dailyFeeWei.toString(),
      interestRate: '0', // rentals settle prepaid fees, not APR
      durationDays,
      tokenId,
      quantity: standard === 'erc1155' ? quantity || '1' : '1',
      prepayAsset,
      riskAndTermsConsent: consent.given,
    };
  }, [dailyFeeWei, contract, tokenId, standard, durationDays, quantity, prepayAsset, consent.given]);

  const detailsComplete = form !== null && durationValid;

  // The exact listing, as a send that names it is remembered by.
  const listingKey = form && address && walletChain ? listingKeyOf(walletChain.chainId, address, form) : null;
  const sentForThis = sent !== null && sent.key === listingKey;

  const baseChecks = useEligibility({ consent: consent.given });
  // The contract rejects VPFI as a rental prepay asset
  // (VpfiNotAllowedAsRentalPrepay) — catch it BEFORE the user pays for
  // sending the NFT.
  const vpfi = useVpfi();
  // Until the VPFI-token read SUCCEEDS we can't rule the prepay asset
  // in or out — a transport error is NOT knowledge (treating it as
  // known would let a pasted VPFI token pass, pay for the NFT's send,
  // then revert VpfiNotAllowedAsRentalPrepay). react-query keeps the
  // last good snapshot across refetch errors, so `data` present is
  // enough even when `isError` flickers.
  const vpfiKnown = vpfi.data !== undefined;
  const vpfiCheckFailed = vpfi.data === undefined && vpfi.isError;
  const prepayIsVpfi =
    Boolean(vpfi.data?.token) &&
    prepayAsset.toLowerCase() === vpfi.data!.token!.toLowerCase();
  const checks = useMemo((): CheckItem[] => {
    const extra: CheckItem[] = [
      {
        id: 'nft-ownership',
        label:
          place === null || place === 'none'
            ? copy.rent.checkNotOwner
            : place === 'vault-protected' && sentForThis
              ? copy.rent.checkNftSent
              : place === 'vault-protected'
                ? copy.rent.checkNftVaultProtected
                : place === 'vault'
                  ? copy.rent.checkNftInVault
                  : copy.rent.checkOwnNft,
        state:
          place === undefined
            ? 'pending'
            : place === 'wallet' || place === 'vault' || (place === 'vault-protected' && sentForThis)
              ? 'pass'
              : 'fail',
      },
      {
        id: 'prepay-token',
        label: prepayIsVpfi
          ? copy.rent.vpfiPrepayNotAllowed
          : vpfiCheckFailed
            ? copy.rent.paymentAssetCheckFailed
            : prepayMeta.isError
              ? copy.errors.notAToken
              : `${copy.rent.paymentAssetRecognised} (${prepayMeta.data?.symbol ?? '…'})`,
        state: prepayIsVpfi
          ? 'fail'
          : vpfiCheckFailed
            ? 'fail'
            : !vpfiKnown
              ? 'pending'
              : prepayMeta.isError
                ? 'fail'
                : prepayMeta.data
                  ? 'pass'
                  : 'pending',
      },
      {
        id: 'live-fees',
        label: fees.ready ? copy.rent.liveFeesLoaded : copy.rent.liveFeesLoading,
        state: fees.ready ? 'pass' : 'pending',
      },
    ];
    // wallet + network first, then the rental-specific facts, then consent.
    return [...baseChecks.slice(0, 2), ...extra, ...baseChecks.slice(2)];
  }, [baseChecks, place, sentForThis, prepayMeta.isError, prepayMeta.data, prepayIsVpfi, vpfiKnown, vpfiCheckFailed, fees.ready]);

  // #1028 item 2 — advisory pre-sign dry run of the exact listing
  // calldata. The submit sends the NFT to the vault first, so the vault
  // not holding it yet is the benign refusal at preview time.
  const simTx = useMemo((): TxSimInput | null => {
    // Consent gate (round 1): same RiskAndTermsConsentRequired
    // cry-wolf guard as the other createOffer previews.
    if (!form || !walletChain || !form.riskAndTermsConsent) return null;
    try {
      return {
        to: walletChain.diamondAddress,
        data: encodeFunctionData({
          abi: DIAMOND_ABI_VIEM,
          functionName: 'createOffer',
          // Advisory dry run, never sent: the send carries the deadline
          // read from chain time at submit (#3412), and the owner's real
          // vault proof, signed at submit (#3379 B3 part 2c).
          args: [
            toCreateOfferPayload(form, {}, {}, NO_STAMP_BOUND),
            PREVIEW_VALID_UNTIL,
            PREVIEW_PROOF,
          ],
        }),
        value: 0n,
        allowNftNotSentRevert: place !== 'vault',
        // A stand-in signer at the owner's address answers the placeholder
        // proof, so the dry run reaches every later check.
        standInCreatorSignature: true,
      };
    } catch {
      return null;
    }
  }, [form, walletChain, place]);

  const receipt = useMemo((): ReceiptData | null => {
    if (!form || !dailyFeeWei || !prepayMeta.data) return null;
    const days = Number(durationDays);
    const totalFees = dailyFeeWei * BigInt(days);
    const pay = prepayMeta.data.symbol;
    const feesStr = `${formatTokenAmountExact(totalFees, prepayMeta.data.decimals)} ${pay}`;
    const nftStr = `${shortAddress(contract)} #${tokenId}${
      standard === 'erc1155' ? ` ×${quantity || '1'}` : ''
    }`;
    return {
      youReceive: copy.rent.receiptListYouReceive(feesStr, formatDurationDays(days)),
      youLock: copy.rent.receiptListYouLock(nftStr),
      youMayOwe: copy.rent.nothing,
      youCanLose: `${copy.rent.listYouCanLose} ${copy.rent.notDebt}`,
      fees: copy.fees.lenderRentalFee(formatBpsAsPercent(fees.treasuryFeeBps)),
      whenThisEnds: copy.rent.listWhenEnds,
    };
  }, [
    form,
    dailyFeeWei,
    prepayMeta.data,
    durationDays,
    contract,
    tokenId,
    standard,
    quantity,
    fees.treasuryFeeBps,
  ]);

  const formError = form ? validateOfferForm(form) : null;
  // #1028 — operator kill switch (position-opening flows only).
  const killed = flowDisabled('nft-list');
  const canSign =
    allChecksPass(checks) &&
    receipt !== null &&
    formError === null &&
    durationValid &&
    // wallet client hydrates async after isConnected — without these a
    // click in the gap would silently no-op.
    Boolean(walletClient) &&
    Boolean(publicClient) &&
    !killed &&
    !busy;

  // Every wallet prompt, in order: the NFT's place and the vault decide.
  const prompts =
    place === 'vault' && !sentForThis
      ? [copy.signing.signPost, copy.signing.postListing]
      : place === 'vault' || place === 'vault-protected'
        ? [copy.signing.postListing]
        : [
            ...(where.data?.vault ? [] : [copy.signing.createVault]),
            copy.signing.sendNft,
            copy.signing.postListing,
          ];

  async function submit() {
    await withApprovals(
      {
        setError,
        setBusy: (on) => {
          submitLockRef.current = on;
          setProgress(on ? { kind: 'approve', current: 0, total: 0 } : null);
        },
      },
      submitSteps,
    );
  }

  async function submitSteps(flow: ApprovalFlow) {
    if (killed) {
      setError(copy.killSwitch.disabled);
      return;
    }
    if (!form || !address || !walletChain || !walletClient || !publicClient) {
      setError(copy.wallet.connectFirst);
      return;
    }
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setProgress({ kind: 'approve', current: 0, total: 0 });
    setError(null);
    const nft = {
      contract: contract as Address,
      standard: standardEnum,
      tokenId: BigInt(tokenId),
      quantity: standard === 'erc1155' ? BigInt(quantity) : 1n,
    };
    const readWhere = () => readNftWhere(publicClient, walletChain.diamondAddress, address, nft);
    // What happened to the NFT, for the message when the post fails.
    const progressOfNft: { sent: 'no' | 'asked' | 'yes' } = { sent: 'no' };
    // Whether the listing's own transaction went out.
    let listingSent = false;
    try {
      // The receipt quoted the CACHED fee config and the duration was
      // validated against the cached cap — re-read live and force a
      // re-review on any move, BEFORE the NFT can leave the wallet.
      const liveFees = await readLiveProtocolFees(
        publicClient,
        walletChain.diamondAddress,
      );
      if (
        liveFees.treasuryFeeBps !== fees.treasuryFeeBps ||
        liveFees.maxOfferDurationDays !== fees.maxOfferDurationDays
      ) {
        void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
        throw new Error(copy.match.termsChanged);
      }
      // The checklist ruled VPFI out from a CACHED read — re-read the
      // live token (fail closed) so a registration/rotation since
      // review can't let a VPFI prepay through to a wasted
      // NFT send (createOffer: VpfiNotAllowedAsRentalPrepay).
      const liveVpfiToken = await readVpfiTokenLive(
        publicClient,
        walletChain.diamondAddress,
        copy.rent.vpfiCheckRetry,
      );
      if (liveVpfiToken.toLowerCase() === prepayAsset.toLowerCase()) {
        throw new Error(copy.rent.vpfiPrepayNotAllowed);
      }
      // The wallet's screen, the collection's pause and the NFT's owner were
      // checked from CACHED reads: read live before the NFT can leave the
      // wallet, and again before every later prompt.
      await checkOpeningStep(flow, {
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        wallet: address,
        assets: [contract as `0x${string}`],
        pulls: [],
        also: async () => {
          // Once the NFT was sent, the vault decides what it may be used for;
          // a node behind the send would answer about the time before it.
          if (progressOfNft.sent !== 'no') return;
          if ((await readWhere()).place === 'none') throw new Error(copy.rent.checkNotOwner);
        },
      });
      // #4431 rule C — the opening rule before the NFT is sent, so the copy
      // never moves the NFT for a listing it would refuse (a non-curated
      // prepayment token). The write asks again at send time.
      // #4475 — a rental listing is a lender's offer with no collateral, so
      // it carries no stamp bound.
      const payload = toCreateOfferPayload(form, {}, {}, NO_STAMP_BOUND);
      await checkOpening('createOffer', [payload, 0n]);
      const live = await readWhere();
      const reuse = await reusableSend(publicClient, sent, listingKeyOf(walletChain.chainId, address, form), nft.contract);
      const stepper = makeStepper(
        reuse ? 1 : live.place === 'wallet' && live.vault === null ? 3 : 2,
        setProgress,
      );
      let validUntil: bigint;
      let proof: VaultProof;
      if (reuse) {
        // The NFT is in the vault by a send that named exactly this listing.
        progressOfNft.sent = 'yes';
        ({ validUntil, proof } = reuse);
      } else if (live.place === 'wallet') {
        // The owner's own send brings the NFT in and proves the listing at
        // once. The vault must exist first, or the NFT would arrive unbooked.
        const vault = await ensureOwnVault({
          flow,
          write,
          publicClient,
          diamond: walletChain.diamondAddress,
          owner: address,
          onPrompt: () => stepper.next('send'),
        });
        // The transaction deadline (#3412), read from chain time immediately
        // before the send: it is also the commitment's deadline.
        validUntil = await readTxValidUntil(publicClient);
        const named = sendOfferPostCommitment(payload, offerStake(payload), validUntil);
        proof = named.proof;
        await sendNftToVault({
          flow,
          write,
          publicClient,
          chainId: walletChain.chainId,
          diamond: walletChain.diamondAddress,
          owner: address,
          vault,
          nft,
          commitment: named.commitment,
          onPrompt: () => {
            progressOfNft.sent = 'asked';
            stepper.next('send');
          },
        });
        progressOfNft.sent = 'yes';
        setSent({
          key: listingKeyOf(walletChain.chainId, address, form),
          vault,
          commitment: named.hash,
          validUntil,
          proof,
        });
      } else if (live.place === 'vault' && live.vault !== null) {
        // Already free in the vault: the owner's signature commits it.
        validUntil = await readTxValidUntil(publicClient);
        stepper.next('sign');
        proof = await signOfferPostProof({
          flow,
          walletClient,
          owner: address,
          chainId: walletChain.chainId,
          vault: live.vault,
          params: payload,
          stake: offerStake(payload),
          deadline: validUntil,
        });
      } else {
        throw new Error(
          live.place === 'vault-protected' ? copy.rent.checkNftVaultProtected : copy.rent.checkNotOwner,
        );
      }
      stepper.next('send');
      const { hash } = await write(flow, 'createOffer', [payload, validUntil, proof], {
        onSubmitted: () => {
          listingSent = true;
        },
      });
      setSent(null);
      setTxHash(hash);
      setStep('done');
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
    } catch (err) {
      const message = captureTxError(err);
      // The send that did not run left the NFT in the wallet, and one that
      // was refused in the wallet never went out; only an unread result is
      // unknown.
      const unread =
        progressOfNft.sent === 'asked' && !(err instanceof TxNotSettledError) && (await nftMayHaveLeft(readWhere));
      const note = failedListingNote({ err, nftSent: progressOfNft.sent === 'yes', nftUnread: unread, listingSent });
      setError(note === null ? message : `${message} ${copy.rent[note]}`);
      // The NFT may be in the vault now: the plan and the checks follow it.
      void queryClient.invalidateQueries({ queryKey: ['nftWhere'] });
    } finally {
      submitLockRef.current = false;
      setProgress(null);
    }
  }

  return (
    <div>
      <StepNav
        steps={[
          { id: 'details', label: copy.rent.stepYourNft },
          { id: 'review', label: copy.rent.stepReview },
          { id: 'done', label: copy.rent.stepDone },
        ]}
        current={step}
      />

      {step === 'details' ? (
        <div className="card">
          <div className="field">
            <label htmlFor="nft-standard">{copy.rent.nftTypeLabel}</label>
            <SelectMenu
              id="nft-standard"
              value={standard}
              onChange={(next) => {
                setStandard(next as 'erc721' | 'erc1155');
              }}
              options={[
                { value: 'erc721', label: copy.rent.nftTypeErc721 },
                { value: 'erc1155', label: copy.rent.nftTypeErc1155 },
              ]}
            />
          </div>
          <div className="field">
            <label htmlFor="nft-contract">{copy.rent.contractLabel}</label>
            <input
              id="nft-contract"
              className={`input ${contract !== '' && !isAddressLike(contract) ? 'input-invalid' : ''}`}
              placeholder="0x…"
              value={contract}
              onChange={(e) => {
                setContract(e.target.value.trim());
              }}
              spellCheck={false}
              autoComplete="off"
            />
            <span className="field-hint">
              {copy.rent.contractHint}
            </span>
          </div>
          <div className="field">
            <label htmlFor="nft-token-id">{copy.rent.tokenIdLabel}</label>
            <input
              id="nft-token-id"
              className="input"
              inputMode="numeric"
              placeholder="1"
              value={tokenId}
              onChange={(e) => {
                setTokenId(e.target.value.trim());
              }}
            />
          </div>
          {standard === 'erc1155' ? (
            <div className="field">
              <label htmlFor="nft-quantity">{copy.rent.quantityLabel}</label>
              <input
                id="nft-quantity"
                className="input"
                inputMode="numeric"
                placeholder="1"
                value={quantity}
                onChange={(e) => {
                  setQuantity(e.target.value.trim());
                }}
              />
            </div>
          ) : null}
          <AssetPicker
            id="prepay-asset"
            label={copy.rent.prepayAssetLabel}
            hint={copy.rent.prepayAssetHint}
            value={prepayAsset}
            onChange={(v) => {
              setPrepayAsset(v);
            }}
          />
          <div className="field">
            <label htmlFor="daily-fee">
              {copy.rent.dailyFeeLabel}{prepayMeta.data ? copy.rent.perDaySuffix(prepayMeta.data.symbol) : ''}
            </label>
            <input
              id="daily-fee"
              className="input"
              inputMode="decimal"
              placeholder="10"
              value={dailyFee}
              onChange={(e) => {
                setDailyFee(e.target.value.trim());
              }}
            />
            <span className="field-hint">
              {copy.rent.bufferNote(formatBpsAsPercent(bufferBps))}
            </span>
            {prepayMeta.data ? (
              <AmountPrecisionHint
                value={dailyFee}
                decimals={prepayMeta.data.decimals}
                symbol={prepayMeta.data.symbol}
              />
            ) : null}
          </div>
          <div className="field">
            <label htmlFor="rent-duration">{copy.rent.durationLabel}</label>
            <SelectMenu
              id="rent-duration"
              value={durationDays}
              onChange={(next) => {
                setDurationDays(next);
              }}
              options={durationOptions.map((d) => ({
                value: String(d),
                label: formatDurationDays(d),
              }))}
            />
            {!durationValid ? (
              <span className="field-hint">
                {copy.rent.durationCap(formatDurationDays(fees.maxOfferDurationDays))}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={!detailsComplete}
            onClick={() => setStep('review')}
          >
            {copy.rent.continueToReview}
          </button>
        </div>
      ) : null}

      {step === 'review' ? (
        <div className="stack">
          <div className="banner banner-info">
            <span className="banner-body">{copy.rent.custodyNote}</span>
          </div>
          {standard === 'erc721' && rentalSupport.data !== true && !rentalSupport.isLoading ? (
            <div className="banner banner-warn" role="status">
              <span className="banner-body">
                {rentalSupport.data === false
                  ? copy.rent.no4907Warning
                  : copy.rent.no4907Unknown}
              </span>
            </div>
          ) : null}
          <div className="card">
            <h3>{copy.rent.beforeYouSign}</h3>
            <Checklist items={checks} />
          </div>
          <div className="card">
            {receipt ? <ReviewReceipt data={receipt} /> : <p className="muted">{copy.rent.preparingReview}</p>}
            {receipt ? <SimulationPreview tx={simTx} /> : null}
            {killed ? (
              <div className="banner banner-warn" role="alert" style={{ marginTop: 16 }}>
                <span className="banner-body">{copy.killSwitch.disabled}</span>
              </div>
            ) : null}
            {/* #1037 — every wallet prompt named before the first fires. */}
            <div className="banner banner-info" role="note" style={{ marginTop: 16 }}>
              <span className="banner-body">
                {place === undefined ? copy.signing.introUpTo(prompts.length) : copy.signing.intro(prompts.length)}
                <ol style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {prompts.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ol>
              </span>
            </div>
            <ReviewFooter
              consent={consent}
              error={error}
              backLabel={copy.rent.back}
              onBack={() => setStep('details')}
              busy={busy}
              canSign={canSign}
              onSubmit={() => void submit()}
              progress={progress}
              submitLabel={copy.rent.postListing}
              waitingLabel={copy.rent.waitingForWallet}
            />
          </div>
        </div>
      ) : null}

      {step === 'done' ? (
        <FlowDoneCard
          title={copy.rent.listingPosted}
          body={copy.rent.listingPostedNext}
          tx={
            txHash && walletChain
              ? {
                  href: `${walletChain.blockExplorer}/tx/${txHash}`,
                  label: copy.rent.viewTransaction,
                }
              : null
          }
        >
          <Link to="/positions" className="btn btn-primary">
            {copy.rent.viewPositions}
          </Link>
        </FlowDoneCard>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- N2
function RentalListingRow({
  offer,
  bufferBps,
  onChoose,
}: {
  offer: IndexedOffer;
  bufferBps: number;
  onChoose: () => void;
}) {
  const prepayMeta = useTokenMeta(offer.prepayAsset);
  const dailyFee = BigInt(offer.amount);
  const total = totalRentalPrepay(dailyFee, offerTermNow(offer), bufferBps);
  const pay = prepayMeta.data?.symbol ?? '…';

  return (
    <div className="item-row">
      <span className="row-main">
        <span className="row-title">
          {shortAddress(offer.lendingAsset)} #{offer.tokenId}
          {offer.assetType === AssetType.ERC1155 ? ` ×${offer.quantity}` : ''}
        </span>
        <br />
        <span className="row-sub">
          {prepayMeta.data
            ? copy.rent.browseRowPriced(
                formatTokenAmount(dailyFee, prepayMeta.data.decimals),
                pay,
                formatDurationDays(offerTermNow(offer)),
                formatTokenAmount(total, prepayMeta.data.decimals),
              )
            : copy.rent.browseRowUnpriced(
                formatDurationDays(offerTermNow(offer)),
                offer.offerId,
              )}
        </span>
      </span>
      <button type="button" className="btn btn-primary btn-sm" onClick={onChoose}>
        {copy.match.choose}
      </button>
    </div>
  );
}

function RentNftFlow() {
  const { address, walletChain, readChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const readClient = usePublicClient({ chainId: readChain.chainId });
  const { write } = useDiamondWrite();
  const permit2 = usePermit2Signing();
  const { sign: signAcceptTerms } = useAcceptTermsSigning();
  const queryClient = useQueryClient();
  const { bps: bufferBps, ready: bufferReady } = useRentalBufferBps();
  const activeOffers = useActiveOffers();

  const [step, setStep] = useState<'browse' | 'review' | 'done'>('browse');
  const [selected, setSelected] = useState<IndexedOffer | null>(null);
  // #1037 — staged submit progress (busy derives from it).
  const [progress, setProgress] = useState<SubmitProgress | null>(null);
  const busy = progress !== null;
  const submitLockRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);

  // Deep link (?offer=<id>) from the Offer Book's "Rent this NFT".
  // Same rules and notices as OfferFlow's deep link — dead links get a
  // plain-language explanation, never a silent return to browse.
  const [searchParams, setSearchParams] = useSearchParams();
  const offerParam = searchParams.get('offer');
  const offerParamValid =
    offerParam !== null && /^\d+$/.test(offerParam.trim()) && offerParam.trim() !== '';
  const deepLinkId = offerParamValid ? Number(offerParam) : undefined;
  const deepLinkQuery = useOffer(deepLinkId);
  useEffect(() => {
    if (offerParam === null || selected || step !== 'browse') return;
    const clear = (message: string | null) => {
      if (message) setNotice(message);
      setSearchParams({}, { replace: true });
    };
    if (!offerParamValid) {
      clear(copy.match.offerNotFound);
      return;
    }
    // Offer ids repeat across chains — refuse a link minted for a
    // different network instead of resolving a same-id stranger.
    const chainParam = searchParams.get('chain');
    if (chainParam !== null && Number(chainParam) !== readChain.chainId) {
      const target = getSupportedChain(Number(chainParam));
      clear(
        copy.match.wrongChainLink(
          target ? target.name : copy.common.networkFallback(chainParam),
        ),
      );
      return;
    }
    if (deepLinkQuery.isLoading) return;
    const row = deepLinkQuery.data;
    if (row === null || row === undefined) {
      clear(copy.match.offerNotFound);
      return;
    }
    if (row.offerType !== 0 || row.assetType === AssetType.ERC20) {
      clear(copy.match.wrongSide);
      return;
    }
    if (address && row.creator.toLowerCase() === address.toLowerCase()) {
      clear(copy.match.ownOffer);
      return;
    }
    if (row.status !== 'active') {
      clear(copy.match.offerGone);
      return;
    }
    clear(null);
    // Resolving a deep link: the inputs are the URL (read and then
    // rewritten via `setSearchParams` — an external system both ways) and
    // an async query result. Neither exists at render time on the pass
    // that must act on them.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelected(row);
    setStep('review');
  }, [
    offerParam,
    offerParamValid,
    deepLinkQuery.isLoading,
    deepLinkQuery.data,
    selected,
    step,
    address,
    searchParams,
    readChain.chainId,
    setSearchParams,
  ]);

  const listings = useMemo(() => {
    const rows = activeOffers.data;
    if (!Array.isArray(rows)) return rows === null ? null : [];
    return rows.filter(
      (o) =>
        o.offerType === 0 &&
        (o.assetType === AssetType.ERC721 || o.assetType === AssetType.ERC1155) &&
        (!address || o.creator.toLowerCase() !== address.toLowerCase()),
    );
  }, [activeOffers.data, address]);

  const prepayMeta = useTokenMeta(selected?.prepayAsset);
  const prepayBalance = useTokenBalance(selected?.prepayAsset);
  const totalPrepay = selected
    ? totalRentalPrepay(BigInt(selected.amount), offerTermNow(selected), bufferBps)
    : undefined;
  // #1037 roadmap inputs (see OfferFlow): live prepay allowance
  // decides whether the approve leg is 0, 1, or 2 prompts.
  const planAllowance = useAllowanceForPlan({
    chainId: walletChain?.chainId,
    token: selected?.prepayAsset as `0x${string}` | undefined,
    owner: address as `0x${string}` | undefined,
    spender: walletChain?.diamondAddress,
  });
  const rentPlanApprove =
    totalPrepay !== undefined
      ? plannedApprovePrompts(planAllowance.data, totalPrepay)
      : 2;
  const rentPlanKnown =
    totalPrepay !== undefined && planAllowance.data !== undefined;
  const rentPlanTotal = 2 + rentPlanApprove;
  // #1036 / #2726 — screen every ERC-20 leg the rental moves: the
  // prepayment token the renter pays (the listed NFT itself has no ERC-20
  // security surface) and a collateral leg if the listing carries one. The
  // shared screen the accept signer enforces; fail closed: a block, a
  // pending verdict or a failed check holds the accept button.
  const tokenScreen = useTokenScreen(
    readChain.chainId,
    selected ? screenTargets(selected) : [],
  );
  const prepaySecBlocked = !tokenScreen.ok;


  const receipt = useMemo((): ReceiptData | null => {
    if (!selected || !prepayMeta.data || totalPrepay === undefined) return null;
    const pay = prepayMeta.data.symbol;
    const totalStr = `${formatTokenAmountExact(totalPrepay, prepayMeta.data.decimals)} ${pay}`;
    const nftStr = `${shortAddress(selected.lendingAsset)} #${selected.tokenId}`;
    const durationStr = formatDurationDays(offerTermNow(selected));
    return {
      youReceive: `${copy.rent.receiptRentYouReceive(nftStr, durationStr)} ${copy.rent.custodyNote}`,
      youLock: copy.rent.receiptRentYouLock(totalStr, formatBpsAsPercent(bufferBps)),
      youMayOwe: `${copy.rent.rentYouMayOwe} ${copy.rent.notDebt}`,
      youCanLose: copy.rent.receiptRentYouCanLose(formatBpsAsPercent(bufferBps)),
      fees: copy.rent.rentFeesNote,
      whenThisEnds: copy.rent.receiptRentWhenEnds(durationStr),
    };
  }, [selected, prepayMeta.data, totalPrepay, bufferBps]);

  // #2725 — the lifecycle terms the accept signature binds, read LIVE from
  // the listing (the indexer row carries only some of them) together with
  // its linked loan. The review lists every one and the signer compares each
  // against what it signs. A failed refresh counts as unread.
  const rentLifecycleQuery = useQuery({
    queryKey: ['offerLifecycle', readChain.chainId, selected?.offerId, 'rent'],
    enabled: step === 'review' && Boolean(readClient) && Boolean(selected),
    staleTime: 30_000,
    refetchInterval: idleAware(60_000),
    queryFn: async () => {
      const offerId = BigInt(selected!.offerId);
      const [o, linked] = await Promise.all([
        readClient!.readContract({
          address: readChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOffer',
          args: [offerId],
        }) as Promise<Record<string, unknown>>,
        readClient!.readContract({
          address: readChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOfferLinkedLoanId',
          args: [offerId],
        }) as Promise<bigint>,
      ]);
      return {
        lifecycle: lifecycleFromOffer(o, linked),
        // #2938 — from the canonical struct, not the indexer row, so a row
        // that lags the chain cannot hide a named collateral.
        namesCollateral: rentalNamesCollateral(o as unknown as CollateralFields),
      };
    },
  });
  const rentLifecycle: LifecycleTerms | undefined = rentLifecycleQuery.isError
    ? undefined
    : rentLifecycleQuery.data?.lifecycle;
  // #2938 — a rental takes no collateral (the accept pulls only the
  // prepayment, and a rental default never reads the collateral fields). A
  // listing that names one would have the renter acknowledge an asset the
  // rental does not use, so the review refuses it by name. Either source
  // naming one is enough: the indexer row decides before the live read lands.
  const listingNamesCollateral =
    (selected !== null && rentalNamesCollateral(selected)) ||
    rentLifecycleQuery.data?.namesCollateral === true;
  // Consent covers exactly what the review shows (#1696): the listing and
  // its lifecycle terms (first arrival included), the prepayment and the
  // live buffer it is sized by, the token screen's verdicts with their
  // REASON text (a changed warning is a new disclosure even when the kind
  // stayed 'warn'), and the account signing. Keyed on the values and
  // cleared in the same render they change, so no frame can sign against a
  // tick that predates a late disclosure.
  const rentLifecycleFp = rentLifecycle
    ? [
        rentLifecycle.useFullTermInterest,
        rentLifecycle.allowsPartialRepay,
        rentLifecycle.allowsPrepayListing,
        rentLifecycle.allowsParallelSale,
        rentLifecycle.periodicInterestCadence,
        rentLifecycle.refinanceTargetLoanId,
        rentLifecycle.linkedLoanId,
        rentLifecycle.parallelSaleOrderHash,
      ].join(':')
    : 'pending';
  const consent = useReviewConsent([
    selected?.offerId,
    totalPrepay,
    bufferBps,
    bufferReady,
    prepayMeta.data?.symbol,
    prepayMeta.data?.decimals,
    tokenScreen.fingerprint,
    rentLifecycleFp,
    listingNamesCollateral,
    address,
    walletChain?.chainId,
  ]);

  const baseChecks = useEligibility({
    asset: selected
      ? {
          meta: prepayMeta.data,
          metaError: prepayMeta.isError,
          balance: prepayBalance.data,
          required: totalPrepay,
        }
      : undefined,
    consent: consent.given,
  });
  // The prepay pull depends on the LIVE buffer — signing before the
  // config read lands would compute the approval from a default.
  const checks = useMemo(
    (): CheckItem[] => [
      ...baseChecks,
      {
        id: 'rental-config',
        label: bufferReady
          ? copy.rent.liveRentalLoaded
          : copy.rent.liveRentalLoading,
        state: bufferReady ? 'pass' : 'pending',
      },
    ],
    [baseChecks, bufferReady],
  );

  // #1028 — operator kill switch (position-opening flows only).
  const killed = flowDisabled('nft-rent');
  const canSign =
    allChecksPass(checks) &&
    receipt !== null &&
    // #2725 — every lifecycle term the signature binds has been read and shown.
    rentLifecycle !== undefined &&
    !listingNamesCollateral &&
    Boolean(walletClient) &&
    Boolean(publicClient) &&
    // A disclosed warning needs no clause of its own: the consent check in
    // `checks` requires a tick, and a tick is always one given against the
    // CURRENT verdicts, since a changed verdict clears it in the same render
    // (#1696).
    !prepaySecBlocked &&
    !killed &&
    !busy;

  async function submit() {
    await withApprovals(
      {
        setError,
        setBusy: (on) => {
          submitLockRef.current = on;
          setProgress(on ? { kind: 'approve', current: 0, total: 0 } : null);
        },
      },
      submitSteps,
    );
  }

  async function submitSteps(flow: ApprovalFlow) {
    if (killed) {
      setError(copy.killSwitch.disabled);
      return;
    }
    if (!selected || !address || !walletChain || !walletClient || !publicClient) {
      setError(copy.wallet.connectFirst);
      return;
    }
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setProgress({ kind: 'sign', current: 0, total: 0 });
    setError(null);
    // Runtime plan: signature + prepay approval (0/1/2 by the live
    // allowance and zero-first rule; unknown plans the ceiling) +
    // the accept transaction.
    let planPromptTotal = 2;
    if (totalPrepay !== undefined && selected) {
      const cur = await readAllowance({
        publicClient,
        token: selected.prepayAsset as `0x${string}`,
        owner: address,
        spender: walletChain.diamondAddress,
      });
      planPromptTotal += plannedApprovePrompts(cur, totalPrepay);
    } else {
      planPromptTotal += 2; // amount unknowable here — plan the ceiling
    }
    const stepper = makeStepper(planPromptTotal, setProgress);
    try {
      // Reviewed row and executing chain must agree — same offerId on
      // another chain is a different rental.
      if (selected.chainId !== walletChain.chainId) {
        throw new Error(copy.match.termsChanged);
      }
      // Re-check at submit time: the wallet may have changed since the
      // listing was selected (deep link → connect the owner wallet).
      if (selected.creator.toLowerCase() === address.toLowerCase()) {
        throw new Error(copy.match.ownOffer);
      }
      // Reviewed terms go INTO the signer — the canonical-vs-reviewed
      // comparison (incl. ERC-1155 quantity and asset type) runs
      // before the wallet is asked to sign, so the renter never signs
      // terms that differ from the reviewed listing.
      // #1036 / #2726 — the token screen is re-run at SIGN time by the
      // accept signer itself, on every ERC-20 leg of the canonical terms
      // (the prepayment token, and a collateral leg if the listing has one),
      // against what this review showed (`screen` below).
      // #2725 — EVERY term the signature binds, as this review showed it; the
      // signer compares each against the canonical terms before the wallet
      // prompt.
      if (!rentLifecycle) {
        throw new Error(copy.match.termsChanged);
      }
      if (listingNamesCollateral) {
        throw new Error(copy.rent.listingNamesCollateral);
      }
      const reviewedRentTerms: ReviewedAcceptTerms = {
        offerCreator: selected.creator as Address,
        offerType: selected.offerType,
        lendingAsset: selected.lendingAsset as Address,
        collateralAsset: selected.collateralAsset as Address,
        amount: BigInt(selected.amount),
        collateralAmount: BigInt(selected.collateralAmount),
        interestRateBps: BigInt(selected.interestRateBps),
        durationDays: BigInt(offerTermNow(selected)),
        dueBy: BigInt(selected.dueBy ?? 0),
        tokenId: BigInt(selected.tokenId),
        collateralTokenId: BigInt(selected.collateralTokenId),
        quantity: BigInt(selected.quantity || '1'),
        collateralQuantity: BigInt(selected.collateralQuantity),
        assetType: selected.assetType,
        collateralAssetType: selected.collateralAssetType,
        prepayAsset: selected.prepayAsset as Address,
        ...rentLifecycle,
        // #2728 — the rental review discloses the NFT leg's own model up
        // front (it stays in custody, fees are prepaid, nothing is
        // liquidated on price), so that leg is acknowledged. A rental takes
        // no collateral, and a listing that names one was refused above
        // (#2938), so no collateral leg is acknowledged.
        illiquidLegs: { lending: true, collateral: false },
        // #4475 — a rental names no collateral (refused above otherwise), so
        // it records no liquidation line or discount and binds none.
        openingStamp: null,
      };
      // What the rental takes, on the reviewed terms: the signer holds the
      // signed ones to these.
      const reviewedTotal = totalRentalPrepay(
        reviewedRentTerms.amount,
        Number(reviewedRentTerms.durationDays),
        bufferBps,
      );
      // Everything acceptOffer refuses that an approval would be paid for
      // first, read live before the signature and again before every later
      // prompt: both parties' screens, the NFT's and the prepayment token's
      // pauses, the balance, and the two settings the receipt was built on.
      await checkOpeningStep(flow, {
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        wallet: address,
        others: [{ offerId: BigInt(selected.offerId) }],
        assets: [reviewedRentTerms.lendingAsset, reviewedRentTerms.prepayAsset],
        pulls: [
          {
            token: reviewedRentTerms.prepayAsset,
            amount: reviewedTotal,
            symbol: prepayMeta.data?.symbol,
          },
        ],
        also: async () => {
          // The buffer is part of what the user is asked to approve: a
          // changed one is reviewed again.
          const liveBufferBps = await readRentalBufferBps(
            publicClient,
            walletChain.diamondAddress,
          );
          if (liveBufferBps !== bufferBps) {
            void queryClient.invalidateQueries({ queryKey: ['rentalBufferBps'] });
            throw new Error(copy.match.termsChanged);
          }
          // A legacy listing can carry the (now-disallowed) VPFI token as
          // its prepay asset (VpfiNotAllowedAsRentalPrepay). Fails closed
          // when the token can't be read: nothing has been sent yet.
          const vpfiToken = await readVpfiTokenLive(
            publicClient,
            walletChain.diamondAddress,
            copy.rent.vpfiCheckRetry,
          );
          if (vpfiToken.toLowerCase() === reviewedRentTerms.prepayAsset.toLowerCase()) {
            throw new Error(copy.rent.vpfiPrepayListing);
          }
        },
      });
      let signed: Awaited<ReturnType<typeof signAcceptTerms>>;
      try {
        stepper.next('sign');
        signed = await signAcceptTerms(flow, {
          offerId: BigInt(selected.offerId),
          consent: consent.given,
          expected: reviewedRentTerms,
          // #2726 — the token-security verdicts this review showed.
          screen: tokenScreen.reviewed,
        });
      } catch (err) {
        if (err instanceof Error && err.message === copy.match.termsChanged) {
          void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
          void queryClient.invalidateQueries({ queryKey: ['offer'] });
          void queryClient.invalidateQueries({ queryKey: ['offerLifecycle'] });
        }
        throw err;
      }
      const { terms, signature } = signed;
      // Renter's pull is dailyFee × days × (1 + buffer) in prepayAsset, from
      // the SIGNED canonical terms and the buffer the step's check holds live.
      const canonicalTotal = totalRentalPrepay(
        terms.amount,
        Number(terms.durationDays),
        bufferBps,
      );
      // Permit2 first (#1038) — same rules as the offer flows: the
      // classic path must actually need an approval AND the wallet
      // must hold a standing prepay-token→Permit2 approval covering
      // the total (SignatureTransfer pulls AS the Permit2 contract —
      // without that approval the WithPermit call categorically
      // reverts, so engaging it would burn a doomed transaction).
      // The renter's prepay is the only ERC-20 pull here; the NFT
      // side is the owner's and untouched. (A rental listing is a
      // Lender-type offer with an ERC-20 prepay leg — a valid
      // acceptOfferWithPermit shape by the facet's own gate.)
      let hash: `0x${string}` | null = null;
      if (permit2.canSign) {
        const viaPermit2 = await permit2RouteOpen({
          publicClient,
          token: terms.prepayAsset,
          owner: address,
          spender: walletChain.diamondAddress,
          permit2: permit2.permit2Address,
          amount: canonicalTotal,
        });
        if (viaPermit2) {
          // Phase 1 — the permit signature: any failure is
          // pre-transaction, fall to classic unconditionally; the
          // consumed step is added back to the plan (#1037 honesty).
          stepper.next('permit');
          let permitSigned: Awaited<ReturnType<typeof permit2.sign>> | null =
            null;
          try {
            permitSigned = await permit2.sign(flow, {
              token: terms.prepayAsset,
              amount: canonicalTotal,
              spender: walletChain.diamondAddress,
            });
          } catch {
            permitSigned = null;
            stepper.grow(1);
          }
          if (permitSigned) {
            // Phase 2 — the transaction: NO classic fallback from
            // here — ambiguous errors may ride a tx that still mines
            // (double execution), and definitive reverts would doom
            // the classic retry too, after minting a fresh approval
            // for nothing. Errors surface after tripping the session
            // breaker, so a manual retry routes classic.
            stepper.next('send');
            try {
              ({ hash } = await write(
                flow, 'acceptOfferWithPermit',
                [
                  BigInt(selected.offerId),
                  terms,
                  signature,
                  permitSigned.permit,
                  permitSigned.signature,
                ],
                { loanStep: acceptLoanStep(terms) },
              ));
            } catch (permitErr) {
              permit2SendFailed(flow, permitErr);
              throw permitErr;
            }
          }
        }
      }
      if (hash === null) {
        await ensureAllowance({ flow,
          publicClient,
          walletClient,
          token: terms.prepayAsset,
          owner: address,
          spender: walletChain.diamondAddress,
          amount: canonicalTotal,
          onPrompt: () => stepper.next('approve'),
        });
        stepper.next('send');
        ({ hash } = await write(flow, 'acceptOffer', [BigInt(selected.offerId), terms, signature], {
          loanStep: acceptLoanStep(terms),
        }));
      }
      setTxHash(hash);
      setStep('done');
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
    } catch (err) {
      setError(captureTxError(err));
      // The prepay approval may have MINED before acceptOffer was
      // rejected — re-read so the roadmap matches the next attempt.
      void planAllowance.refetch();
    } finally {
      submitLockRef.current = false;
      setProgress(null);
    }
  }

  return (
    <div>
      <StepNav
        steps={[
          { id: 'browse', label: copy.rent.stepChooseNft },
          { id: 'review', label: copy.rent.stepReview },
          { id: 'done', label: copy.rent.stepDone },
        ]}
        current={step}
      />

      {step === 'browse' && notice ? (
        <div className="banner banner-warn" role="alert">
          <span className="banner-body">{notice}</span>
        </div>
      ) : null}

      {step === 'browse' ? (
        <div className="card">
          <div className="card-title">
            <KeyRound aria-hidden />
            <h2 style={{ margin: 0 }}>{copy.rent.browseTitle}</h2>
          </div>
          {activeOffers.isLoading ? (
            <p className="muted">{copy.rent.listingsLoading}</p>
          ) : listings === null ? (
            <>
              <p className="muted">{copy.rent.browseUnavailable}</p>
              <FailedReadNote failed={activeOffers.failedRead} />
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void activeOffers.refetch()}
              >
                {copy.rent.tryAgain}
              </button>
            </>
          ) : (
            <>
              {/* Rendered for EMPTY and NON-EMPTY lists alike (it
                  self-gates on cursor staleness): a stale snapshot with
                  a few old listings is just as misleading as a stale
                  empty one — newer listings may be missing. */}
              <MarketFreshnessNote />
              {listings.length === 0 ? (
                // UX-023 — the empty browse list points at the other
                // side of the market instead of dead-ending.
                <p className="muted">
                  {copy.rent.browseEmpty} {copy.rent.browseEmptyCta}
                </p>
              ) : (
                // #1247 PAG-004 — windowed: the source cap allows up
                // to 500 listings.
                <WindowedRowList
                  rows={listings}
                  // Wallet identity too (Codex #1265 r2): the list
                  // filters out the CONNECTED wallet's own listings,
                  // so a wallet switch changes the rows.
                  resetKey={`${readChain.chainId}|${address?.toLowerCase() ?? ''}`}
                  render={(o) => (
                    <RentalListingRow
                      key={o.offerId}
                      offer={o}
                      bufferBps={bufferBps}
                      onChoose={() => {
                        // A chosen listing is a new review, so it starts
                        // unticked even when it is the one last reviewed.
                        consent.clear();
                        setSelected(o);
                        setStep('review');
                      }}
                    />
                  )}
                />
              )}
            </>
          )}
        </div>
      ) : null}

      {step === 'review' && selected ? (
        <div className="stack">
          <div className="banner banner-info">
            <span className="banner-body">{copy.rent.custodyNote}</span>
          </div>
          <div className="card">
            <h3>{copy.rent.beforeYouSign}</h3>
            <Checklist items={checks} />
          </div>
          <div className="card">
            {receipt ? <ReviewReceipt data={receipt} /> : <p className="muted">{copy.rent.preparingReview}</p>}
            {rentLifecycle ? (
              <LifecycleTermsList terms={rentLifecycle} />
            ) : rentLifecycleQuery.isError ? (
              <div className="banner banner-warn" role="alert">
                <span className="banner-body">{copy.acceptTerms.checkFailed}</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void rentLifecycleQuery.refetch()}
                >
                  {copy.offerFlow.retry}
                </button>
              </div>
            ) : (
              <p className="muted" style={{ margin: 0 }}>
                {copy.acceptTerms.checking}
              </p>
            )}
            {listingNamesCollateral ? (
              <div className="banner banner-danger" role="alert" style={{ marginTop: 16 }}>
                <span className="banner-body">{copy.rent.listingNamesCollateral}</span>
              </div>
            ) : null}
            <TokenScreenBanner screen={tokenScreen} style={{ marginTop: 16 }} />
            {killed ? (
              <div className="banner banner-warn" role="alert" style={{ marginTop: 16 }}>
                <span className="banner-body">{copy.killSwitch.disabled}</span>
              </div>
            ) : null}
            {/* #1037 — every wallet prompt named before the first fires. */}
            <div className="banner banner-info" role="note" style={{ marginTop: 16 }}>
              <span className="banner-body">
                {rentPlanKnown
                  ? copy.signing.intro(rentPlanTotal)
                  : copy.signing.introUpTo(rentPlanTotal)}
                <ol style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  <li>{copy.signing.sign}</li>
                  {!rentPlanKnown ? (
                    <li>{copy.signing.approveUnknown}</li>
                  ) : rentPlanApprove === 2 ? (
                    <li>{copy.signing.approveReset}</li>
                  ) : rentPlanApprove === 1 ? (
                    <li>{copy.signing.approve}</li>
                  ) : null}
                  <li>{copy.signing.acceptRental}</li>
                </ol>
              </span>
            </div>
            <ReviewFooter
              consent={consent}
              error={error}
              backLabel={copy.rent.back}
              onBack={() => {
                setSelected(null);
                setStep('browse');
              }}
              busy={busy}
              canSign={canSign}
              onSubmit={() => void submit()}
              progress={progress}
              submitLabel={copy.rent.acceptRental}
              waitingLabel={copy.rent.waitingForWallet}
            />
          </div>
        </div>
      ) : null}

      {step === 'done' ? (
        <FlowDoneCard
          title={copy.rent.rentalOpened}
          body={copy.rent.rentalOpenedNext}
          tx={
            txHash && walletChain
              ? {
                  href: `${walletChain.blockExplorer}/tx/${txHash}`,
                  label: copy.rent.viewTransaction,
                }
              : null
          }
        >
          <Link to="/positions" className="btn btn-primary">
            {copy.rent.viewPositions}
          </Link>
        </FlowDoneCard>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- page
export function Rent() {
  // A ?offer=<id> deep link goes straight to the renter path.
  const [initialSearch] = useSearchParams();
  const [path, setPath] = useState<Path>(
    initialSearch.get('offer') !== null ? 'want' : null,
  );

  return (
    <div>
      <h1 className="page-title">{copy.rent.title}</h1>
      <p className="page-lede">{copy.rent.lede}</p>

      {path === null ? (
        <div className="intent-grid">
          <button type="button" className="intent-card" onClick={() => setPath('own')}>
            <span className="intent-icon">
              <Images aria-hidden />
            </span>
            <span style={{ textAlign: 'left' }}>
              <h3>{copy.rent.ownPath}</h3>
              <p>{copy.rent.ownPathBlurb}</p>
            </span>
          </button>
          <button type="button" className="intent-card" onClick={() => setPath('want')}>
            <span className="intent-icon">
              <KeyRound aria-hidden />
            </span>
            <span style={{ textAlign: 'left' }}>
              <h3>{copy.rent.wantPath}</h3>
              <p>{copy.rent.wantPathBlurb}</p>
            </span>
          </button>
          {/* UX-047 — the landing was two cards in a sea of whitespace;
              a direct "browse what's listed" action gives a visitor who
              isn't sure which card fits an obvious way into the actual
              rental marketplace (the renter path, which shows the live
              listings or its own honest empty state). */}
          <p style={{ gridColumn: '1 / -1', textAlign: 'center', margin: 0 }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setPath('want')}
            >
              {copy.rent.browseCta}
            </button>
          </p>
        </div>
      ) : (
        <>
          <p className="muted" style={{ marginBottom: 16 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => setPath(null)}
            >
              ← {copy.rent.switchPrompt(path === 'own' ? copy.rent.wantPath : copy.rent.ownPath)}
            </button>
          </p>
          {path === 'own' ? <ListNftFlow /> : <RentNftFlow />}
        </>
      )}
    </div>
  );
}
