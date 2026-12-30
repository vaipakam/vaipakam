/**
 * ABI surface for the mesh watcher — sourced from the COMPILED per-facet
 * JSON, never hand-typed.
 *
 * `ops/lz-watcher` hand-wrote its call signatures with viem's `parseAbi`,
 * and that was correct there: it read the LayerZero V2 standard surface
 * (`endpoint.getConfig`, `oapp.peers`) plus ERC20, none of which live in
 * the Vaipakam Diamond ABI. This Worker reads the Diamond and nothing
 * else, so the same shortcut would reintroduce exactly the failure the
 * 2026-05-05 "watcher offer-decode drift" incident produced — hand-typed
 * tuples whose field positions silently shifted under a contract change,
 * decoding the wrong number into the right-looking variable. The Solidity
 * compiler is the single source of truth for every read-decode shape in
 * this repo (see CLAUDE.md, "Worker ABI consumption").
 *
 * Because a JSON import cannot be `as const`, TypeScript sees the imported
 * ABI as a loose array and viem's return type degrades to `unknown`. The
 * decode itself is still driven by the compiled ABI — field ORDER cannot
 * drift — but the labels this module puts on those values are hand-written
 * and COULD. {@link assertAbiShape} closes that gap: it checks, at startup,
 * that every view this Worker reads still has the exact output arity, order,
 * names and types the reader code assumes, and throws if not. A re-export
 * that changes a view's shape therefore fails the very first tick with a
 * precise message instead of quietly mislabelling a ledger figure.
 *
 * **The Worker carries a SUBSET of each facet ABI** (`abiSubset.json`): the
 * watched views only, each entry copied verbatim from the compiled facet
 * JSON by `scripts/abi-subset.mjs`. The complete files were about 300 KB of
 * a 1.1 MB bundle, nearly all error and event entries this Worker never
 * decodes, and every cold start on the 5-minute cron parsed them. The copy
 * cannot drift silently: `npm run abi:check` refuses a subset that differs
 * from today's compiled ABI in any way, and it runs in CI and before every
 * build and deploy. A revert still classifies as a revert without the
 * error entries: viem reports an undecodable error by its selector, and
 * `classify` reads only that the call reverted.
 */

import type { Abi, AbiFunction } from 'viem';
import abiSubset from './abiSubset.json';

/**
 * The compiled facet file each watched view lives in, by the `facet` tag
 * `EXPECTED_VIEWS` uses. Also the key of that facet's entries in
 * `abiSubset.json`, which `test/abiSubset.test.ts` holds equal to
 * `EXPECTED_VIEWS`.
 */
export const FACET_FILES = {
  aggregator: 'RewardAggregatorFacet',
  repatriation: 'RepatriationFacet',
  custody: 'RewardCustodyFacet',
  reconciliation: 'RewardReconciliationFacet',
  remittanceLens: 'RewardRemittanceLensFacet',
  admin: 'AdminFacet',
} as const;

/** The compiled `RewardAggregatorFacet` ABI (watched views), as viem consumes it. */
export const REWARD_AGGREGATOR_ABI = abiSubset.RewardAggregatorFacet as unknown as Abi;

/** The compiled `RepatriationFacet` ABI (#1568 C2) — the repatriation
 *  draw / position views the C2 checks read. Kept as its OWN import
 *  rather than merged into the aggregator ABI so a repat-view revert on a
 *  not-yet-refreshed chain stays attributable to the facet that is
 *  actually missing. */
export const REPATRIATION_ABI = abiSubset.RepatriationFacet as unknown as Abi;

/** #1566 slice 4 PR B — the custody facet, for the VERSIONED backing snapshot
 *  (`getRecycleBackingSnapshotV2`): the legacy eight fields (#1434 P2-w2 —
 *  balance, bucket, and the stranded-recovery reservation in one
 *  pinned-block tuple) plus the activation flag and the holder's balance /
 *  attributed total, which the recovery-reservation check needs once a
 *  chain's reward custody has moved onto the holder. The ONLY backing
 *  snapshot this Worker reads (Codex #2186 r3): the legacy lens tuple
 *  carries no activation state, and the flag that does lives on this same
 *  facet, so a Diamond that cannot answer V2 cannot establish
 *  non-activation either — the legacy tuple never stands in. Its own
 *  import for the same attribution reason as the repatriation ABI. */
