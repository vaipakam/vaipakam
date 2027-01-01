/**
 * Depository vault — deposit an asset from the wallet into the user's own
 * vault, or withdraw a FREE asset from it, for every asset kind.
 *
 * What the card states, and why:
 *   - the withdrawable amount is read from the contract's own
 *     `withdrawableNow` (the owner's depository holding, never more than
 *     tracked minus liens minus queued payouts), never computed here, so
 *     the card cannot offer more than the contract will release, and a
 *     balance the protocol keeps in the vault for a loan, offer or claim is
 *     never offered;
 *   - where a withdrawal goes and how long it waits (the account's own
 *     delay, the platform's withdrawal limit, the emergency exit and its
 *     recovery address) is one rule, `data/ownWithdrawal.ts`. The card says
 *     the answer before the user signs, reads it again just before sending,
 *     keeps the withdraw button off while a part of it is unread, and takes
 *     the result line from the receipt, never assumed;
 *   - for an account the wallet manages after a replacement retired it
 *     (`account` prop), the card is withdraw-only: it reads that account
 *     and pays the connected wallet, its controller;
 *   - an asset sent to the vault outside this card is untracked and is not
 *     withdrawable until adopted; the card links the adoption page, with
 *     the asset filled in, for every kind, instead of pretending the
 *     balance is free (a replaced account, which cannot adopt, gets the
 *     note without the link). Beside it the card offers disowning, the
 *     event-only public record that the asset is not the owner's, which
 *     the adoption page's gates (oracle, signature, clean wallet) would
 *     otherwise hide where the contract allows it.
 *
 * How an asset enters: an ERC-20 is pulled by the Diamond, on an allowance
 * (the shared `ensureAllowance`) that is read first and requested only when
 * missing. An NFT is never pulled and never approved: the wallet sends it to
 * its own vault itself (`nftSend.ts`), which needs the vault to exist, so a
 * wallet without one creates it first. A deposit never asks for the Terms (PLT-071, #4242); the live
 * sanctions screen and the balance check run BEFORE any approval or send, so
 * a deposit that cannot succeed never leaves an approval standing.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { usePublicClient, useWalletClient } from 'wagmi';
import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  erc20Abi,
  formatUnits,
  isAddress,
  type PublicClient,
} from 'viem';
import { SECOND_READ_DELAY_MS } from '../chain/receiptSync';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import { ensureAllowance } from '../contracts/erc20';
import { type ApprovalFlow, withApprovals } from '../contracts/approvalFlow';
import { ensureOwnVault, sendNftToVault } from '../contracts/nftSend';
import type { NftStandard } from '../contracts/nft';
import { captureTxError } from '../lib/errors';
import { parseExactUnits, shortAddress } from '../lib/format';
import { checkOpeningStep } from '../contracts/openingChecks';
import { assertErc20BalanceLive } from '../contracts/preflights';
import { recoverHref } from '../lib/recoverPrefill';
import { assetLabel } from '../lib/recoverAsset';
import { DisownUntracked } from './DisownUntracked';
import { FirstDepositProtectionOffer } from './ProtectionOffer';
import { offerProtectionAtDeposit } from '../data/protectionPrompt';
import { ASSET_KIND, ownFundingVerdict, type AssetKind } from '../data/protectedAccount';
import { useOwnWithdrawal, withdrawalOutcome, withdrawalPayee, withdrawalSendable } from '../data/ownWithdrawal';
import { withdrawalDoneText, withdrawalNotes, withdrawalRefusalText } from '../lib/withdrawalText';
import { beginFlow } from '../chainOnly/walletReads';
import { wouldArriveShort } from '../data/leastArrives';

const NFT_HOLDING_ABI = [
  {
    type: 'function',
    name: 'ownerOf',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ name: '', type: 'address' }],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [
      { name: 'account', type: 'address' },
      { name: 'id', type: 'uint256' },
    ],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const;

/** The wallet holds what it is about to deposit, read live; refuses
 *  otherwise (and when the read fails), before any approval is asked for. */
async function assertWalletHolds(
  publicClient: PublicClient,
  kind: AssetKind,
  token: `0x${string}`,
  id: bigint,
  wallet: `0x${string}`,
  amount: bigint,
): Promise<void> {
  if (kind === ASSET_KIND.ERC20) {
    await assertErc20BalanceLive({ publicClient, token, owner: wallet, amount });
    return;
  }
  let held: boolean;
  try {
    held =
      kind === ASSET_KIND.ERC721
        ? (await publicClient.readContract({ address: token, abi: NFT_HOLDING_ABI, functionName: 'ownerOf', args: [id] })).toLowerCase() ===
          wallet.toLowerCase()
        : (await publicClient.readContract({ address: token, abi: NFT_HOLDING_ABI, functionName: 'balanceOf', args: [wallet, id] })) >=
          amount;
  } catch {
    throw new Error(copy.errors.checkRetry);
  }
  if (!held) throw new Error(copy.depository.nftNotHeld);
}

