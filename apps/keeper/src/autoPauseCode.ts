/**
 * #4190 signal 3 — the code the Diamond runs, against the network's recorded
 * storage-layout anchor (`contracts/deployments/<slug>/storage-layout.anchor.json`).
 *
 * The anchor's `codeFingerprint` is computed by the deploy and refresh
 * scripts (`contracts/script/lib/StorageLayoutRecord.sol`, `liveCodeMap` and
 * `codeFingerprint`). This module recomputes the same fingerprint from the
 * live chain with one difference, stated: the PROXY LIST is the anchor's
 * own. The scripts discover proxies by walking the deployment artifact and
 * the Diamond's satellites; repeating that walk here would be a second copy
 * of a rule that already has one. So a proxy that the chain reaches but the
 * anchor never named is not seen by this signal; every named proxy's
 * implementation and code is.
 *
 * Each part is compared on its own as well, so the alert says what moved:
 * the Diamond, its diamondCut facet, the facet list, the vault or adapter
 * template, a proxy's implementation, or the code at any of them.
 *
 * `codehash` follows EIP-1052, as the scripts read it: zero for an account
 * that does not exist (no code, no balance, nonce 0), else the hash of its
 * code (the hash of empty for an account with no code).
 */
import { encodeAbiParameters, keccak256, type Address, type Hex } from 'viem';

export interface CodeAnchor {
  diamond: Address;
  cutFacet: Address;
  vaultTemplate: Address;
  adapterTemplate: Address;
  proxies: Address[];
  implementations: Address[];
  facetsFingerprint: Hex;
  codeHashes: Hex;
  codeFingerprint: Hex;
}

/** The live reads the fingerprint needs. */
export interface CodeReader {
  facetAddress(selector: Hex): Promise<Address>;
  facetAddresses(): Promise<Address[]>;
  /** `getVaultBeacon()`, zero when it reverts or is not routed. */
  vaultBeacon(): Promise<Address>;
  /** `beacon.implementation()`, zero when it reverts. */
  beaconImplementation(beacon: Address): Promise<Address>;
  /** `aggregatorAdapterTemplate()`, zero when it reverts or is not routed. */
  adapterTemplate(): Promise<Address>;
  /** The EIP-1967 implementation slot, zero for an account with no code. */
  implementationOf(proxy: Address): Promise<Address>;
  /** The EIP-1052 code hash. */
  codeHash(account: Address): Promise<Hex>;
}

const DIAMOND_CUT_SELECTOR = '0x1f931c1c' as Hex;
const ZERO = '0x0000000000000000000000000000000000000000' as Address;

export type CodeCheck =
  | { state: 'match'; fingerprint: Hex }
  | { state: 'mismatch'; moved: string[]; fingerprint: Hex }
  | { state: 'no-record'; why: string };

const lc = (a: string) => a.toLowerCase();

export function parseAnchor(json: unknown): CodeAnchor | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  const addr = (v: unknown) => (typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v) ? (v as Address) : null);
  const word = (v: unknown) => (typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v) ? (v as Hex) : null);
  const list = (v: unknown) => (Array.isArray(v) && v.every((x) => addr(x) !== null) ? (v as Address[]) : null);
  const a = {
    diamond: addr(o.diamond),
    cutFacet: addr(o.cutFacet),
    vaultTemplate: addr(o.vaultTemplate),
    adapterTemplate: addr(o.adapterTemplate),
    proxies: list(o.proxies),
    implementations: list(o.implementations),
    facetsFingerprint: word(o.facetsFingerprint),
    codeHashes: word(o.codeHashes),
    codeFingerprint: word(o.codeFingerprint),
  };
  if (Object.values(a).some((v) => v === null)) return null;
  if (a.proxies!.length !== a.implementations!.length) return null;
  return a as CodeAnchor;
}

const addrList = (xs: Address[]) => encodeAbiParameters([{ type: 'address[]' }], [xs]);