export const REWARD_CUSTODY_ABI = abiSubset.RewardCustodyFacet as unknown as Abi;

/** #1566 closure 2 cutover PR 2 (Codex #2206 r9) — the reconciliation
 *  facet, for the two REATTRIBUTION cumulatives a reclassification moves
 *  (`getReconciliationTotals`): credit moved into the bucket or its payout
 *  figure by a correction (claimed), and out of them (a destination). Both
 *  are terms of the bucket-composition identity, so the composition bound
 *  needs them exactly as it needs the repatriated-out term.
 *  Its own import for the same attribution reason as the repatriation ABI:
 *  a chain not yet refreshed with the facet reverts this read alone. */
export const REWARD_RECONCILIATION_ABI = abiSubset.RewardReconciliationFacet as unknown as Abi;

/** #1452 — the remittance lens, for Base's per-destination ACKNOWLEDGED
 *  recycled share (`getChainRemittedRecycled`). Its own import for the same
 *  attribution reason as the others: a Diamond refreshed without the lens
 *  reverts this read alone. */
export const REWARD_REMITTANCE_LENS_ABI = abiSubset.RewardRemittanceLensFacet as unknown as Abi;

/** The admin facet, for the count of sale venues that are on
 *  (`swapVenuesOn`). Its own import for the same attribution reason as the
 *  others. */
export const ADMIN_ABI = abiSubset.AdminFacet as unknown as Abi;

/**
 * Every view this Worker calls, with the output shape its reader assumes.
 * `outputs` lists `name:type` pairs in declaration order — the assertion
 * below compares this to the compiled ABI element-for-element.
 *
 * Keep these in the same order as the reads in `mesh.ts` so a reviewer can
 * diff the two lists by eye.
 */