export function DepositoryCard({ account }: { account?: `0x${string}` } = {}) {
  const { address, walletChain } = useActiveChain();
  // The vault the card reads and withdraws from: the wallet's own, or the
  // retired account it controls. Deposits go only to the wallet's own.
  const owner = account ?? address;
  const managed = account !== undefined;
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { data: walletClient } = useWalletClient();
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const d = copy.depository;

  const [kind, setKind] = useState<AssetKind>(ASSET_KIND.ERC20);
  const [asset, setAsset] = useState('');
  const [tokenId, setTokenId] = useState('');
  const [amount, setAmount] = useState('');
  // The least that has to arrive, as the owner typed or agreed to it, and
  // what the last trial run said would arrive. Both belong to one exact
  // withdrawal (`withdrawKey`): another amount or asset starts again at the
  // whole amount.
  const [leastFor, setLeastFor] = useState<{ key: string; text: string } | null>(null);
  const [shortFor, setShortFor] = useState<{ key: string; delivered: bigint } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const assetOk = isAddress(asset.trim());
  const tokenAddr = assetOk ? (asset.trim() as `0x${string}`) : undefined;
  const idOk = kind === ASSET_KIND.ERC20 || /^\d+$/.test(tokenId.trim());
  const id = kind === ASSET_KIND.ERC20 || !idOk ? 0n : BigInt(tokenId.trim());

  // Decimals for an ERC-20; whole units for an NFT.
  const decimals = useQuery({
    queryKey: ['depository', 'decimals', walletChain?.chainId, tokenAddr],
    enabled: Boolean(publicClient && tokenAddr && kind === ASSET_KIND.ERC20),
    staleTime: Infinity,
    // `null` = the token answers but has no `decimals()` (a revert or empty
    // return): amounts are then entered and shown in raw base units, and
    // the card says so. A transport failure stays an error.
    queryFn: async (): Promise<number | null> => {
      try {
        return Number(await publicClient!.readContract({ address: tokenAddr!, abi: erc20Abi, functionName: 'decimals' }));
      } catch (err) {
        const absent =
          err instanceof BaseError &&
          (err.walk((e) => e instanceof ContractFunctionRevertedError) !== null ||
            err.walk((e) => e instanceof ContractFunctionZeroDataError) !== null);
        if (absent) return null;
        throw err;
      }
    },
  });
  const rawUnits = kind === ASSET_KIND.ERC20 && decimals.data === null;
  const dec = kind === ASSET_KIND.ERC20 ? (decimals.data === null ? 0 : decimals.data) : 0;

  const free = useQuery({
    queryKey: ['depository', 'free', walletChain?.chainId, owner, kind, tokenAddr, id.toString()],
    enabled: Boolean(publicClient && owner && tokenAddr && idOk && walletChain?.diamondAddress),
    // Another wallet can change this balance (a signer cancelling a queued
    // withdrawal returns it; a protocol payment credits it), and no chain
    // event refreshes it here, so it is re-read on the same cadence as the
    // account's protection state.
    refetchInterval: 30_000,
    queryFn: async () => {
      const [freeAmt, untracked] = await Promise.all([
        publicClient!.readContract({
          address: walletChain!.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'withdrawableNow',
          args: [owner, kind, tokenAddr, id],
        }) as Promise<bigint>,
        publicClient!.readContract({
          address: walletChain!.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'untrackedHolding',
          args: [owner, kind, tokenAddr, id],
        }) as Promise<bigint>,
      ]);
      return { free: freeAmt, untracked };
    },
  });

  const parsed =
    kind === ASSET_KIND.ERC721
      ? 1n
      : dec === undefined
        ? 'invalid'
        : parseExactUnits(amount, dec);
  const amt = typeof parsed === 'bigint' && parsed > 0n ? parsed : null;
  const withdrawKey = `${walletChain?.chainId ?? ''}|${owner ?? ''}|${kind}|${tokenAddr ?? ''}|${id.toString()}|${amt?.toString() ?? ''}`;
  const leastText = leastFor?.key === withdrawKey ? leastFor.text : '';
  const leastParsed =
    kind !== ASSET_KIND.ERC20 || leastText.trim() === '' ? amt : dec === undefined ? 'invalid' : parseExactUnits(leastText, dec);
  const least = typeof leastParsed === 'bigint' && amt !== null && leastParsed > 0n && leastParsed <= amt ? leastParsed : null;
  const short = shortFor?.key === withdrawKey ? shortFor.delivered : null;
  // Offered from FRESH reads only: a balance whose last refresh failed is not
  // offered (React Query keeps the old figure beside the error).
  const balanceFresh = free.data !== undefined && !free.isError;
  // One rule for where this withdrawal goes and whether it can be sent now
  // (`data/ownWithdrawal.ts`), asked about exactly what is typed, once it is an
  // amount this vault could release (the same field also takes a deposit).
  const { protection, plan, confirm } = useOwnWithdrawal(
    tokenAddr && idOk && amt !== null && balanceFresh && amt <= free.data!.free ? { kind, asset: tokenAddr, amount: amt } : null,
    account,
  );
  const record = protection.data && !protection.isError && !protection.data.recordFailed ? protection.data.record : undefined;
  const protectionKnown = record !== undefined && record !== null;
  const protectedOn = record?.enabled === true;
  const refusal = withdrawalRefusalText(plan);
  // The emergency exit's own entry takes no least amount.
  const escape = 'viaEscape' in plan && plan.viaEscape;
  const ready = Boolean(address && tokenAddr && idOk && amt !== null && !busy);
  // The connected wallet's own account was moved to a new wallet: the
  // contract refuses this wallet's deposits and withdrawals, so neither is
  // offered, and the card names the wallet that manages the account now.
  const funding = ownFundingVerdict(protection.data, protection.isError);
  const retiredSelf = !managed && funding.kind === 'retired';
  const canWithdraw = ready && withdrawalSendable(plan) && balanceFresh && amt !== null && amt <= free.data!.free && (escape || least !== null);
  // A deposit is offered only once protection is read, so the card can say
  // whose the deposited asset becomes.
  const canDeposit = ready && protectionKnown && !retiredSelf;
  // #4064: the protection read names the wallet's vault on the network this
  // card writes to; none yet means the next deposit creates it, so it is the
  // first deposit and carries the protection offer.
  const firstDeposit = protectionKnown && protection.data?.vault === null;

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setError(null);
    setDone(null);
    let wrote = false;
    try {
      setDone(await fn());
      wrote = true;
      // Read again after the receipt-lag window: a public RPC may still
      // serve the pre-transaction state on the first read, and the controls
      // stay off (busy) until the second read lands, so a withdrawn balance
      // is never offered again.
      for (const pass of [0, 1]) {
        if (pass === 1) await new Promise((r) => setTimeout(r, SECOND_READ_DELAY_MS));
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['depository'] }),
          queryClient.invalidateQueries({ queryKey: ['protectedAccount'] }),
          queryClient.invalidateQueries({ queryKey: ['withdrawLimit'] }),
          queryClient.invalidateQueries({ queryKey: ['vaultAssets'] }),
        ]);
      }
    } catch (err) {
      if (!wrote) setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  async function deposit(flow: ApprovalFlow): Promise<string> {
    if (!publicClient || !walletClient || !walletChain || !address || !tokenAddr || amt === null) {
      throw new Error(copy.errors.walletConnectFirst);
    }
    // #4242 — no Terms check: PLT-071 never asks for the Terms on a
    // deposit, and the write gate lists `depositToVault` as an exit.
    const diamond = walletChain.diamondAddress;
    // The deposit refuses a wallet the opening screen doesn't pass, and one
    // that no longer holds what it adds: both are read live BEFORE any
    // approval, and again before every later prompt.
    await checkOpeningStep(flow, {
      publicClient,
      diamondAddress: diamond,
      wallet: address,
      assets: [],
      pulls: [],
      also: () => assertWalletHolds(publicClient, kind, tokenAddr, id, address, amt),
    });
    if (kind !== ASSET_KIND.ERC20) {
      const vault = await ensureOwnVault({ flow, write, publicClient, diamond, owner: address });
      await sendNftToVault({
        flow,
        write,
        publicClient,
        chainId: walletChain.chainId,
        diamond,
        owner: address,
        vault,
        nft: { contract: tokenAddr, standard: kind as NftStandard, tokenId: id, quantity: amt },
        commitment: null,
      });
      return d.depositDone;
    }
    await ensureAllowance({ flow, publicClient, walletClient, token: tokenAddr, owner: address, spender: diamond, amount: amt });
    await write(flow, 'depositToVault', [kind, tokenAddr, id, amt]);
    return d.depositDone;
  }

  /** Take out `amt`, of which at least `leastArrives` has to arrive. */
  async function withdraw(leastArrives: bigint | null = least): Promise<string> {
    const flow = beginFlow();
    if (!publicClient || !walletChain || !address || !owner || !tokenAddr || amt === null) {
      throw new Error(copy.errors.walletConnectFirst);
    }
    // Read again: the payee signed below is the one the card shows, or
    // nothing is sent.
    const sent = await confirm();
    const recipient = withdrawalPayee(sent, address);
    if (recipient === null) throw new Error(copy.withdrawal.changed);
    if ('viaEscape' in sent && sent.viaEscape) {
      const { receipt } = await write(flow, 'escapeWithdraw', [kind, tokenAddr, id, amt, recipient]);
      return withdrawalDoneText(withdrawalOutcome(receipt.logs, owner, address, sent));
    }
    // Paid to the connected wallet (the owner, or the controller of a retired
    // account, always an allowed recipient) unless a recovery address applies.
    if (leastArrives === null) throw new Error(d.leastInvalid);
    const args = [owner, kind, tokenAddr, id, amt, recipient, leastArrives] as const;
    const trial = await wouldArriveShort(
      publicClient,
      { diamond: walletChain.diamondAddress, account: address },
      { functionName: 'withdrawFromVault', args },
    );
    if (trial !== null) {
      setShortFor({ key: withdrawKey, delivered: trial.delivered });
      throw new Error(trial.delivered > 0n ? d.shortStopped : d.shortNothing);
    }
    const { receipt } = await write(flow, 'withdrawFromVault', args);
    setShortFor(null);
    return withdrawalDoneText(withdrawalOutcome(receipt.logs, owner, address, sent));
  }

  const freeText =
    balanceFresh && free.data && (kind !== ASSET_KIND.ERC20 || dec !== undefined)
      ? kind === ASSET_KIND.ERC20
        ? // The exact figure, never a rounded one: it is the limit the
          // Withdraw button checks the typed amount against, so a rounded
          // display could read above what the account may take out.
          formatUnits(free.data.free, dec!)
        : free.data.free.toString()
      : null;

  return (
    <section className="card">
      <h2 className="card-title">{managed ? d.managedTitle : d.title}</h2>
      <p>{managed ? d.managedBody : d.body}</p>
      <div className="field">
        <label htmlFor="dep-kind">{copy.assetKind.label}</label>
        <select
          id="dep-kind"
          className="input"
          value={kind}
          onChange={(e) => setKind(Number(e.target.value) as AssetKind)}
        >
          <option value={ASSET_KIND.ERC20}>{copy.assetKind.token}</option>
          <option value={ASSET_KIND.ERC721}>{copy.assetKind.nft}</option>
          <option value={ASSET_KIND.ERC1155}>{copy.assetKind.multi}</option>
        </select>
      </div>
      <div className="field">
        <label htmlFor="dep-asset">{d.assetLabel}</label>
        <input
          id="dep-asset"
          className="input"
          value={asset}
          placeholder="0x…"
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setAsset(e.target.value)}
        />
      </div>
      {kind !== ASSET_KIND.ERC20 ? (
        <div className="field">
          <label htmlFor="dep-id">{copy.assetKind.tokenId}</label>
          <input
            id="dep-id"
            className="input"
            inputMode="numeric"
            value={tokenId}
            onChange={(e) => setTokenId(e.target.value)}
          />
        </div>
      ) : null}
      {kind !== ASSET_KIND.ERC721 ? (
        <div className="field">
          <label htmlFor="dep-amount">{d.amountLabel}</label>
          <input
            id="dep-amount"
            className="input"
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          {parsed === 'too-precise' ? <span className="field-hint">{d.tooPrecise}</span> : null}
        </div>
      ) : null}
      {!managed && kind !== ASSET_KIND.ERC20 ? (
        <p className="muted">{firstDeposit ? d.nftSendFirstNote : d.nftSendNote}</p>
      ) : null}
      {rawUnits ? <p className="muted">{d.rawUnitsNote}</p> : null}
      {kind === ASSET_KIND.ERC20 && amt !== null && !escape ? (
        <details>
          <summary>{d.leastSummary}</summary>
          <div className="field">
            <label htmlFor="dep-least">{d.leastLabel}</label>
            <input
              id="dep-least"
              className="input"
              inputMode="decimal"
              value={leastText}
              placeholder={formatUnits(amt, dec ?? 0)}
              onChange={(e) => setLeastFor({ key: withdrawKey, text: e.target.value })}
            />
            <span className="field-hint">{least === null ? d.leastInvalid : d.leastHint}</span>
          </div>
        </details>
      ) : null}
      {kind === ASSET_KIND.ERC20 && decimals.isError ? (
        // A failed read is not a token without decimals: no amount can be
        // checked until it succeeds, so the card says so and offers a retry.
        <p className="banner banner-warn" role="status">
          <span className="banner-body">{d.decimalsUnknown}</span>{' '}
          <button type="button" className="btn btn-secondary" onClick={() => void decimals.refetch()}>
            {d.decimalsRetry}
          </button>
        </p>
      ) : null}
      {!managed && funding.kind === 'retired' ? <p className="banner banner-warn">{d.retiredNote(shortAddress(funding.controller))}</p> : null}
      {/* "Now" is said only while the withdrawal itself can go ahead. */}
      {freeText !== null && refusal === null ? <p className="muted">{d.freeNow(freeText)}</p> : null}
      {free.isError ? <p className="muted">{d.freeUnknown}</p> : null}
      {free.data && free.data.untracked > 0n && tokenAddr ? (
        managed || retiredSelf ? (
          // Adoption is the account's own manager's act, and a replaced
          // account has none (#3094), so no link is offered to a form
          // that would refuse it.
          <p className="muted">
            {d.untrackedNote} {d.untrackedRetiredNote}
          </p>
        ) : (
          // Every kind links to the one adoption flow (#3096), with this
          // asset filled in.
          <p className="muted">
            {d.untrackedNote} <Link to={recoverHref(kind, tokenAddr, id)}>{d.untrackedLink}</Link>
          </p>
        )
      ) : null}
      {free.data && free.data.untracked > 0n && tokenAddr && !managed && dec !== undefined ? (
        // Disowning (#3096) acts on the caller's own vault and asks for no
        // oracle, signature or clean wallet, so it is offered here, outside
        // the adoption page's gates; a replaced wallet may still disown.
        // Keyed by the asset so a different one starts with a fresh card.
        <DisownUntracked
          key={`${walletChain?.chainId ?? ''}|${owner ?? ''}|${kind}|${tokenAddr}|${id.toString()}`}
          kind={kind}
          asset={tokenAddr}
          tokenId={id}
          label={assetLabel(kind, shortAddress(tokenAddr), id)}
          decimals={dec}
        />
      ) : null}
      {/* What the withdrawal does before it is signed; and one note per
          refusal, so a withdrawal that is not offered always says why (a
          retired wallet's note is above). */}
      {withdrawalNotes(plan).map((note) => (
        <p key={note} data-testid="withdrawal-note">
          {note}
        </p>
      ))}
      {plan.kind !== 'retired' && refusal !== null ? (
        <p className={plan.kind === 'unread' ? 'muted' : 'banner banner-warn'} data-testid="withdrawal-refusal">
          {refusal}
        </p>
      ) : null}
      {/* #4064: the deposit that creates the vault carries the protection
          offer, once protection is read as off. */}
      {!managed && !retiredSelf && protectionKnown && offerProtectionAtDeposit({ isFirstDeposit: firstDeposit, protectionOn: protectedOn }) ? (
        <FirstDepositProtectionOffer />
      ) : null}
      {short !== null && short > 0n && amt !== null && dec !== undefined && !escape ? (
        <div className="banner banner-warn" role="status">
          <span className="banner-body">{d.shortNote(formatUnits(amt, dec), formatUnits(short, dec))}</span>{' '}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!canWithdraw}
            onClick={() => {
              setLeastFor({ key: withdrawKey, text: formatUnits(short, dec) });
              void run(() => withdraw(short));
            }}
          >
            {d.shortAgree(formatUnits(short, dec))}
          </button>
        </div>
      ) : null}
      <div className="cluster">
        {!managed ? (
          <button type="button" className="btn btn-primary" disabled={!canDeposit} onClick={() => void withApprovals({ setError, setBusy }, (flow) => run(() => deposit(flow)))}>
            {d.deposit}
          </button>
        ) : null}
        <button type="button" className="btn btn-secondary" disabled={!canWithdraw} onClick={() => run(() => withdraw())}>
          {plan.kind === 'queued' ? d.withdrawQueue : plan.kind === 'recovery' ? d.withdrawRecovery : d.withdraw}
        </button>
      </div>
      {error ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
      {done ? (
        <p className="muted" role="status">
          {done}
        </p>
      ) : null}
    </section>
  );
}