export async function checkCode(diamond: Address, anchor: CodeAnchor | null, read: CodeReader): Promise<CodeCheck> {
  if (anchor === null) return { state: 'no-record', why: 'the bundle carries no storage-layout anchor for this network' };
  if (lc(anchor.diamond) !== lc(diamond)) {
    return { state: 'no-record', why: `the bundle's anchor names Diamond ${anchor.diamond}, not ${diamond}` };
  }
  const cutFacet = await read.facetAddress(DIAMOND_CUT_SELECTOR);
  const facets = await read.facetAddresses();
  const beacon = await read.vaultBeacon();
  const vaultTemplate = beacon === ZERO ? ZERO : await read.beaconImplementation(beacon);
  const adapterTemplate = await read.adapterTemplate();
  const proxies = anchor.proxies;
  const implementations: Address[] = [];
  for (const p of proxies) implementations.push(await read.implementationOf(p));

  const hashes: Hex[] = [];
  for (const a of [diamond, cutFacet, ...facets, vaultTemplate, adapterTemplate, ...proxies, ...implementations]) {
    hashes.push(await read.codeHash(a));
  }
  const codeHashes = keccak256(encodeAbiParameters([{ type: 'bytes32[]' }], [hashes]));
  const fingerprint = keccak256(
    encodeAbiParameters(
      [
        { type: 'address' },
        { type: 'address' },
        { type: 'address[]' },
        { type: 'address' },
        { type: 'address' },
        { type: 'address[]' },
        { type: 'address[]' },
        { type: 'bytes32' },
      ],
      [diamond, cutFacet, facets, vaultTemplate, adapterTemplate, proxies, implementations, codeHashes],
    ),
  );
  if (lc(fingerprint) === lc(anchor.codeFingerprint)) return { state: 'match', fingerprint };

  const moved: string[] = [];
  if (lc(cutFacet) !== lc(anchor.cutFacet)) moved.push(`diamondCut facet ${anchor.cutFacet} -> ${cutFacet}`);
  if (lc(keccak256(addrList(facets))) !== lc(anchor.facetsFingerprint)) moved.push('the facet list');
  if (lc(vaultTemplate) !== lc(anchor.vaultTemplate)) moved.push(`vault template ${anchor.vaultTemplate} -> ${vaultTemplate}`);
  if (lc(adapterTemplate) !== lc(anchor.adapterTemplate)) moved.push(`adapter template ${anchor.adapterTemplate} -> ${adapterTemplate}`);
  proxies.forEach((p, i) => {
    if (lc(implementations[i]) !== lc(anchor.implementations[i])) moved.push(`proxy ${p} implementation ${anchor.implementations[i]} -> ${implementations[i]}`);
  });
  if (lc(codeHashes) !== lc(anchor.codeHashes)) moved.push('the code at one or more of those addresses');
  if (moved.length === 0) moved.push('the fingerprint (no single part named)');
  return { state: 'mismatch', moved, fingerprint };
}

/** One transaction that changed code the anchor records, from its event. */
export interface ChangeTx {
  hash: Hex;
  block: bigint;
  /** The contract whose code or routing changed (the event's emitter). */
  emitter: Address;
  /** The event that says so. */
  event: string;
  /** For a proxy's `Upgraded`, the implementation it names. */
  implementation?: Address;
  /** The log's index in its block, so each log is judged on its own. */
  logIndex?: number;
}

/**
 * Whether an owner's call is the change itself, the rule `explainChange`
 * applies to the recorded Timelock's executions and the recorded admin's own
 * transactions: a call to the changed contract, or, for a proxy upgrade, a
 * call to that proxy or to the Diamond whose data names the new
 * implementation. Another owner call that only shares the transaction
 * explains nothing.
 */
export function ownerCallIsChange(change: { emitter: Address; implementation?: Address }, diamond: Address, callTarget: string | null | undefined, data: string | null | undefined): boolean {
  if (!callTarget) return false;
  const t = lc(callTarget);
  if (!change.implementation) return t === lc(change.emitter);
  if (t !== lc(change.emitter) && t !== lc(diamond)) return false;
  return lc(data ?? '').includes(lc(change.implementation).slice(2));
}

/** A move of who owns a watched contract, from its event. */
export interface OwnershipChange {
  hash: Hex;
  block: bigint;
  emitter: Address;
  event: string;
  /** What moved, from the event's own fields. */
  detail: string;
}

/** Whether a change carries the recorded owner's execution, and how. */
export type Explanation = { kind: 'explained'; how: string } | { kind: 'unexplained'; why: string };

