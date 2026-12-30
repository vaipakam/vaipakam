/**
 * #4102 — the facts behind an asset's lending card, read at the one block the
 * settings themselves were read at: what the network and the wallet stand on,
 * each token's pause and price, and each running setting's terms age, market
 * link and price-move check. Every read stands alone: one that fails is
 * `null`, which the card states as not known and never as a zero.
 */
import type { Abi, PublicClient } from 'viem';
import { AdminFacetABI, LegalFacetABI, OfferBookFacetABI, OracleFacetABI, RateLinkFacetABI } from '@vaipakam/contracts/abis';
import { readIntentGates } from '../offers/intents';
import { readProtection } from '../protection/payout';
import { readIntent } from './autoLend';
import { readCalmStatus } from './calmCheck';
import { readMyAutoLend, type MyAutoLend, type MyAutoLendRead } from './myAutoLend';
import { slotKey, type LinkState, type PairFacts, type PriceState, type SlotFacts } from './pairCard';

type Hex = `0x${string}`;

const ZERO = '0x0000000000000000000000000000000000000000';
const PRICE: Readonly<Record<number, PriceState>> = { 0: 'priced', 1: 'none', 2: 'differ' };
const LINK: Readonly<Record<number, LinkState>> = { 0: 'priced', 1: 'unavailable', 2: 'unusual' };

const orNull = <T>(p: Promise<T>): Promise<T | null> => p.catch(() => null);

export async function readPairFacts(c: PublicClient, diamond: Hex, owner: Hex, rows: readonly MyAutoLend[], blockNumber: bigint): Promise<PairFacts> {
  const read = <T>(abi: unknown, functionName: string, args: readonly unknown[] = []) =>
    orNull(c.readContract({ address: diamond, abi: abi as Abi, functionName, args, blockNumber }) as Promise<T>);
  const running = rows.filter((r) => r.active && r.intent.collateralAsset !== ZERO).map((r) => r.intent);
  const assets = [...new Set(running.flatMap((i) => [i.lendingAsset, i.collateralAsset]).map((a) => a.toLowerCase() as Hex))];

  const linkOf = async (asset: Hex, days: number, kind: number, margin: number): Promise<LinkState | null> => {
    const r = await read<readonly [bigint, number]>(RateLinkFacetABI, 'rateLinkBound', [asset, BigInt(days), kind, margin, true]);
    return r === null ? null : (LINK[Number(r[1])] ?? null);
  };
  const slotOf = async (i: MyAutoLend['intent']): Promise<readonly [string, SlotFacts]> => {
    const [record, calm, ready] = await Promise.all([
      orNull(readIntent(c, diamond, owner, i.lendingAsset, i.collateralAsset, i.slot, blockNumber)),
      orNull(readCalmStatus(c, diamond, owner, i.lendingAsset, i.collateralAsset, i.slot, blockNumber)),
      read<readonly [bigint, boolean]>(OfferBookFacetABI, 'getSlotReadyAt', [owner, i.lendingAsset, i.collateralAsset, i.slot]),
    ]);
    let link: SlotFacts['link'] = null;
    if (record !== null && record.linkKind === 0) link = 'none';
    else if (record !== null) {
      const [shortest, longest] = await Promise.all([
        linkOf(i.lendingAsset, 1, record.linkKind, record.linkMarginBps),
        linkOf(i.lendingAsset, record.maxDurationDays, record.linkKind, record.linkMarginBps),
      ]);
      link = { shortest, longest };
    }
    return [slotKey(i.lendingAsset, i.collateralAsset, i.slot), { readyAt: ready?.[0] ?? null, link, calm }];
  };

  const [gates, opening, protection, paused, prices, slots] = await Promise.all([
    readIntentGates(c, diamond, blockNumber),
    read<readonly [bigint, Hex, number]>(LegalFacetABI, 'openingBlocker', [owner, ZERO]),
    orNull(readProtection(c, diamond, owner, blockNumber)),
    Promise.all(assets.map(async (a) => [a, await read<boolean>(AdminFacetABI, 'isAssetPaused', [a])] as const)),
    Promise.all(
      assets.map(async (a) => {
        const r = await read<readonly [number, bigint, number]>(OracleFacetABI, 'getAssetPriceStatus', [a]);
        return [a, r === null ? null : (PRICE[Number(r[0])] ?? null)] as const;
      }),
    ),
    Promise.all(running.map(slotOf)),
  ]);
  const switchedOff = gates.matching === true || gates.intents === true ? true : gates.matching === null || gates.intents === null ? null : false;
  return {
    account: {
      switchedOff,
      protocolPaused: gates.protocolPaused,
      closing: opening === null ? null : opening[0] !== 0n,
      // The closing state is answered first, and then says nothing of the Terms.
      termsNeeded: opening === null ? null : opening[1] !== ZERO,
      locked: protection === null ? null : protection.locked || protection.retired,
    },
    assetPaused: new Map(paused),
    price: new Map(prices),
    slots: new Map(slots),
  };
}

export interface MyLending extends MyAutoLendRead {
  pairFacts: PairFacts;
}

/** The wallet's Auto-lend with the facts its cards are judged on, all at the
 *  block the settings were read at. */
export async function readMyLending(c: PublicClient, diamond: Hex, owner: Hex): Promise<MyLending> {
  const mine = await readMyAutoLend(c, diamond, owner);
  return { ...mine, pairFacts: await readPairFacts(c, diamond, owner, mine.rows, mine.block) };
}
