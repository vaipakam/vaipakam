/**
 * A selector-aware JSON-RPC mock, for CPU profiling the keeper's passes
 * off-Cloudflare (#1896).
 *
 * WHY THIS SHAPE. The thing we are trying to measure is CPU, and on a Worker
 * the CPU in an RPC-heavy pass is not the waiting — it is `JSON.parse` of the
 * response plus viem's ABI decode of the result. A mock that returns `0x` for
 * every call would therefore measure almost nothing and rank every pass as
 * free. So every `eth_call` here is answered with a REAL ABI-encoded result
 * for the selector that was asked for, built from the compiled Diamond ABI,
 * with arrays filled to a configurable length. The decode work the pass then
 * does is the same work it does in production.
 *
 * WHAT IT IS NOT. This runs on Node, not workerd. Absolute milliseconds here
 * are not workerd milliseconds — V8 is the same engine but the build, the
 * limits and the I/O model are not. Read the output as a RANKING and as an
 * order-of-magnitude bound, which is what #1896 actually needs: the open
 * question is *which* pass is expensive, and a ranking answers it.
 */
import {
  encodeFunctionResult,
  decodeFunctionData,
  erc20Abi,
  toFunctionSelector,
  type Abi,
  type AbiFunction,
  type AbiParameter,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { SWAP_ADAPTER_SUCCEEDED_TOPIC } from '@vaipakam/lib/routeBuilder';

/**
 * The swap-adapter roster every Diamond answers: Base Sepolia's declared
 * testnet mock adapter first, then distinct placeholders. A REAL, quotable
 * venue, so a close-out builds a non-empty try-list and the grace-default
 * preview and send run on a route the contract would accept (Codex #2485
 * r11). Sized by `BENCH_ADAPTERS` (default 3, a testnet-sized roster), NOT
 * by ARRAY_LEN: at 25 the roster read alone is fifty requests, and a pass
 * with a request cap never reaches the path the profile exists to measure.
 */
const BENCH_ADAPTERS = Number(process.env.BENCH_ADAPTERS ?? 3);
const MOCK_SWAP_ADAPTER = (getDeployment(84532)?.testnetMocks?.mockSwapAdapter ??
  '0x5C53E308C3bBDB6ee3A99B9A5aD4Cf1a8E369B29') as `0x${string}`;
const ADAPTER_ROSTER = Array.from({ length: BENCH_ADAPTERS }, (_, i) =>
  i === 0 ? MOCK_SWAP_ADAPTER : (`0x${(0xad00 + i).toString(16).padStart(40, '0')}` as `0x${string}`),
);

/** The testnet mock adapter's read surface, answered as an open mock that
 *  pays at par: not reverting, unrestricted, 100% output, equal prices. */
const MOCK_ADAPTER_ABI = [
  { type: 'function', name: 'shouldRevert', stateMutability: 'view', inputs: [], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'restrictedTo', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'outputMultiplierBps', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
  {
    type: 'function',
    name: 'tokenUsdPrice8',
    stateMutability: 'view',
    inputs: [{ type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
] as const;
const MOCK_ADAPTER_ANSWERS: Record<string, unknown> = {
  shouldRevert: false,
  restrictedTo: '0x0000000000000000000000000000000000000000',
  outputMultiplierBps: 10_000n,
  tokenUsdPrice8: 100_000_000n,
};

/** How many entries every dynamic array result carries. */
export const ARRAY_LEN = Number(process.env.BENCH_ARRAY_LEN ?? 25);

/** What a count-shaped uint answers — bounds every pagination loop. */
export const COUNT_VALUE = Number(process.env.BENCH_COUNT ?? 50);

/**
 * The fixture's configured chains, mirroring passCpu's RPC_KEYS
 * (Base Sepolia, Arbitrum Sepolia, BNB Testnet). A reward-topology chain-id
 * list (`getExpectedSourceChainIds` etc.) must be these UNIQUE ids, not
 * ARRAY_LEN copies of one — `remitFromCanonical` does not dedupe, so filling
 * the array with one mirror ran its remittance workflow ARRAY_LEN times and
 * reported ARRAY_LEN/ARRAY_LEN for a two-mirror fixture (Codex #1945 r11).
 */
const FIXTURE_CHAIN_IDS = [84532n, 421614n, 97n] as const;

/** What an enum-shaped uint answers — must be IN RANGE or work is discarded. */
export const ENUM_VALUE = Number(process.env.BENCH_ENUM ?? 1);

/**
 * How many FULL pages one selector serves before it starts answering with an
 * empty array. Without this a paginated read is infinite: every page comes
 * back full, so the caller always asks for one more.
 */
export const MAX_PAGES = Number(process.env.BENCH_PAGES ?? 2);

/**
 * Hard ceiling on RPC calls one pass may make before the mock refuses to
 * answer.
 *
 * A timeout cannot fix a runaway loop here: `Promise.race` abandons the
 * waiter, it does not cancel the pass, so a spinning pass keeps burning CPU in
 * the background and the next pass profiles on a loaded machine. Bounding it
 * at the SOURCE is what actually stops it — the mock throws, the pass's own
 * catch unwinds it, and the run continues.
 *
 * Exceeding this is itself a finding, not a harness failure: a pass issuing
 * thousands of calls per tick against three chains is the CPU problem.
 */
export const CALL_BUDGET = Number(process.env.BENCH_CALL_BUDGET ?? 3000);

/**
 * Per-(chain, selector) page counter, reset between passes.
 *
 * Keying on the selector ALONE shared exhaustion across independent chain
 * scans: with MAX_PAGES=2 and three chains, the third chain's FIRST page was
 * served as page 3 and came back empty, so affected passes profiled two
 * chains out of three (Codex #1945 r1).
 */
const pageCounts = new Map<string, number>();
let budgetLeft = CALL_BUDGET;
/** Set when a pass blew the budget, so the runner can report it as unbounded. */
export const budget = { exceeded: false };

export function resetPages(): void {
  pageCounts.clear();
  budgetLeft = CALL_BUDGET;
  budget.exceeded = false;
}

const ADDRESS = '0x1111111111111111111111111111111111111111' as const;
// A loan's asset pair is kept off the generic offer-book asset (`ADDRESS`).
// preGraceWatcher once skipped a loan's warning when a lender offer matched
// its pair, which left the notification half unmeasured (Codex #1945 r6); it
// no longer reads the book (#2761), but other passes' loan reads still take
// this address.
const ADDRESS_ALT = '0x2222222222222222222222222222222222222222' as const;
// The pre-grace borrower resolved by `holderOf` must be a SEEDED subscriber or
// `checkLoan` returns at `subsByWallet.get(...)`. This is `WALLET(0)` from
// bench/d1Stub.ts (`0x…01`), so the seeded `user_thresholds` row is found and
// the throttle / format / state-write path runs (Codex #1945 r6).
const SUBSCRIBER = '0x0000000000000000000000000000000000000001' as const;
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as const;

/**
 * A fully ZEROED value for an ABI parameter — the shape a Solidity view returns
 * for an unallocated slot (address 0, uint 0, empty bytes/arrays). Fixed-size
 * paginated views (`getRewardEntriesRange`) pad past the end of the dataset with
 * these, and their consumers stop at the first zero struct; a truncated/empty
 * page instead spun the scan on empty reads (Codex #1945 r10, tracked in #1948).
 */
function zeroFor(p: AbiParameter): unknown {
  const t = p.type;
  if (t.endsWith('[]')) return [];
  const fixed = t.match(/^(.*)\[(\d+)\]$/);
  if (fixed) {
    const inner = { ...p, type: fixed[1] } as AbiParameter;
    return Array.from({ length: Number(fixed[2]) }, () => zeroFor(inner));
  }
  if (t === 'tuple') {
    const comps = (p as { components?: readonly AbiParameter[] }).components ?? [];
    return comps.map((c) => zeroFor(c));
  }
  if (t === 'address') return ZERO_ADDRESS;
  if (t === 'bool') return false;
  if (t === 'string') return '';
  if (t === 'bytes') return '0x';
  if (/^bytes\d+$/.test(t)) return `0x${'00'.repeat(Number(t.slice(5)))}`;
  return 0n;
}

/**
 * Multicall3's `aggregate3`, which viem uses for `publicClient.multicall`.
 * It is not on the Diamond ABI, so it needs handling of its own: the inner
 * calldata is unwrapped and each sub-call answered on its own selector, which
 * is what makes a batched read cost realistic decode work rather than one
 * cheap blob.
 */
const MULTICALL3_ABI = [
  {
    type: 'function',
    name: 'aggregate3',
    stateMutability: 'payable',
    inputs: [
      {
        name: 'calls',
        type: 'tuple[]',
        components: [
          { name: 'target', type: 'address' },
          { name: 'allowFailure', type: 'bool' },
          { name: 'callData', type: 'bytes' },
        ],
      },
    ],
    outputs: [
      {
        name: 'returnData',
        type: 'tuple[]',
        components: [
          { name: 'success', type: 'bool' },
          { name: 'returnData', type: 'bytes' },
        ],
      },
    ],
  },
] as const satisfies Abi;

/**
 * External contracts the passes call that are NOT on the Diamond. The keeper
 * dispatches these to their own `to` address by their own ABI, so a
 * Diamond-only selector map answers them `0x` and the pass silently discards
 * the result: `liquidityConfidence` quotes PancakeSwap/Uniswap V3 through
 * `QuoterV2.quoteExactInputSingle` (not on `DIAMOND_ABI_VIEM`), so every
 * fee-tier quote returned `0x`, viem treated it as failed, and the pass skipped
 * its whole tier state machine rather than profiling its core work
 * (Codex #1945 r3). Answering the selector with a real, coherent quote lets the
 * pass run — the only fixture chain of the three with a configured V3 quoter is
 * BNB Testnet, so without this the pass has no successful route at all.
 */
const QUOTER_V2_ABI = [
  {
    type: 'function',
    name: 'quoteExactInputSingle',
    stateMutability: 'nonpayable',
    inputs: [
      {
        name: 'params',
        type: 'tuple',
        components: [
          { name: 'tokenIn', type: 'address' },
          { name: 'tokenOut', type: 'address' },
          { name: 'amountIn', type: 'uint256' },
          { name: 'fee', type: 'uint24' },
          { name: 'sqrtPriceLimitX96', type: 'uint160' },
        ],
      },
    ],
    outputs: [
      { name: 'amountOut', type: 'uint256' },
      { name: 'sqrtPriceX96After', type: 'uint160' },
      { name: 'initializedTicksCrossed', type: 'uint32' },
      { name: 'gasEstimate', type: 'uint256' },
    ],
  },
] as const satisfies Abi;

/**
 * selector -> function item, across the Diamond surface plus external ABIs.
 *
 * `erc20Abi` goes FIRST so the Diamond wins any selector it shares (it is
 * itself an ERC-721 collection, so `name`, `symbol`, `totalSupply`,
 * `balanceOf` and `approve` collide — identically shaped in both, but the
 * Diamond is the authority here).
 *
 * It has to be present at all because the passes call token contracts
 * directly, not through the Diamond: `liquidityConfidence` reads
 * `decimals()` on every collateral asset and every PAA quote token. Without an
 * ERC-20 ABI the mock answered `0x`, viem threw, and `tokenDecimals` swallowed
 * it and fell back to 18 — WITHOUT logging, so the runner reported the pass at
 * `err/run` 0.0 while it failed 78 reads per run, and no memoisation of that
 * read could ever show up in the numbers.
 */
const BY_SELECTOR = new Map<string, AbiFunction>();
for (const abi of [erc20Abi, DIAMOND_ABI_VIEM, QUOTER_V2_ABI, MOCK_ADAPTER_ABI] as readonly Abi[]) {
  for (const item of abi as readonly AbiFunction[]) {
    if (item.type !== 'function') continue;
    try {
      BY_SELECTOR.set(toFunctionSelector(item), item);
    } catch {
      // Overloads that fail to serialise are not worth aborting the harness for.
    }
  }
}

/**
 * A plausible, correctly-typed value for one ABI output parameter.
 *
 * `fnName` is not decoration: `getActiveLoansCount`'s output is UNNAMED in the
 * ABI, so a parameter-name-only heuristic misses it, answers 1e18, and the
 * caller then walks ~1e16 pages. That is precisely how preGraceWatcher came
 * out at 20,025 calls and 5.9 s and looked like the worst pass in the tree.
 */
function defaultFor(p: AbiParameter, fnName = '', chainKey = ''): unknown {
  const t = p.type;
  if (t.endsWith('[]')) {
    const inner = { ...p, type: t.slice(0, -2) } as AbiParameter;
    return Array.from({ length: ARRAY_LEN }, () => defaultFor(inner, fnName, chainKey));
  }
  const fixed = t.match(/^(.*)\[(\d+)\]$/);
  if (fixed) {
    const inner = { ...p, type: fixed[1] } as AbiParameter;
    return Array.from({ length: Number(fixed[2]) }, () => defaultFor(inner, fnName, chainKey));
  }
  if (t === 'tuple') {
    const comps = (p as { components?: readonly AbiParameter[] }).components ?? [];
    return comps.map((c) => defaultFor(c, fnName, chainKey));
  }
  if (t === 'address') {
    // `holderOf` resolves the borrower NFT holder; it must be a seeded
    // subscriber so preGraceWatcher's notification half runs (Codex #1945 r6).
    if (/holderof/i.test(fnName)) return SUBSCRIBER;
    // A loan's own asset pair is deliberately OFF the offer-book asset (see
    // ADDRESS_ALT).
    if (/getloandetails/i.test(fnName)) return ADDRESS_ALT;
    return ADDRESS;
  }
  if (t === 'bool') {
    // A blanket `false` closes every on-chain gate, so a pass returns after
    // one RPC per chain and — because its RPC count is non-zero — is reported
    // as MEASURED rather than gated. `autoLifecycle` read
    // `getAutoExtendEnabled`, got false, and its 3.9 ms was a closed kill
    // switch presented as a cost (Codex #1945 r1).
    //
    // The FUNCTION name has to be consulted, not just the parameter:
    // `getAutoExtendEnabled`'s output is UNNAMED (`('', 'bool')`), so the
    // first cut of this fix keyed on `p.name`, never fired, and left the gate
    // shut. That is the same unnamed-output trap that produced the 1e18 count
    // — made twice in this file, which is why both heuristics now read from
    // the same pair of sources.
    const where = `${p.name ?? ''} ${fnName}`;
    // A canonical-reward-chain flag is a property of the CHAIN, not a blanket
    // true. `runRewardBudgetRemit` is Base-only and returns immediately on
    // mirrors, so answering `isCanonicalRewardChain` true on every endpoint
    // profiled the Base remit workflow on all three chains and inflated the pass
    // (Codex #1945 r5). Only the canonical fixture chain (Base Sepolia) is true.
    if (/canonical/i.test(where)) {
      return /base/i.test(chainKey);
    }
    // Inverted gates first: `paused`/`frozen` true would BLOCK work, which is
    // the opposite of what an open gate means.
    if (/paused|blocked|frozen|sanction|banned|denied|revoked|expired/i.test(where)) {
      return false;
    }
    // A day's commitment-readiness must be FALSE so commitmentReport takes the
    // continuation branch — funded/closed checks, reward-entry range scans,
    // accumulation reads and batch submission — instead of the trivial
    // send-immediately path. A blanket `is[A-Z]` true left only that cheap path
    // measured (Codex #1945 r8). The funding STAMP, by contrast, must be true or
    // the continuation returns at `!funding.stamped` before any batch work.
    if (/daycommitmentready|commitmentready/i.test(fnName)) return false;
    if (/^stamped$/i.test(p.name ?? '')) return true;
    return /enabled|active|allowed|valid|open|exists|\bis[A-Z]|\bhas[A-Z]|\bcan[A-Z]|success|approved|supported/i.test(
      where,
    );
  }
  if (t === 'string') return 'x';
  if (t === 'bytes') return '0x';
  if (/^bytes\d+$/.test(t)) {
    const n = Number(t.slice(5));
    return `0x${'11'.repeat(n)}`;
  }
  if (/^u?int\d*$/.test(t)) {
    // A COUNT and an AMOUNT need different magnitudes, and conflating them
    // hung the first working run of this harness: `getActiveLoansCount`
    // answered 1e18, so the liquidator's pagination loop had 1e18/200 pages
    // to walk and never returned. Names are the only signal available here,
    // and they are reliable enough for a profiling fixture.
    // Parameter names may match loosely; FUNCTION names must not. Testing the
    // whole function name for `len` matched every function with the word
    // "Lender" in its name (`getAutoExtendLenderCaps` among them), so amounts, rates,
    // durations and expiries all came back as COUNT_VALUE and drove matcher /
    // lifecycle control flow off fixture artifacts (Codex #1945 r1).
    const COUNTISH_PARAM = /^(count|total|length|len|num|size|pages)$|Count$|Total$|Length$/;
    const COUNTISH_FN = /Count$|Total$|Length$|^count$/;
    if (COUNTISH_PARAM.test(p.name ?? '') || COUNTISH_FN.test(fnName)) {
      return BigInt(COUNT_VALUE);
    }

    // A reward entry only COVERS a commitment day when `startDay <= day <
    // endDay` and its `side` is 0 or 1. Left at the generic 1e18 default,
    // `startDay > day` broke submitSide's scan on the first entry, so
    // commitmentReport measured the reward-entry read but never reached
    // submitCommitmentBatch (Codex #1945 r8). Scoped to getRewardEntriesRange so
    // these common field names don't perturb other selectors. day range is
    // 19995–19999 (see the currentDay/armedFromDay seeds below), so start 1 /
    // end 30000 covers every seeded day; side 0 submits the lender batch.
    if (/getrewardentriesrange/i.test(fnName)) {
      if (/^startday$/i.test(p.name ?? '')) return 1n;
      if (/^endday$/i.test(p.name ?? '')) return 30000n;
      if (/^side$/i.test(p.name ?? '')) return 0n;
    }

    // ERC-20 decimals must be REALISTIC, not the in-range enum default. The
    // `uint8` branch below would answer 1, and `liquidityConfidence` sizes
    // every quote in base units from it — a 1-decimal token makes every
    // sell amount three orders of magnitude off and the tier machine reads
    // noise. 18 is the ordinary case.
    if (/^decimals$/i.test(fnName)) return 18n;

    // The on-chain confidence tier must read ABOVE the aggregate the quote
    // resolves to (tier 1), or liquidityConfidence logs `(hold unchanged)` and
    // skips keeper signing + holdTier. Reading as 2 against routes clearing 1
    // is a hold — the send this every-tick pass exists to make (Codex #1945
    // r9, #4083).
    if (/getconfidencetier/i.test(fnName) && /^(held|readsas|cap|proven)$/i.test(p.name ?? '')) return 2n;

    // A preview/quote ERROR CODE of 0 means "no error / fillable". The matcher
    // abandons a pair on any non-zero previewMatch.errorCode and the intent-fill
    // pass abandons on any non-zero previewIntent code, so the 1e18 default made
    // every preview look like an error and never reached matchOffers / matchIntent
    // (Codex #1948 matcher).
    if (/error_?code/i.test(p.name ?? '')) return 0n;

    // An ENUM is uint8 in practice, and a 1e18 enum silently discards work:
    // every mocked `getOffer` had `offerType = 1e18` while the matcher accepts
    // only 0 and 1, so the whole offer book was thrown away with no error
    // logged (Codex #1945 r1). Small, in-range values for narrow ints and for
    // type/status/kind-shaped names.
    if (/^u?int8$/.test(t) || /type|status|kind|state|band|tier|role/i.test(p.name ?? '')) {
      // Loan status and asset type must be the ACTIVE enum values — 0 = active
      // loan, 0 = ERC20 — or `maybeAutonomousLiquidate` returns before quote /
      // sign / submit, leaving the liquidation path unmeasured even with at-risk
      // loans (Codex #1945 r5). Other enums (offerType etc.) keep the in-range
      // ENUM_VALUE the matcher accepts.
      // A remit reservation's ACTIONABLE status is 1 (Pending): remitAck treats
      // status 0 as terminal tail and 2/3 as already-acked, doing its
      // receipt / quote / sign / ack-send work ONLY on Pending. A blanket
      // status 0 left all 200 reservations looking terminal and the ack half
      // unmeasured (Codex #1945 r6). Loan status / asset type stay 0
      // (Active / ERC20).
      if (/^status$/i.test(p.name ?? '') && /remit|reservation/i.test(fnName)) {
        return 1n;
      }
      if (/^status$|asset_?type|assetkind/i.test(p.name ?? '')) {
        return 0n;
      }
      return BigInt(ENUM_VALUE);
    }
    // A CHAIN-ID-shaped field must be a REAL fixture chain, or a pass that reads
    // it and then tries to act on that chain errors out per record with "no
    // configured RPC" — `remitAck` did exactly that on every remit's `dst`,
    // and once the pagination fix let it walk the whole set (Codex #1945 r3)
    // that was hundreds of self-inflicted errors that floored its number. The
    // FUNCTION name is consulted too, because `getExpectedSourceChainIds` /
    // `getBroadcastDestinations` return UNNAMED `uint32[]` whose elements would
    // otherwise fall through to the width-clamped max and fabricate a topology
    // of remittances to a nonexistent chain (Codex #1945 r5). Base Sepolia is
    // always in the fixture set.
    if (
      /chain|^dst$|^src$|dest|source/i.test(p.name ?? '') ||
      /chainids?|sourcechain|broadcastdest|destination|expectedsource|remotechain/i.test(fnName)
    ) {
      // `getExpectedSourceChainIds` enumerates the REMOTE reward mirrors, and
      // rewardBudgetRemit drops the local (Base) id before planning; if every
      // element is Base the mirror list is empty and it exits before a single
      // remittance (Codex #1945 r6). For the expected-source / mirror topology
      // return a non-Base configured mirror; a scalar chain-id (dst / src /
      // localChainId) stays the canonical fixture chain so the mirror-config
      // lookup that drives remitAck still resolves.
      if (/expectedsource|sourcechain|broadcastdest|remotechain|mirror/i.test(fnName)) {
        return 421614n; // Arbitrum Sepolia — a configured non-Base mirror
      }
      return 84532n;
    }
    // A HEALTH FACTOR must come back BELOW the 1e18 liquidation line, or
    // scanChain classifies every loan as safe and the liquidator skips its
    // sort / cap / sign / submit path — the active liquidation work this profile
    // most needs — reporting atRisk=0 with no honesty marker (Codex #1945 r4).
    // 0.95e18 flags every scanned loan as liquidatable; `answerCall` lifts the
    // EVEN ids back above the line (see there).
    if (/healthfactor/i.test(fnName) || /^hf$|healthfactor/i.test(p.name ?? '')) {
      return 950_000_000_000_000_000n;
    }
    // Loan TIME fields must place `endTime = startTime + durationDays*86400`
    // INSIDE preGraceWatcher's 24h pre-grace window, or `checkLoan` returns at
    // the window test before `holderOf` and the notification path (Codex #1945
    // r6). durationDays = 1 with startTime 12h ago puts endTime 12h out — past
    // `now`, inside the 24h window. (Date.now is real for this pass; it is only
    // pinned for the daily-window pass, which reads no loan times.)
    if (/^durationdays?$|^termdays?$/i.test(p.name ?? '')) {
      return 1n;
    }
    if (/^starttime$/i.test(p.name ?? '')) {
      return BigInt(Math.floor(Date.now() / 1000) - 12 * 60 * 60);
    }
    // Commitment day indices: `getInteractionCurrentDay.day` must sit a few days
    // ABOVE `getGovernorCommitState.armedFromDay`, or reportFromMirror raises
    // `from` to `armedFromDay == currentDay` and `dayList` is empty — leaving
    // commitmentReport's readiness / reward-scan / batch / send work unmeasured
    // (Codex #1945 r7). Kept a SMALL gap (5 days) so the bounded per-day
    // backscan stays well under the call budget.
    if (/getinteractioncurrentday/i.test(fnName)) return 20000n;
    if (/getgovernorcommitstate/i.test(fnName)) return 19995n;
    // Commitment accumulation must be BELOW the day's totals, or submitSide sees
    // `conservation === total` and skips the batch. 0 leaves the day unresolved
    // so the reward-entry scan + submitCommitmentBatch path runs (Codex #1945
    // r8). The cursor (same call's first element) at 0 is a valid scan start.
    if (/getcommitmentaccumulation/i.test(fnName)) return 0n;
    // Non-trivial magnitude otherwise: a zero everywhere would let a pass
    // early-return on "nothing to do" and profile as free, which is the
    // failure mode this harness exists to avoid. Clamp to the type's width so a
    // narrow output still ENCODES — the Quoter's `uint32 initializedTicksCrossed`
    // would otherwise overflow `encodeFunctionResult` and throw (Codex #1945 r3).
    const base = 1_000_000_000_000_000_000n;
    const widthMatch = t.match(/^(u?)int(\d*)$/);
    const bits = widthMatch && widthMatch[2] ? Number(widthMatch[2]) : 256;
    const max =
      widthMatch && widthMatch[1] === 'u'
        ? (1n << BigInt(bits)) - 1n
        : (1n << BigInt(bits - 1)) - 1n;
    return base <= max ? base : max;
  }
  return 0n;
}

/** ABI-encode a plausible result for whatever selector was called. */
function answerCall(data: string, chainKey = ''): string {
  const selector = data.slice(0, 10).toLowerCase();

  if (selector === toFunctionSelector(MULTICALL3_ABI[0]).toLowerCase()) {
    const { args } = decodeFunctionData({
      abi: MULTICALL3_ABI,
      data: data as `0x${string}`,
    });
    const calls = args[0] as readonly { callData: string }[];
    const results = calls.map((c) => ({
      success: true,
      returnData: answerCall(c.callData, chainKey) as `0x${string}`,
    }));
    return encodeFunctionResult({
      abi: MULTICALL3_ABI,
      functionName: 'aggregate3',
      result: results,
    });
  }

  const fn = BY_SELECTOR.get(selector);
  if (!fn || fn.outputs.length === 0) return '0x';

  // The roster and its venue, answered as a real deployment would rather
  // than by the name heuristics below — `isSwapAdapterDisabled` reads as an
  // `is…` flag there and came back TRUE, disabling every adapter.
  if (fn.name === 'getSwapAdapters') {
    return encodeFunctionResult({ abi: [fn], functionName: fn.name, result: ADAPTER_ROSTER } as never);
  }
  if (fn.name === 'isSwapAdapterDisabled') {
    return encodeFunctionResult({ abi: [fn], functionName: fn.name, result: false } as never);
  }
  if (fn.name in MOCK_ADAPTER_ANSWERS) {
    return encodeFunctionResult({
      abi: [fn],
      functionName: fn.name,
      result: MOCK_ADAPTER_ANSWERS[fn.name],
    } as never);
  }

  // Size the TOP-LEVEL array output. Pagination is identified by a
  // cursor/offset-shaped INPUT — a non-paginated array such as
  // `getUserActiveLoans(address)` is a whole per-user list, not a page, and
  // keeps ARRAY_LEN (emptying it after two calls dropped 18 of 20 seeded users
  // and undercounted the watcher — Codex #1945 r1).
  const returnsArray = fn.outputs.some((o) => o.type.endsWith('[]'));
  const offsetIdx = fn.inputs.findIndex((i) =>
    /offset|start|cursor|page|index|from/i.test(i.name ?? ''),
  );
  const limitIdx = fn.inputs.findIndex((i) =>
    /limit|count|size|max|first|take|num/i.test(i.name ?? ''),
  );
  const paginated = returnsArray && offsetIdx >= 0;
  // `getRewardEntriesRange` allocates the requested `count` every call and pads
  // past the allocated id sequence with zero structs; its consumer terminates on
  // the first zero struct. So it must NOT be truncated to the remaining dataset
  // (which returned an empty page past the end and spun submitSide on empty
  // reads, processing only the first finalized day). Serve the full requested
  // size and zero-pad in the values map below (Codex #1945 r10, #1948).
  const fixedSizePage = returnsArray && /getrewardentriesrange/i.test(fn.name);

  let pageLen = ARRAY_LEN;
  let pageOffset = 0;
  if (paginated) {
    // Serve a slice of ONE coherent COUNT_VALUE-sized dataset. The keeper reads
    // a count (COUNT_VALUE) and then pages by its own limit; a page shorter than
    // the requested limit is its stop signal. Returning a fixed ARRAY_LEN
    // regardless of the limit made a count=50 / limit=200 loop stop after 25 and
    // never scan the other half (Codex #1945 r3). Decode offset+limit and return
    // exactly min(limit, remaining), so the loop walks the whole set and then
    // terminates when it runs out.
    let offset = 0;
    let limit = ARRAY_LEN;
    let decoded = false;
    try {
      const { args } = decodeFunctionData({
        abi: [fn] as Abi,
        data: data as `0x${string}`,
      });
      const a = args as readonly unknown[];
      const off = Number(a[offsetIdx]);
      if (Number.isFinite(off)) {
        offset = off;
        decoded = true;
      }
      if (limitIdx >= 0) {
        const lim = Number(a[limitIdx]);
        if (Number.isFinite(lim) && lim > 0) limit = lim;
      }
    } catch {
      decoded = false;
    }
    if (decoded) {
      pageOffset = offset;
      pageLen = fixedSizePage
        ? Math.max(0, limit)
        : Math.max(0, Math.min(limit, COUNT_VALUE - offset));
    } else {
      // Cursor/opaque pagination we cannot decode: fall back to the per-(chain,
      // selector) page counter so the read still terminates after MAX_PAGES.
      const pageKey = `${chainKey}|${selector}`;
      const seen = (pageCounts.get(pageKey) ?? 0) + 1;
      pageCounts.set(pageKey, seen);
      pageLen = seen > MAX_PAGES ? 0 : ARRAY_LEN;
    }
  }

  const values = fn.outputs.map((o) => {
    if (!o.type.endsWith('[]')) return defaultFor(o, fn.name, chainKey);
    const inner = { ...o, type: o.type.slice(0, -2) } as AbiParameter;
    // The reward-topology chain-id lists are the fixture's UNIQUE configured
    // chains, not ARRAY_LEN copies of one mirror (Codex #1945 r11). The caller
    // filters its own local id out of this set.
    if (
      /expectedsource|sourcechain|broadcastdest|remotechain/i.test(fn.name) &&
      /^u?int(8|16|32|64|128|256)?$/.test(inner.type)
    ) {
      return FIXTURE_CHAIN_IDS.map((c) => c);
    }
    // getActiveLoansPaginated returns the loan-id list directly, and the keeper
    // joins those ids against the D1 `loans` table for HF-band recipients (and
    // reads getLoanDetails per id). Real 1-based sequential ids (pageOffset + i
    // + 1) so they line up with the seeded loans (loan_id 1..ROWS) — a constant
    // 1e18 id matched no seeded row, so recordHfBandNotifications resolved no
    // recipient and never exercised its notification-row construction or its
    // batched writes (Codex #1948 liquidator r1).
    // `getActiveOffersPaginated` is the same shape — a 1-based id list the
    // matcher then hydrates via getOffer(id). Distinct sequential ids let
    // getOffer split the book into lender/borrower buckets with distinct
    // creators (Codex #1948 matcher).
    if (
      /getactive(loans|offers)paginated/i.test(fn.name) &&
      /^u?int(256)?$/.test(inner.type)
    ) {
      return Array.from({ length: pageLen }, (_, i) => BigInt(pageOffset + i + 1));
    }
    if (fixedSizePage) {
      // Reward-entry ids are allocated from 1, so the COUNT_VALUE-entry dataset
      // is ids 1..COUNT_VALUE INCLUSIVE. Real entries for those ids
      // (id = pageOffset + i <= COUNT_VALUE), ZERO structs for the padding past
      // the dataset — so submitSide's scan terminates on the first zero struct
      // and every finalized day is processed (Codex #1945 r10, #1948 r1),
      // instead of spinning on empty pages. A strict `<` dropped the final id
      // and, at boundary sizes like BENCH_COUNT=201, a whole extra batch tx.
      return Array.from({ length: pageLen }, (_, i) =>
        pageOffset + i >= 1 && pageOffset + i <= COUNT_VALUE
          ? defaultFor(inner, fn.name, chainKey)
          : zeroFor(inner),
      );
    }
    return Array.from({ length: pageLen }, () => defaultFor(inner, fn.name, chainKey));
  });

  // getOffer(id): make the offer's identity depend on its id so the matcher's
  // book splits into BOTH a lender and a borrower bucket with DISTINCT creators.
  // The matcher needs a lender×borrower pair whose creators differ to clear the
  // self-trade pre-filter and reach previewMatch / matchOffers; a constant
  // offerType put every offer in one bucket and a constant creator made every
  // pair a self-trade (Codex #1948 matcher). offerType alternates 0 (lender) /
  // 1 (borrower) by id parity; creator is derived from the id.
  if (/^getoffer$/i.test(fn.name) && fn.outputs.length === 1 && Array.isArray(values[0])) {
    const comps = (fn.outputs[0] as { components?: readonly AbiParameter[] }).components;
    if (comps) {
      try {
        const { args } = decodeFunctionData({ abi: [fn] as Abi, data: data as `0x${string}` });
        const id = BigInt((args as readonly unknown[])[0] as bigint | number);
        const tuple = values[0] as unknown[];
        comps.forEach((c, i) => {
          const n = c.name ?? '';
          if (/^offertype$/i.test(n)) tuple[i] = id % 2n;
          else if (/^id$/i.test(n)) tuple[i] = id;
          else if (/^creator$/i.test(n)) tuple[i] = `0x${id.toString(16).padStart(40, '0')}`;
        });
      } catch {
        /* undecodable id — leave the defaults */
      }
    }
  }

  // calculateHealthFactor(id): under water for ODD ids, healthy for EVEN
  // ones. The liquidator still finds more at-risk loans than its per-tick cap,
  // and the grace-default pass — which leaves an under-water loan to the
  // liquidator — still reaches its route / preview / submit path on the
  // healthy half (Codex #2485 r1). A constant below-line HF measured only its
  // early skip.
  if (/^calculatehealthfactor$/i.test(fn.name)) {
    try {
      const { args } = decodeFunctionData({ abi: [fn] as Abi, data: data as `0x${string}` });
      const id = BigInt((args as readonly unknown[])[0] as bigint | number);
      if (id % 2n === 0n) values[0] = 1_200_000_000_000_000_000n;
    } catch {
      /* undecodable id — leave the default */
    }
  }

  return encodeFunctionResult({
    abi: [fn] as Abi,
    functionName: fn.name,
    result: (fn.outputs.length === 1 ? values[0] : values) as never,
  });
}

const HEX = (n: number | bigint) => `0x${n.toString(16)}`;

/** The one block every block read is answered with. */
function simBlock() {
  return {
    number: HEX(20_000_000),
    hash: `0x${'22'.repeat(32)}`,
    parentHash: `0x${'33'.repeat(32)}`,
    timestamp: HEX(Math.floor(Date.now() / 1000)),
    baseFeePerGas: HEX(1_000_000_000),
    gasLimit: HEX(30_000_000),
    gasUsed: HEX(15_000_000),
    miner: ADDRESS,
    extraData: '0x',
    transactions: [],
    logsBloom: `0x${'00'.repeat(256)}`,
    difficulty: '0x0',
  };
}

/** Answer one JSON-RPC request object. */
function answer(
  req: { method: string; params?: unknown[]; id?: unknown },
  chainKey = '',
): unknown {
  const { method, params = [] } = req;
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id ?? 1, result });
  switch (method) {
    case 'eth_chainId':
      return ok(HEX(8453));
    case 'eth_blockNumber':
      return ok(HEX(20_000_000));
    case 'eth_call':
      return ok(
        answerCall(((params[0] as { data?: string })?.data ?? '0x') as string, chainKey),
      );
    case 'eth_getBlockByNumber':
    case 'eth_getBlockByHash':
      return ok(simBlock());
    case 'eth_getLogs':
      return ok([]);
    case 'eth_simulateV1': {
      // The grace-default pass previews `triggerDefault` here and sends only
      // on a SALE ending, which it reads from the logs. Answer every call as
      // a successful sale for the loan id in its calldata, so the profile
      // measures the preview decode AND the submission after it, not an
      // early skip (Codex #2485 r1).
      const [{ blockStateCalls = [] } = {}] = params as [
        { blockStateCalls?: { calls?: { to?: string; data?: string }[] }[] }?,
      ];
      // A liquid close-out with an EMPTY try-list is what the contract
      // refuses (`NoEnabledSwapRoute`), so it is answered as a revert, not
      // a sale: a fixture that blessed an empty list measured a send the
      // chain would reject (Codex #2485 r11).
      const triesNothing = (data: string | undefined): boolean => {
        try {
          const { functionName, args } = decodeFunctionData({
            abi: DIAMOND_ABI_VIEM,
            data: (data ?? '0x') as `0x${string}`,
          });
          return functionName === 'triggerDefault' && (args?.[2] as unknown[]).length === 0;
        } catch {
          return false;
        }
      };
      return ok(
        blockStateCalls.map((b) => ({
          ...simBlock(),
          calls: (b.calls ?? []).map((c) => triesNothing(c.data) ? {
            status: '0x0',
            returnData: '0x',
            gasUsed: HEX(50_000),
            logs: [],
            error: { code: 3, message: 'execution reverted' },
          } : {
            status: '0x1',
            returnData: '0x',
            gasUsed: HEX(400_000),
            logs: [
              {
                address: c.to ?? ADDRESS,
                topics: [
                  SWAP_ADAPTER_SUCCEEDED_TOPIC,
                  `0x${(c.data ?? '').slice(10, 74).padStart(64, '0')}`,
                  `0x${'00'.repeat(32)}`,
                ],
                data: `0x${'00'.repeat(64)}`,
                blockNumber: HEX(20_000_000),
                blockHash: `0x${'22'.repeat(32)}`,
                transactionHash: `0x${'44'.repeat(32)}`,
                transactionIndex: '0x0',
                logIndex: '0x0',
                removed: false,
              },
            ],
          }),
        })),
      );
    }
    case 'eth_gasPrice':
    case 'eth_maxPriorityFeePerGas':
      return ok(HEX(1_000_000_000));
    case 'eth_estimateGas':
      return ok(HEX(500_000));
    case 'eth_getTransactionCount':
      return ok(HEX(7));
    case 'eth_sendRawTransaction':
      return ok(`0x${'44'.repeat(32)}`);
    case 'eth_getTransactionReceipt':
      return ok({
        transactionHash: `0x${'44'.repeat(32)}`,
        blockNumber: HEX(20_000_000),
        blockHash: `0x${'22'.repeat(32)}`,
        status: '0x1',
        gasUsed: HEX(400_000),
        cumulativeGasUsed: HEX(400_000),
        logs: [],
        logsBloom: `0x${'00'.repeat(256)}`,
        contractAddress: null,
        from: ADDRESS,
        to: ADDRESS,
        transactionIndex: '0x0',
        type: '0x2',
        effectiveGasPrice: HEX(1_000_000_000),
      });
    case 'eth_feeHistory':
      return ok({
        oldestBlock: HEX(19_999_990),
        baseFeePerGas: Array.from({ length: 11 }, () => HEX(1_000_000_000)),
        gasUsedRatio: Array.from({ length: 10 }, () => 0.5),
        reward: Array.from({ length: 10 }, () => [HEX(1_000_000_000)]),
      });
    default:
      return ok(null);
  }
}

/**
 * The JSON-RPC methods that only ever appear on a WRITE path — the keeper is
 * preparing, signing, submitting or confirming a transaction. Nothing here is
 * ever issued while merely scanning, which is what makes the split mechanical
 * rather than a judgement call.
 *
 * `eth_call` is deliberately absent: a read is a read whether it scanned the
 * book or priced one actionable item. Which of those it was is answered by the
 * SELECTOR breakdown, not by the method.
 *
 * `eth_chainId` and `eth_getBlockByNumber` are absent too, and that is a
 * deliberate UNDER-count rather than an oversight: viem issues both while
 * preparing a transaction, but scans issue them as well, so attributing them
 * to the write path would overstate it. The action share printed by the runner
 * is therefore a lower bound.
 *
 * `eth_fillTransaction` is viem 2.48's one-shot prepare. It is real: viem
 * probes it first and falls back to the manual nonce/fee/gas sequence when the
 * node answers null, which is what public RPCs — and this mock — do.
 */
const WRITE_PATH_METHODS = new Set([
  'eth_fillTransaction',
  'eth_estimateGas',
  'eth_gasPrice',
  'eth_maxPriorityFeePerGas',
  'eth_feeHistory',
  'eth_getTransactionCount',
  'eth_sendRawTransaction',
  'eth_getTransactionReceipt',
]);

/**
 * Counts requests served, so a pass that did nothing cannot look cheap — and
 * ATTRIBUTES them, so a pass that is expensive says where.
 *
 * WHY THE BREAKDOWN EXISTS. A bare per-pass call count cannot distinguish the
 * two costs that need opposite fixes. A pass whose calls are all book SCAN is
 * fixed by batching; a pass whose calls are mostly per-item ACTION is fixed by
 * bounding how many items it acts on per tick, or not at all. The first
 * published table for #1896 had `liquidator` at 528 calls and I read that as a
 * scan cost — the fixture answers every health factor below the liquidation
 * line, so all 50 scanned loans were actionable and most of those 528 were the
 * submission path. That is a fixture artifact, and batching it would have
 * optimised nothing.
 *
 * `calls` counts SUBREQUESTS (one `fetch`), which is what the Worker's 50-per-
 * invocation ceiling counts. `byLabel` counts JSON-RPC REQUESTS, so the two
 * differ whenever a transport packs several requests into one HTTP body; they
 * are reported separately rather than reconciled.
 */
export const rpcStats = {
  calls: 0,
  /** requests per selector name (or bare JSON-RPC method), at subrequest level */
  byLabel: new Map<string, number>(),
  /** sub-calls carried INSIDE an `aggregate3`, by selector name */
  inner: new Map<string, number>(),
  /** subset of `byLabel` that is transaction-submission work */
  writeCalls: 0,
};

/** Clear the attribution maps without touching `calls` (which passCpu diffs). */
export function resetRpcBreakdown(): void {
  rpcStats.byLabel.clear();
  rpcStats.inner.clear();
  rpcStats.writeCalls = 0;
}

function bump(m: Map<string, number>, k: string, n = 1): void {
  m.set(k, (m.get(k) ?? 0) + n);
}

/** The human name for a piece of calldata: a function name where we know it. */
function labelForCallData(data: string): string {
  const selector = data.slice(0, 10).toLowerCase();
  const fn = BY_SELECTOR.get(selector);
  return fn ? fn.name : `unknown(${selector})`;
}

/** Attribute one JSON-RPC request, descending into `aggregate3` batches. */
function attribute(req: { method: string; params?: unknown[] }): void {
  const { method, params = [] } = req;
  if (WRITE_PATH_METHODS.has(method)) rpcStats.writeCalls += 1;
  if (method !== 'eth_call') {
    bump(rpcStats.byLabel, method);
    return;
  }
  const data = ((params[0] as { data?: string })?.data ?? '0x') as string;
  if (data.slice(0, 10).toLowerCase() === toFunctionSelector(MULTICALL3_ABI[0]).toLowerCase()) {
    bump(rpcStats.byLabel, 'aggregate3(batch)');
    try {
      const { args } = decodeFunctionData({ abi: MULTICALL3_ABI, data: data as `0x${string}` });
      for (const c of args[0] as readonly { callData: string }[]) {
        bump(rpcStats.inner, labelForCallData(c.callData));
      }
    } catch {
      // An undecodable batch is still one attributed subrequest; its contents
      // are simply unknown, which is better than aborting the profile.
    }
    return;
  }
  bump(rpcStats.byLabel, labelForCallData(data));
}

/**
 * Serialized-response cache, keyed on (chain, request body).
 *
 * THE MEASUREMENT DEPENDS ON THIS. Without it every mocked request runs
 * `answerCall` -> `encodeFunctionResult` -> `JSON.stringify` inside the same
 * `process.cpuUsage()` interval as the keeper — but in production that ABI
 * encoding and serialization is done by the REMOTE RPC SERVER, not by the
 * Worker. At 1,560 calls each encoding a 25-element array, that fixture work
 * plausibly dominated the reported figure and flattered whichever pass made
 * the most calls (Codex #1945 r1).
 *
 * With the cache plus a warm-up run (see `warmUp` in passCpu.ts), the measured
 * interval pays a Map lookup instead of an encode. Residual fixture cost that
 * is still inside the interval, and therefore still a known floor: the
 * `JSON.parse` of the request body and the `Response` construction.
 */
// Caches the ANSWER OBJECTS (id-free), keyed on url + method + params. The
// per-request JSON-RPC id is patched back on the way out — see the warm-up
// note in installRpcMock (Codex #1945 r10).
const responseCache = new Map<string, unknown[]>();

/** Install the mock as global fetch. Returns a restore function. */
export function installRpcMock(): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
    const url = String(
      typeof input === 'string' ? input : (input as { url?: string })?.url ?? '',
    );
    // Anything that is not our fake RPC endpoint (aggregator quotes, the
    // agent's keeper routes, Push) gets a bland 200 rather than a network attempt.
    if (!url.includes('mock-rpc')) {
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    rpcStats.calls += 1;
    budgetLeft -= 1;
    if (budgetLeft < 0) {
      budget.exceeded = true;
      throw new Error(
        `[bench] RPC call budget of ${CALL_BUDGET} exhausted — this pass is ` +
          'unbounded against the fixture. That is the finding, not a bug.',
      );
    }
    const raw = init?.body ?? '{}';
    const body = JSON.parse(raw);
    const isBatch = Array.isArray(body);
    // viem assigns a FRESH JSON-RPC id to every request (a global counter), so
    // keying the cache on the raw body — id included — means the warm-up (id 0)
    // and the measured call (id 1) never share an entry, and every measured
    // call re-runs answerCall's ABI encode inside the interval: exactly the
    // remote-server work this cache exists to move to the warm-up (Codex #1945
    // r10). Key on method+params only; cache the answer objects, then patch each
    // one's id to the CURRENT request before serializing.
    const reqs = (isBatch ? body : [body]) as {
      method: string;
      params?: unknown[];
      id?: unknown;
    }[];
    // Attribute BEFORE the cache lookup: the cache exists to keep the fixture's
    // ABI encoding out of the measured interval, not to hide a repeated call.
    for (const r of reqs) attribute(r);
    const cacheKey = `${url}|${JSON.stringify(reqs.map((r) => [r.method, r.params]))}`;
    let results = responseCache.get(cacheKey);
    if (results === undefined) {
      results = reqs.map((b) => answer(b, url));
      responseCache.set(cacheKey, results);
    }
    const patched = results.map((r, i) => ({
      ...(r as Record<string, unknown>),
      id: reqs[i].id ?? 1,
    }));
    const payload = JSON.stringify(isBatch ? patched : patched[0]);
    return new Response(payload, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = real;
  };
}