/** The marks the placement keeps per network (a `MarkStore` subset). */
export interface PlacementMarks {
  get(chainId: number, name: string): Promise<string | null>;
  set(chainId: number, name: string, value: string): Promise<void>;
  remove(chainId: number, name: string): Promise<void>;
}

/** How far a cursor steps back when a reorg replaced its block. */
export const REORG_REWIND_BLOCKS = 256n;

/**
 * A block cursor bound to the chain it was read on: the mark `name` holds the
 * block, `${name}-hash` that block's hash. The one rule both scans (the code
 * placement's baseline and the ownership scan) read their cursor by. When the
 * block was replaced by a reorg, or no hash is kept, the cursor steps back
 * {@link REORG_REWIND_BLOCKS} (deeper than the reorgs the watched chains
 * make) and binds the block it lands on, so whatever the replaced range now
 * holds is read again: a cursor can move back, never past a block it has not
 * read on the current chain. Returns null when no cursor is kept.
 */
export async function readBoundCursor(
  marks: PlacementMarks,
  chainId: number,
  name: string,
  blockHash: (block: bigint) => Promise<string>,
): Promise<{ block: bigint; rewound: boolean } | null> {
  const mark = await marks.get(chainId, name);
  if (mark === null) return null;
  const block = BigInt(mark);
  const kept = await marks.get(chainId, `${name}-hash`);
  if (kept !== null && (await blockHash(block)).toLowerCase() === kept.toLowerCase()) return { block, rewound: false };
  const rewound = block > REORG_REWIND_BLOCKS ? block - REORG_REWIND_BLOCKS : 0n;
  await writeBoundCursor(marks, chainId, name, rewound, await blockHash(rewound));
  return { block: rewound, rewound: true };
}

/** Move a bound cursor to `block`, read with `hash` before its range was read. */
export async function writeBoundCursor(marks: PlacementMarks, chainId: number, name: string, block: bigint, hash: string): Promise<void> {
  await marks.set(chainId, name, block.toString());
  await marks.set(chainId, `${name}-hash`, hash);
}

/** The marks a placement keeps between runs; all cleared together. */

export const PLACEMENT_MARKS = ['code-scan', 'code-scan-hash', 'code-found', 'code-unexplained'] as const;

/** The most blocks one run scans for change events; a longer gap reads on. */
export const MAX_SCAN_BLOCKS = 20_000n;

export type Placement =
  /** Not yet scanned up to the read block; counted neither way. */
  | { kind: 'placing'; why: string }
  /** No block where the code last matched is recorded, so the change cannot be placed. */
  | { kind: 'unplaceable'; figures: string; detail: string }
  /** Every change found carries the recorded owner's execution. */
  | { kind: 'explained'; figures: string; detail: string }
  /** A change without it, or code that moved with no change transaction at all. */
  | { kind: 'unexplained'; figures: string; detail: string; tx?: string };

/**
 * Place a code change between the last block where the code matched the
 * anchor (`code-match`, written by the run) and `block`, by the change
 * events in between. Kept as marks, so a restart loses nothing and each run
 * scans only what it has not scanned:
 *
 *   code-scan         the last block scanned
 *   code-found        how many change transactions were found
 *   code-unexplained  the first change without the owner's execution
 *   code-scan-hash    the hash of the last block scanned (a reorg drops the rest)
 *
 * `code-match` is bound by `code-match-hash`, which the run writes with it;
 * a reorg that replaces that block steps the baseline back
 * {@link REORG_REWIND_BLOCKS}.
 *
 * The run clears all three when the code matches again. Marks move only
 * after a whole scan step has read cleanly; a failed read throws and the
 * next run repeats the step.
 */
