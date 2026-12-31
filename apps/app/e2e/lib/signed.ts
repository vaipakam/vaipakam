/**
 * Rate Desk phase 3 (#1131) signed-offer spec helpers — the gasless
 * order book's fork-side plumbing, shared conventions with lib/desk.ts.
 *
 *  - `fundVaultFreeBalance` gives a maker the vault FREE balance a
 *    vault-backed signed offer commits (nothing escrows at signing —
 *    the fill pulls the maker leg from vault free balance, so without
 *    this every fill reverts `SignedOfferInsufficientFreeBalance`).
 *  - `fetchSignedBook` reads the stub's market-scoped signed book
 *    (the same GET the app's `useDeskSignedBook` consumes).
 *  - `signedOrderHashOnChain` asks the DIAMOND for the order hash of a
 *    wire order — the cross-check that the stub/app hashing agrees
 *    with `LibSignedOffer.hashStruct` byte-for-byte.
 */
import { signedOfferMessage, type SignedOfferMessage } from '@vaipakam/lib/signedOfferSet';
import type { SignedOrderWire } from '@vaipakam/lib/signedOfferWire';
import {
  DIAMOND,
  DIAMOND_ABI_VIEM,
  ERC20_MIN_ABI,
  forkChain,
  pub,
  WETH,
  walletFor,
  confirm,
} from './chain';
import { ensureWeth } from './seed';
import { accountFor, type Role } from './wallets';

const STUB_ORIGIN = `http://127.0.0.1:${Number(process.env.APP_E2E_STUB_PORT ?? 8788)}`;

/** The wire order as the book serves it: the one field list's
 *  `SignedOrderWire` (decimal-string uints, lowercase addresses). */
export type WireOrder = SignedOrderWire;

export interface SignedBookRow {
  orderHash: `0x${string}`;
  signer: string;
  order: WireOrder;
  signature: string;
  status: string;
  filledAmount: string;
  expiresAt: number;
  deadline: number;
}

/** The stub's market-scoped signed book for WETH-side `lend` /
 *  `coll` at `days` — the exact route the app reads. */
export async function fetchSignedBook(
  lend: string,
  coll: string,
  days: number,
): Promise<SignedBookRow[]> {
  const params = new URLSearchParams({
    chainId: '84532',
    lendingAsset: lend.toLowerCase(),
    collateralAsset: coll.toLowerCase(),
    durationDays: String(days),
  });
  const res = await fetch(`${STUB_ORIGIN}/signed-offers?${params}`);
  if (res.status !== 200) {
    throw new Error(`stub GET /signed-offers answered ${res.status}`);
  }
  const body = (await res.json()) as { chainId: number; offers: SignedBookRow[] };
  if (body.chainId !== 84532) {
    throw new Error(`stub signed book carried chainId ${body.chainId}`);
  }
  return body.offers;
}

/** Wire order → the bigint-typed tuple the Diamond's SignedOffer ABI
 *  expects (mirror of the app's `signedOfferTypedMessage`). */
export function wireToTyped(o: WireOrder): SignedOfferMessage {
  return signedOfferMessage(o);
}

/** `SignedOfferFacet.signedOfferOrderHash(order)` — the CONTRACT's own
 *  hash of the wire order, for pinning the stub/app hash against the
 *  on-chain source of truth. */
export async function signedOrderHashOnChain(order: WireOrder): Promise<`0x${string}`> {
  return (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'signedOfferOrderHash',
    args: [wireToTyped(order)],
  })) as `0x${string}`;
}

/** On-chain cumulative fill for an order hash (non-zero ⇒ consumed /
 *  cancelled in v0.5). */
export async function signedFilledAmount(orderHash: `0x${string}`): Promise<bigint> {
  return (await pub.readContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'signedOfferFilledAmount',
    args: [orderHash],
  })) as bigint;
}

/**
 * Give `role` a vault FREE balance of `amount` of `token`, added the way a
 * person adds it: an approval, then the user's own `depositToVault`, which
 * creates the vault on the first one. The balance is then the signer's own
 * holding, which is what a signed order may spend.
 */
export async function fundVaultFreeBalance(
  role: Role,
  token: `0x${string}`,
  amount: bigint,
): Promise<void> {
  const account = accountFor(role);
  const wallet = walletFor(account);
  if (token === WETH) await ensureWeth(role, amount);
  const approveHash = await wallet.writeContract({
    address: token,
    abi: ERC20_MIN_ABI,
    functionName: 'approve',
    args: [DIAMOND, amount],
    account,
    chain: forkChain,
  });
  await confirm(approveHash, 'approve (fund the vault)');
  const depositHash = await wallet.writeContract({
    address: DIAMOND,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'depositToVault',
    args: [0, token, 0n, amount], // kind 0 = ERC-20
    account,
    chain: forkChain,
  });
  await confirm(depositHash, 'depositToVault');
}