const EXPECTED_VIEWS: ReadonlyArray<{
  readonly name: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  /** Which compiled facet ABI carries the view (default: aggregator). */
  readonly facet?: 'repatriation' | 'custody' | 'reconciliation' | 'remittanceLens' | 'admin';
}> = [
  {
    name: 'getExpectedSourceChainIds',
    inputs: [],
    outputs: [':uint32[]'],
  },
  {
    name: 'getChainRecycledLedger',
    inputs: ['uint32'],
    outputs: [
      'reportedCumulative:uint256',
      'consumedCumulative:uint256',
      'availRecycled:uint256',
      'attributedCumulative:uint256',
    ],
  },
  {
    name: 'getChainRecycledCommitRetirement',
    inputs: ['uint32'],
    outputs: ['retiredCumulative:uint256', 'releasedCumulative:uint256'],
  },
  {
    name: 'getChainOutstandingRecycledCommit',
    inputs: ['uint32'],
    outputs: [':uint256'],
  },
  {
    name: 'getGovernorCommitState',
    inputs: [],
    outputs: [
      'armedFromDay:uint256',
      'outstandingFresh:uint256',
      'outstandingRecycled:uint256',
      'paidOutRecycled:uint256',
    ],
  },
  {
    name: 'getRecycleCustodyPosition',
    inputs: [],
    outputs: [
      'custodyRelocated:uint256',
      'bucket:uint256',
      'reportedCumulative:uint256',
    ],
  },
  {
    name: 'getLocalRecycledCommitRetirement',
    inputs: [],
    outputs: ['retiredCumulative:uint256', 'releasedCumulative:uint256'],
  },
  // #1444 / #1446 — the stored counters the bucket-composition and
  // bucket-coverage relations need, read beside the custody position at one
  // pinned block.
  {
    name: 'getRecycleCompositionPosition',
    inputs: [],
    outputs: [
      'credited:uint256',
      'releasedRemitStranded:uint256',
      'isCanonicalRewardChain:bool',
      // #1662 P2-w6 r2 — the RESOLVED counterpart of the stranded
      // figure: locally-stranded recycled value that is no longer in
      // transit, whether recovered into the bucket or recorded as
      // terminally lost. The stranded cumulative is monotone HISTORY and
      // retires on neither, so the coverage ALLOWANCE must net this out
      // or the same VPFI backs `bucket + stranded` twice forever — and
      // terminally lost tokens keep backing live reservations after
      // there is nothing left.
      'releasedRemitResolved:uint256',
    ],
  },
  // #1452 — Base's per-destination acknowledged recycled share (and, apart,
  // what forced finalizations booked). Checked against the destination's own
  // relocated custody: Base's copy may trail it, never lead it.
  {
    name: 'getChainRemittedRecycled',
    inputs: ['uint32'],
    outputs: ['acked:uint256', 'forceFinalized:uint256'],
    facet: 'remittanceLens',
  },
  // #1569 M4 C3 — the keeper-earmark draw, the THIRD subtrahend of
  // `expectedAvail` and the subject of the `keeper-cap` check. On the
  // aggregator facet (it reads the same per-chain books), so no separate
  // ABI import: a missing selector here means the aggregator itself was
  // missed by a refresh, which the gap message says.
  {
    name: 'getChainKeeperDraw',
    inputs: ['uint32'],
    outputs: ['netDraw:uint256'],
  },
  // #1568 C2 — the repatriation ledger views, on `RepatriationFacet`.
  // Base-side: the per-chain NET draw (`expectedAvail`'s new term and the
  // §7 #6 second comparison) plus the lifetime release observability.
  {
    name: 'getChainRepatriationDraw',
    inputs: ['uint32'],
    outputs: ['netDraw:uint256', 'lifetimeReleased:uint256'],
    facet: 'repatriation',
  },
  // Chain-local: the repatriated-outflow cumulative — a DESTINATION term
  // in the §7 #8 bucket composition.
  {
    name: 'getRepatriationPosition',
    inputs: [],
    outputs: [
      'repatriatedOutCumulative:uint256',
      'sender:address',
      'receiver:address',
      'authNonce:uint256',
    ],
    facet: 'repatriation',
  },
  // #1566 closure 2 cutover PR 2 (Codex #2206 r9) — the reconciliation
  // log's length and the bucket's two reattribution cumulatives: a
  // correction's credit moved INTO the bucket / its payout figure
  // (claimed) and OUT of them (a destination). Terms of the composition
  // identity and of the reported-cumulative floor.
  {
    name: 'getReconciliationTotals',
    inputs: [],
    outputs: [
      'entries:uint256',
      'reattributedIn:uint256',
      'reattributedOut:uint256',
    ],
    facet: 'reconciliation',
  },
  // #1434 P2-w2 / #1566 slice 4 PR B — the VERSIONED backing snapshot on
  // the custody facet: the balance / arrival-reservation tuple the
  // recovery-reservation check compares (the legacy lens's eight fields
  // unchanged), then the activation flag and the holder's balance (reported
  // unknown rather than zero when it cannot be read) and attributed total.
  // On an ACTIVATED chain the bucket and the recovery position are custody
  // of the holder, so the legacy relation `vpfiBalance >= bucket + reserved
  // + recovery` no longer holds there by design. Shape-asserted like every
  // other watched view — the reader's positional casts of output [6] as
  // `strandedRecoveryReserved`, [7] as `recoveryPositionReserved` and
  // [8]..[11] as the custody fields must fail AT STARTUP on any drift, not
  // silently misread a neighbouring word (Codex #1634 r1 P2). The legacy
  // `getRecycleBackingSnapshot` is deliberately NOT watched (Codex #2186
  // r3): it cannot say whether custody is activated, and the flag that can
  // lives on the same facet as V2, so it could never stand in for V2.
  {
    name: 'getRecycleBackingSnapshotV2',
    inputs: [],
    outputs: [
      'vpfiBalance:uint256',
      'bucket:uint256',
      'unearmarked:uint256',
      'outstandingRecycled:uint256',
      'paidOutRecycled:uint256',
      'keeperBudget:uint256',
      // #1566 closure 2 cutover PR 1 — the DIAMOND-SIDE part of the
      // arrival reservation (a quarantine the holder backs is netted out
      // on chain), so `vpfiBalance >= this` stays the exact relation.
      'strandedRecoveryReserved:uint256',
      // #1434 P2-w5 — the Base recovery-position earmark (position
      // balance + overage quarantine), the second protocol-ledger
      // subtrahend inside `unearmarked`. Zero on mirrors.
      'recoveryPositionReserved:uint256',
      'custodyActivated:bool',
      'holderBalanceKnown:bool',
      'holderBalance:uint256',
      'holderAttributed:uint256',
    ],
    facet: 'custody',
  },
  // How many registered sale venues are on. Every sale of collateral needs
  // one, so the last one going off pages (`sale-venues`).
  {
    name: 'swapVenuesOn',
    inputs: [],
    outputs: ['on:uint256', 'registered:uint256'],
    facet: 'admin',
  },
] as const;