export async function placeCodeChange(deps: {
  chainId: number;
  block: bigint;
  marks: PlacementMarks;
  changes: (from: bigint, to: bigint) => Promise<ChangeTx[]>;
  explain: (tx: ChangeTx) => Promise<Explanation>;
  /** The canonical block hash at a height. */
  blockHash: (block: bigint) => Promise<string>;
}): Promise<Placement> {
  const { chainId, block, marks } = deps;
  // The baseline is a bound cursor: a reorg that replaces the block where the
  // code last matched may have moved the change below it, so the baseline
  // steps back and the range is placed again from there. A wider scan can
  // only find more changes, never fewer.
  const baseline = await readBoundCursor(marks, chainId, 'code-match', deps.blockHash);
  if (baseline === null) {
    const detail =
      'The change cannot be placed: no block where the code last matched the anchor is recorded (the code differed when this service first read it), so it alerts only, and the launch check refuses arming in this state. Update the record, or confirm the change by hand.';
    return { kind: 'unplaceable', figures: 'code differs; change not placeable', detail };
  }
  if (baseline.rewound) for (const m of PLACEMENT_MARKS) await marks.remove(chainId, m);
  const matchBlock = baseline.block;
  const matchMark = matchBlock.toString();
  let scanned = BigInt((await marks.get(chainId, 'code-scan')) ?? matchMark);
  let found = Number((await marks.get(chainId, 'code-found')) ?? '0');
  let unexplained = await marks.get(chainId, 'code-unexplained');
  // What the scan found holds only for the chain it read. The last block it
  // scanned is bound by its hash: a reorg at or below it changes that hash,
  // so every explanation and every unexplained change the scan holds is
  // dropped together and the range is placed again from the last match.
  if (scanned > matchBlock) {
    const kept = await marks.get(chainId, 'code-scan-hash');
    if (kept === null || (await deps.blockHash(scanned)).toLowerCase() !== kept.toLowerCase()) {
      for (const m of PLACEMENT_MARKS) await marks.remove(chainId, m);
      scanned = matchBlock;
      found = 0;
      unexplained = null;
    }
  }
  if (unexplained === null && scanned < block) {
    const to = scanned + MAX_SCAN_BLOCKS < block ? scanned + MAX_SCAN_BLOCKS : block;
    const before = await deps.blockHash(to);
    const txs = await deps.changes(scanned + 1n, to);
    // Every change log is judged on its own, even when one transaction
    // carries several (a cut on the Diamond and a beacon step together, or
    // two upgrades of one proxy): the explanation depends on the emitter, the
    // event and the implementation, so one explained change never covers
    // another in the same transaction. The count is of transactions.
    const byChange = new Map<string, ChangeTx>();
    const hashes = new Set<string>();
    for (const t of txs) {
      const hash = t.hash.toLowerCase();
      hashes.add(hash);
      // One entry per log: two upgrades of one proxy in one transaction name
      // different implementations, and each is judged.
      const id = t.logIndex !== undefined ? `${hash}|${t.logIndex}` : `${hash}|${t.emitter.toLowerCase()}|${t.event}|${(t.implementation ?? '').toLowerCase()}`;
      if (!byChange.has(id)) byChange.set(id, t);
    }
    let firstUnexplained: string | null = null;
    for (const t of byChange.values()) {
      const e = await deps.explain(t);
      if (e.kind === 'unexplained' && firstUnexplained === null) firstUnexplained = `${t.hash} (${t.event} on ${t.emitter}, block ${t.block}): ${e.why}`;
    }
    // A reorg while the step read moves nothing: the next run reads it again.
    if ((await deps.blockHash(to)).toLowerCase() !== before.toLowerCase()) {
      return { kind: 'placing', why: `placing the code change: block ${to} was replaced while it was read` };
    }
    found += hashes.size;
    scanned = to;
    await marks.set(chainId, 'code-found', String(found));
    if (firstUnexplained !== null) {
      unexplained = firstUnexplained;
      await marks.set(chainId, 'code-unexplained', firstUnexplained);
    }
    await marks.set(chainId, 'code-scan', scanned.toString());
    await marks.set(chainId, 'code-scan-hash', before);
  }
  if (unexplained !== null) {
    const tx = unexplained.slice(0, 66);
    return { kind: 'unexplained', figures: `code changed, unexplained tx ${tx}`, detail: `Unexplained change: ${unexplained}.`, tx };
  }
  if (scanned < block) return { kind: 'placing', why: `placing the code change: scanned to block ${scanned} of ${block}` };
  if (found === 0) {
    return {
      kind: 'unexplained',
      figures: `code changed after b${matchBlock}, no change tx`,
      detail: `The code differs and no change transaction was found after block ${matchBlock}, when it last matched.`,
    };
  }
  return {
    kind: 'explained',
    figures: `code changed by the recorded owner after b${matchBlock}`,
    detail: `Every change since block ${matchBlock} (${found} transaction${found === 1 ? '' : 's'}) carries the recorded owner's execution. Record update owed: the bundle's anchor must be updated to match.`,
  };
}