/** Names of the views asserted above — handy for tests and diagnostics. */
export const WATCHED_VIEWS: readonly string[] = EXPECTED_VIEWS.map(
  (v) => v.name,
);

/** Each watched view's compiled facet file — what `abiSubset.json` must list. */
export const WATCHED_VIEW_FACETS: ReadonlyArray<{ name: string; facetFile: string }> =
  EXPECTED_VIEWS.map((v) => ({ name: v.name, facetFile: FACET_FILES[v.facet ?? 'aggregator'] }));

function describe(io: { name?: string; type: string }): string {
  return `${io.name ?? ''}:${io.type}`;
}

/**
 * Verify the compiled ABI still matches what the readers assume.
 *
 * @param abi ABI to check (defaults to the imported facet ABI; the
 *            parameter exists so tests can feed a deliberately-drifted
 *            copy and prove the assertion actually catches it).
 * @throws   On a missing view, or on any arity / order / name / type
 *           mismatch, naming the view and the exact divergence.
 */
export function assertAbiShape(
  abi: Abi = REWARD_AGGREGATOR_ABI,
  repatAbi: Abi = REPATRIATION_ABI,
  custodyAbi: Abi = REWARD_CUSTODY_ABI,
  reconciliationAbi: Abi = REWARD_RECONCILIATION_ABI,
  remittanceLensAbi: Abi = REWARD_REMITTANCE_LENS_ABI,
  adminAbi: Abi = ADMIN_ABI,
): void {
  const problems: string[] = [];

  for (const expected of EXPECTED_VIEWS) {
    const source =
      expected.facet === 'repatriation'
        ? repatAbi
        : expected.facet === 'custody'
          ? custodyAbi
          : expected.facet === 'reconciliation'
            ? reconciliationAbi
            : expected.facet === 'remittanceLens'
              ? remittanceLensAbi
              : expected.facet === 'admin'
                ? adminAbi
                : abi;
    const matches = source.filter(
      (item): item is AbiFunction =>
        item.type === 'function' && item.name === expected.name,
    );

    if (matches.length === 0) {
      problems.push(`${expected.name}: missing from the compiled ABI`);
      continue;
    }
    if (matches.length > 1) {
      // An overload would make the positional decode ambiguous for the
      // untyped call path this Worker uses.
      problems.push(
        `${expected.name}: ${matches.length} overloads in the compiled ABI, expected exactly 1`,
      );
      continue;
    }

    const fn = matches[0]!;
    const actualInputs = fn.inputs.map((i) => i.type);
    if (actualInputs.join(',') !== expected.inputs.join(',')) {
      problems.push(
        `${expected.name}: inputs are (${actualInputs.join(', ')}), expected (${expected.inputs.join(', ')})`,
      );
    }

    const actualOutputs = fn.outputs.map(describe);
    if (actualOutputs.join(',') !== expected.outputs.join(',')) {
      problems.push(
        `${expected.name}: outputs are [${actualOutputs.join(', ')}], expected [${expected.outputs.join(', ')}]`,
      );
    }
  }

  if (problems.length > 0) {
    throw new Error(
      `mesh-watcher ABI shape drift — re-check the readers in src/mesh.ts against the contracts before deploying:\n  ${problems.join('\n  ')}`,
    );
  }
}
