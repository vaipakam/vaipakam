/**
 * The activity-refs SURFACE — which compiled events carry a loanId/offerId
 * reference, under which ABI input names, and which pairs are deliberately
 * not scoped (each with a reason).
 *
 * ONE derivation, shared by the two enforcement halves (round-69 redesign):
 *
 *   - `scripts/check-activity-refs-coverage.mjs` — the data-integrity gate:
 *     barrel/ABI structure, allowlist hygiene. Pure data; runs in `typecheck`.
 *   - `test/activityRefsCoverage.test.ts` — the behavioral gate: EXECUTES the
 *     real `pluckActivityRefs` over this surface with synthesized args and
 *     asserts every non-allowlisted pair actually resolves. Runs in `vitest`.
 *
 * The split replaced ~5,000 lines of TypeScript-AST inference that tried to
 * prove statically what the mapper and the ledger do. That design could not
 * converge: for any finite set of recognized syntax shapes there is another
 * JavaScript construct that defeats it, and 40+ review rounds kept finding
 * them, one shape at a time. Executing the real code answers the same
 * questions by observation — a getter runs, an alias resolves, a spread
 * spreads — so there is no shape catalogue left to evade.
 *
 * Everything in here is DECIDABLE: reading JSON ABIs, resolving the barrel's
 * spread list, and matching input-name shapes. No TypeScript parsing.
 *
 * Fatal structural problems (an unresolvable barrel, an unreadable member, an
 * allowlist entry with no reason) THROW with the full report text — the
 * checker prints and exits 1, the test suite fails with the same message.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, '..', '..', '..', '..');
const ABI_DIR = join(REPO_ROOT, 'packages', 'contracts', 'src', 'abis');

/**
 * THE POLICY lives in `packages/lib/src/activityRefsPolicy.json` (#1794) and is read here
 * and by the runtime (`packages/lib/src/activityRefs.ts`) from that one file, so the rule
 * this guardrail checks and the rule the indexer runs cannot drift apart.
 * Until #1794 the guardrail held the policy and the indexer held a separate
 * hand-written `case` per event; the 60 `TODO(#1794)` entries that used to
 * sit here were the distance between the two.
 */
const POLICY_PATH = join(REPO_ROOT, 'packages', 'lib', 'src', 'activityRefsPolicy.json');
const POLICY = JSON.parse(readFileSync(POLICY_PATH, 'utf8'));

/**
 * Pairs deliberately NOT reference-scoped: `'<Event>.<field>'` → the reason.
 *
 * Only companion payloads belong here: an event whose primary event in the
 * same transaction already carries the reference, so scoping both would put
 * one action on the timeline twice. "Not something a user reads" is NOT a
 * reason to exempt — the column says which loan an event concerns, and what a
 * screen shows is decided on `kind` by its consumer.
 *
 * Each entry also records the ABI inputs it was granted against
 * (`NOT_SCOPED_ALIASES`, #1807): when the event's reference inputs change,
 * the reason may no longer describe them, so `exemptionAliasDrift` reports
 * the entry until someone restates it.
 */
export const DELIBERATELY_NOT_SCOPED = Object.fromEntries(
  Object.entries(POLICY.notScoped).map(([k, v]) => [k, v?.why]),
);
/** `'<Event>.<field>'` → the ABI input paths the exemption was granted for. */
export const NOT_SCOPED_ALIASES = Object.fromEntries(
  Object.entries(POLICY.notScoped).map(([k, v]) => [k, v?.aliases]),
);

export const REF_FIELDS = ['loanId', 'offerId'];

/**
 * Which ABI input names populate each reference COLUMN — DERIVED by shape, not
 * enumerated (Codex rounds 2 and 3).
 *
 * Round 2 established the scope was wrong: keying the enforced set on inputs
 * named exactly `loanId` / `offerId` made it an ABI naming coincidence rather
 * than a statement about what the ledger references. `OfferMatched` populates
 * `offer_id` from `args.lenderOfferId` and has no input called `offerId`, so
 * that mapping was never enforced; `LoanRefinanced` carries `oldLoanId` /
 * `newLoanId` and no exact `loanId`, so a whole event sat outside the guardrail.
 *
 * The round-2 fix was a hand-written six-name table, and round 3 found the
 * second batch of names missing from it — `loanIdA/B/C` on
 * `InternalMatchExecuted` (a live, deliberate mapping that was unguarded),
 * `originalLoanId` / `newOfferId` on both offset events, plus `saleOfferId`,
 * `sliceOfferId`, `counterpartyOfferId`. That is the same defect as round 2 with
 * a shorter list: an enumerated allowlist of reference names cannot be complete
 * by construction, so its completeness is exactly as unverified as the naming
 * assumption it replaced.
 *
 * So membership is derived from the input NAME SHAPE instead: an optional
 * qualifier, the column name, and an optional leg suffix. `oldLoanId`,
 * `originalLoanId`, `loanIdA` and `newOfferId` all resolve; a new event naming a
 * reference in any of these ways enters scope automatically. The failure mode
 * inverts — instead of silent under-coverage, a new name shows up as a visible
 * gap someone must map or allowlist with a reason.
 *
 * What this does NOT catch, stated because it is now the boundary worth
 * reviewing: a reference named without the column in it at all (`positionId`,
 * `matchRef`). No derivation from names can, and the same is true of a table. If
 * one appears, it needs an explicit entry in `REF_EXTRA_ALIASES` below — the
 * escape hatch exists so an unnameable case is recorded rather than invisible.
 *
 * Several ids may target one column (`loanIdA/B/C` → `loan_id`; the offset
 * events' original loan and new offer). Policy: the event CARRIES the column if
 * it has any alias, and the mapping must derive from one of them, with the
 * choice of leg documented at the mapping — `chainIndexer.ts` already does this
 * for leg A.
 */
export const REF_SHAPE = {
  // Any UPPERCASE leg letter or digits — not just A-C (Codex round-13 P2). The
  // three-way match happens to use A/B/C today, and baking that in meant a
  // fourth leg (`loanIdD`) matched neither the shape nor the empty escape list,
  // so it could be filed NULL with no mapping and no exemption. An enumerated
  // range inside a derivation is the same mistake as the enumerated alias table
  // this shape rule replaced, just smaller.
  //
  // Uppercase deliberately: `loanIds` (a plural, i.e. an array) is not a single
  // reference and must not be treated as one.
  // The column name matches either case (`loanId`, `oldLoanId`), but the leg
  // suffix must be UPPERCASE so a plural like `loanIds` — an array, not a single
  // reference — is not treated as one.
  //
  // The suffix is a WHOLE identifier tail, not one letter (Codex round-24 P2).
  // `loanIdPrimary` and `offerIdReplacement` are ordinary ABI names, and the
  // one-uppercase-or-digits form matched neither them nor the empty escape list,
  // so an event whose only reference was named that way sat outside coverage
  // with no mapping and no exemption — the same enumerated-range mistake round
  // 13 fixed, one character wider.
  //
  // The tail follows an optional NUMERIC leg as well (Codex round-25 P2). Round
  // 24 widened the uppercase branch to a whole tail but left the digits branch
  // as an alternative that ended at the last digit, so `loanId2Primary` and
  // `offerId2Replacement` — ordinary names combining both legs — matched
  // neither. Same enumerated-shape mistake a third time: the two legs are
  // independent and optional, not a choice between them.
  //
  // The tail must still START uppercase, which is the whole reason a PLURAL is
  // excluded: `loanIds` continues after `loanId` in lower case, so it is an
  // array rather than a single reference and must not be treated as one.
  // The patterns themselves are in the policy file, shared with the runtime.
  loanId: new RegExp(POLICY.refShape.loanId),
  offerId: new RegExp(POLICY.refShape.offerId),
};

/**
 * Escape hatch for a reference whose ABI name does not contain its column name,
 * so the shape rules above cannot see it. Empty today — every reference in the
 * compiled bundle is shape-derivable. Add here with a reason rather than
 * widening the regexes, which would start matching unrelated inputs.
 */
export const REF_EXTRA_ALIASES = POLICY.extraAliases;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * For a MAPPED event/field with MORE THAN ONE candidate alias, the alias the
 * mapping is REQUIRED to read (Codex round-72 P2). Accepting any candidate
 * proves only that some alias reached the column; which one is a per-event
 * policy decision with its own rationale, and silently switching to the other
 * candidate (e.g. `OfferMatched` → borrowerOfferId) passes the any-alias test
 * while the intended history view loses its rows. Keyed '<Event>.<field>' →
 * the ABI input path the mapping must read. Only mapped multi-alias pairs
 * belong here — the coverage suite fails a mapped multi-alias pair with no
 * entry, and fails an entry whose pair is no longer carried, no longer
 * multi-alias, or no longer mapped.
 */
export const INTENDED_REFERENCE_ALIAS = Object.fromEntries(
  Object.entries(POLICY.intendedAlias).map(([k, v]) => [k, v?.path]),
);

/** Does this ABI input name populate `field`? */
export const isAliasOf = (field, name) =>
  typeof name === 'string' &&
  (REF_SHAPE[field].test(name) || REF_EXTRA_ALIASES[field].includes(name));


/**
 * Derive the surface. Returns:
 *   carries        eventName -> Set<field>                      (loanId/offerId)
 *   aliasNames     eventName -> Map<field, Set<ABI input path>> (what can populate it)
 *   eventInputs    eventName -> signature string                (overload detection)
 *   argShapes      eventName -> Map<signature, [{path, type}]>  (for args synthesis;
 *                  one layout per DISTINCT signature, so every overload is present)
 *   arrayOnlyRefs  '<Event>.<field>' -> path                    (array-only references)
 *   abiConflicts   [{kind, event, message}]                     (ABI-side problems)
 *
 * Throws on structural problems that make the derivation itself untrustworthy.
 */
export function deriveActivityRefsSurface() {
  /**
   * The barrel, with comments stripped (Codex round-4 P2): a member disabled by
   * commenting it out — `// ...OfferMatchFacetABI`, the natural way to remove
   * one — must not read as live. Line comments are cut only where `//` is not
   * part of `://`, so a URL inside a string survives.
   */
  const barrelSrc = readFileSync(join(ABI_DIR, 'index.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  /**
   * UX3-008 — `DIAMOND_ABI` is the de-duplicated union `../diamondAbi.json`,
   * built at export time from `scripts/diamond-facets.json` and pinned fresh
   * by `pnpm --filter @vaipakam/contracts test`. That file IS what EVENT_ABI
   * decodes, so coverage reads it directly — there is no member list left to
   * resolve, and so no member that could silently drop out of coverage.
   *
   * The barrel (or the one module it re-exports it from) must still say so in
   * the one shape this can read: an import of
   * `../diamondAbi.json` and `export const DIAMOND_ABI = <that import>;`.
   * Anything else — the spread array coming back, an extra entry appended, a
   * different file — fails here rather than letting events into the decoded
   * set that coverage cannot see.
   */
  // #4443 — the barrel may re-export it from a sibling module (so a bundle
  // that splits by page loads the union only with the code that reads it).
  // Follow exactly one such re-export and apply the same check there.
  const reExport = barrelSrc.match(/export\s*\{[^}]*\bDIAMOND_ABI\b[^}]*\}\s*from\s*['"]\.\/([A-Za-z0-9_-]+)['"]/);
  const unionSrc = reExport
    ? readFileSync(join(ABI_DIR, `${reExport[1]}.ts`), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1')
    : barrelSrc;
  const unionImport = unionSrc.match(
    /import\s+([A-Za-z0-9_]+)\s+from\s+['"]\.\.\/diamondAbi\.json['"]/,
  );
  const assigned = unionSrc.match(/export const DIAMOND_ABI\s*=\s*([^;\n]+);/);
  if (!unionImport || !assigned || assigned[1].trim() !== unionImport[1]) {
    throw new Error(
      '[activity-refs surface] could not locate DIAMOND_ABI as the diamondAbi.json union in the abis barrel.\n' +
        'If it was restructured, update this derivation — do not delete the check.',
    );
  }
  const memberFiles = ['../diamondAbi.json'];

  /** eventName -> Set<field> */
  const carries = new Map();
  /** eventName -> Map<field, Set<ABI input name that can populate it>> */
  const aliasNames = new Map();
  /**
   * eventName -> Set<every decoded argument path the event has.
   *
   * Not just the reference-shaped ones: this is what lets a mapping reading an
   * argument the event NO LONGER HAS be reported (Codex round-7 P2), rather than
   * skipped because the event dropped out of the reference-carrying set entirely.
   */
  const eventInputs = new Map();
  /** ABI-side problems: overloaded signatures, reference names that aren't numeric. */
  const abiConflicts = [];
  /** '<Event>.<field>' -> path, where the only reference is an ARRAY of ids. */
  const arrayOnlyRefs = new Map();
  /** eventName -> [{path, type}] — every dotted leaf path with its ABI type. */
  const argShapes = new Map();
  for (const file of memberFiles) {
    // An UNREADABLE member is reported, never skipped (Codex round-40 P2). This
    // `continue` recreated per-member exactly the vacuity the surrounding
    // validation exists to prevent: a BOM-prefixed JSON carrying a new
    // `uint256 loanId` event makes `JSON.parse` throw, the file drops out
    // silently, and the run stays green at the usual tally while that event
    // never had to be mapped or exempted. TypeScript imports the same file
    // happily, so nothing else notices either.
    //
    // The same argument as round 23's empty-default and round 26's decoy insert:
    // an empty result from a validator is not a pass.
    let parsed;
    try {
      parsed = JSON.parse(readFileSync(join(ABI_DIR, file), 'utf8'));
    } catch (e) {
      abiConflicts.push({
        kind: 'unreadable-member',
        event: file,
        message:
          `${file} — could not be read as JSON (${e.message}), so this script cannot ` +
          'tell whether it carries reference-bearing events. An unreadable member is ' +
          'not an empty one: fix the file, or remove it from the barrel.',
      });
      continue;
    }
    const items = Array.isArray(parsed) ? parsed : parsed.abi;
    if (!Array.isArray(items)) {
      abiConflicts.push({
        kind: 'unreadable-member',
        event: file,
        message:
          `${file} — parsed, but neither an ABI array nor an object with an \`abi\` array, ` +
          'so its events are invisible to this check. Fix the shape, or remove it from ' +
          'the barrel.',
      });
      continue;
    }
    for (const item of items) {
      if (item?.type !== 'event' || !Array.isArray(item.inputs)) continue;
      // Tuple components too, carrying the decoded ACCESS PATH (Codex round-6 P2).
      // Collecting only top-level input names left references nested in a struct
      // outside coverage entirely — and one is live in the current ABI:
      // `OfferCreatedDetails` carries `fields.refinanceTargetLoanId`, so the event
      // was enforced for its top-level `offerId` and never asked about the loan.
      // The path is what the mapping check needs, since the indexer would read it
      // as `args.fields.refinanceTargetLoanId`.
      const names = [];
      /** path -> ABI type, so a reference can be required to be numeric. */
      const typeOf = new Map();
      // Kept SEPARATE from `typeOf` (Codex round-54 P2) — that map is read by the
      // numeric-shape checks below, which ask what a field decodes to, not where
      // it decodes from. Only the overload signature wants the layout.
      const indexedOf = new Map();
      /** field -> path, for PLURAL reference arrays (`uint256[] loanIds`). */
      const arrayRefs = new Map();
      /**
       * Could anything under here be a loanId/offerId reference?
       *
       * Both unsupported-shape reports below are about references this checker
       * cannot SEE. A tuple of amounts or addresses hides nothing from coverage,
       * so reporting it would be noise that trains the reader to ignore the
       * message — the live ABI has one such case (`PrepayListingUpdated.feeLegs`,
       * a `tuple[]` of recipient/startAmount/endAmount) and it is not a gap.
       */
      // PLURAL names count here too (Codex round-21 P2). `isAliasOf` deliberately
      // excludes `loanIds` so an array never looks like a single mappable id — but
      // this predicate is asking a different question: does the shape HIDE a
      // reference this checker then cannot see? A `tuple[] items` whose component
      // is `uint256[] loanIds` answered no, so the tuple-array branch declined to
      // report and the event sat outside coverage entirely. `collect` already
      // recognises the plural form; the two must agree or the exclusion leaks from
      // "not directly mappable" into "not there".
      const isPluralRef = (name) =>
        !!name && REF_FIELDS.some((f) => REF_SHAPE[f].test(`${name}`.replace(/s$/, '')));
      const hidesReference = (inputs) =>
        (inputs ?? []).some(
          (c) =>
            REF_FIELDS.some((f) => isAliasOf(f, c?.name)) ||
            (/\]$/.test(c?.type ?? '') && isPluralRef(c?.name)) ||
            (Array.isArray(c?.components) && hidesReference(c.components)),
        );
      const collect = (inputs, prefix) => {
        for (const i of inputs ?? []) {
          if (!i?.name) {
            // An UNNAMED input carrying named components is reported, not skipped
            // (Codex round-17 P2). Skipping it dropped every reference underneath
            // — a `uint256 loanId` inside an unnamed tuple left the event in the
            // decoded set and outside coverage, with the tally unchanged. There is
            // no access path this checker can name for it (the indexer would have
            // to read it positionally), so the honest answer is that this shape is
            // unsupported rather than that the event carries nothing.
            if (Array.isArray(i?.components) && hidesReference(i.components)) {
              abiConflicts.push({
                kind: 'unnamed-tuple',
                event: item.name,
                message: `${item.name} — an unnamed input carries named components (${i.components
                  .filter((c) => c?.name)
                  .map((c) => c.name)
                  .join(', ')}); this checker cannot name an access path for them, so any reference inside would silently leave coverage`,
              });
            }
            continue;
          }
          const path = prefix ? `${prefix}.${i.name}` : i.name;
          // A PLURAL reference array carries references this checker cannot map,
          // which is not the same as carrying none (Codex round-19 P2). The shape
          // regexes deliberately exclude `loanIds` so an array never looks like a
          // single mappable id — but excluding it from the derivation entirely let
          // an event whose ONLY loan reference is `uint256[] loanIds` sit outside
          // coverage with no mapping and no exemption. Reported, for the same
          // reason as the tuple array: one activity row has one `loan_id`, so
          // which element it should carry is a decision, not a lookup.
          if (/\]$/.test(i.type ?? '')) {
            for (const f of REF_FIELDS) {
              if (!REF_SHAPE[f].test(`${i.name}`.replace(/s$/, ''))) continue;
              // ...and its ELEMENTS must be ids (Codex round-32 P2). A
              // `bytes32[] loanIds` cannot populate the numeric `loan_id` column
              // any more than a scalar `bytes32 loanId` can, and that one is an
              // unconditional conflict — so routing it to the allowlistable array
              // path let a field exemption make it disappear. The array path is
              // for arrays of IDS; the wrong element type is the same defect as
              // the scalar, reported the same way.
              if (!/^u?int(\d+)?\[\d*\]$/.test(i.type ?? '')) {
                abiConflicts.push({
                  kind: 'nonNumericReference',
                  event: item.name,
                  message: `${item.name}.${path} — named like a ${f} reference array but typed '${i.type}', whose elements cannot be read as ids`,
                });
                continue;
              }
              arrayRefs.set(f, path);
            }
          }
          names.push(path);
          typeOf.set(path, i.type ?? '');
          indexedOf.set(path, i.indexed === true);
          if (Array.isArray(i.components)) {
            // An ARRAY of tuples is not reachable by a dotted path (Codex round-18
            // P2): viem decodes `args.items` as an array, so `args.items.loanId`
            // is `undefined` and `Number(undefined)` is `NaN` — a mapping that
            // looked valid to this checker and persisted garbage at runtime.
            // Reported as unsupported rather than descended, since validating an
            // indexed access is a different question from validating a path.
            if (/\]$/.test(i.type ?? '')) {
              if (hidesReference(i.components)) {
                abiConflicts.push({
                  kind: 'tuple-array',
                  event: item.name,
                  message: `${item.name} — \`${path}\` is an ARRAY of tuples (${i.type}); its components (${i.components
                    .filter((c) => c?.name)
                    .map((c) => c.name)
                    .join(', ')}) are not reachable by a property path, so a reference inside cannot be mapped or seen by this check`,
                });
              }
            } else if (i.indexed) {
              // An INDEXED tuple is a HASH on the wire (Codex round-22 P2). The
              // topic carries `keccak(abi.encode(tuple))`, so viem hands the mapper
              // a hex string, not a component object — `args.fields.loanId` reads a
              // property off a string and `Number(undefined)` is NaN. The dotted
              // path this walk would derive is syntactically fine and semantically
              // impossible, which is the shape most worth refusing.
              if (hidesReference(i.components)) {
                abiConflicts.push({
                  kind: 'indexed-tuple',
                  event: item.name,
                  message: `${item.name} — \`${path}\` is an INDEXED tuple, so the log carries only its hash and viem decodes it as a hex string; a reference inside (${i.components
                    .filter((c) => c?.name)
                    .map((c) => c.name)
                    .join(', ')}) cannot be read by any property path`,
                });
              }
            } else if (i.components.some((c) => !c?.name)) {
              // MIXED named and unnamed components (Codex round-22 P2). viem
              // decodes a tuple with any unnamed member as an ARRAY, so the whole
              // tuple loses its property access — `args.fields.loanId` is
              // `undefined` even though `loanId` is right there and named. Skipping
              // just the unnamed child, as this walk used to, recorded
              // `fields.loanId` as a valid path and accepted a mapping that
              // persists NaN.
              if (hidesReference(i.components)) {
                abiConflicts.push({
                  kind: 'mixed-tuple',
                  event: item.name,
                  message: `${item.name} — \`${path}\` mixes named and unnamed components, so viem decodes the whole tuple as an ARRAY and no dotted path into it resolves; name every component, or map it positionally outside this checker`,
                });
              }
            } else {
              collect(i.components, path);
            }
          }
        }
      };
      // MIXED named and unnamed at the TOP LEVEL, same rule as inside a tuple
      // (Codex round-23 P2). viem decodes an argument list containing any unnamed
      // member as an ARRAY, so the whole bag loses property access and
      // `args.loanId` is `undefined` even though `loanId` is named — the accepted
      // mapping then stores NaN. Round 22 closed this for tuple components and
      // left the top level open, which is the same shape one nesting level out.
      if ((item.inputs ?? []).some((i) => !i?.name) && hidesReference(item.inputs)) {
        abiConflicts.push({
          kind: 'mixed-inputs',
          event: item.name,
          message: `${item.name} — the event mixes named and unnamed top-level inputs, so viem decodes the whole argument bag as an ARRAY and no \`args.<name>\` path resolves; name every input, or map it positionally outside this checker`,
        });
      }
      collect(item.inputs, '');

      // An overloaded event name is two different argument bags reaching ONE case
      // (Codex round-8 P2). `decodeEventLog` can produce either, so a mapper keyed
      // on the name cannot be right for both unless they agree. Rejected rather
      // than silently collapsed to whichever signature was parsed last.
      // Compared by NAME AND TYPE (Codex round-32 P2). A name-only comparison
      // called two overloads identical when they reuse the names and change the
      // types — `SyntheticOverload(uint256 loanId)` beside
      // `SyntheticOverload(uint256[] loanId)` — so a scalar `Number(args.loanId)`
      // mapping read as covering both while the second hands the mapper an array.
      // What makes a name-keyed mapper safe is that the bag is the SAME bag, and
      // the names alone do not establish that.
      // ...and by INDEXED LAYOUT (Codex round-54 P2). Name and type alone call two
      // definitions identical when they disagree only on where a field lives, and
      // that disagreement is exactly what breaks decoding: `indexed` moves a value
      // out of the data blob into a topic, so the two carry the SAME canonical
      // topic-0 (`LoanSettled(uint256)`) while laying the log out differently. The
      // runtime `EVENT_ABI` dedupes them, keeps whichever it saw first, and every
      // log emitted under the other layout fails to decode and is dropped — with
      // no mapping error, because the mapper is never reached.
      //
      // A dropped log is invisible to every count in this script, which is the
      // property that makes it worth refusing rather than tolerating.
      // ORDERED, not sorted (Codex round-56 P2). Sorting made the signature a bag
      // and erased argument POSITION — so swapping two same-typed indexed inputs
      // (`SwapAdapterAttempted`'s `loanId` and `adapterIdx`, both indexed uint256)
      // compared equal. Those definitions share a topic signature but assign
      // different meanings to topics 1 and 2, so whichever layout `EVENT_ABI`
      // keeps decodes the other facet's logs with the fields transposed — a
      // reference read from the wrong topic, silently, with no decode error.
      //
      // Order is part of the ABI. Comparing a sorted bag was comparing something
      // weaker than the thing that has to match.
      // ...and the `anonymous` flag (Codex round-59 P2): an anonymous event has
      // no topic-0, so two definitions differing only in that flag have
      // different wire layouts while their input lists compare identical —
      // whichever one EVENT_ABI keeps, the other form's logs fail to decode and
      // are dropped.
      const signature =
        (item.anonymous === true ? 'anonymous|' : '') +
        names
          .map((n) => `${n}:${typeOf.get(n) ?? '?'}${indexedOf.get(n) ? ':indexed' : ''}`)
          .join(',');
      const priorSig = eventInputs.get(item.name);
      if (priorSig !== undefined && priorSig !== signature) {
        abiConflicts.push({
          kind: 'overload',
          event: item.name,
          message: `${item.name} — two ABI definitions that disagree on their argument bag or on which fields are \`indexed\` (${priorSig} vs ${signature}); a name-keyed mapper cannot be correct for both, and an indexed-only difference additionally makes one of the two layouts undecodable at runtime`,
        });
      }
      eventInputs.set(item.name, signature);

      // Leaf argument shapes, for callers that SYNTHESIZE a decoded-args bag
      // and EXECUTE the real mapper against it (the round-69 redesign): every
      // dotted path with its ABI type. Tuple parents are recorded by `collect`
      // too but carry type 'tuple'; synthesis skips them — the leaves create
      // the nesting. Keyed per SIGNATURE, not per name (Codex round-71 P2):
      // a name-keyed map kept only the last-parsed overload's layout, so an
      // overloaded event's OTHER layout was never synthesized and a mapping
      // reading a field unique to it went unexecuted. The same event repeated
      // across member ABI files with the same signature dedupes here.
      let layouts = argShapes.get(item.name);
      if (!layouts) {
        layouts = new Map();
        argShapes.set(item.name, layouts);
      }
      layouts.set(
        signature,
        names.map((n) => ({ path: n, type: typeOf.get(n) ?? '' })),
      );
      for (const field of REF_FIELDS) {
        // Shape-matching applies to the LAST path segment: `fields.newLoanId` is a
        // loan reference for the same reason `newLoanId` is.
        const aliases = names.filter((n) => isAliasOf(field, n.split('.').pop()));
        // A reference must also DECODE as a number (Codex round-8 P2). The accepted
        // mapping shape is `Number(args.x as bigint)`, so a reference-shaped name
        // typed `bytes32` or `address` would hand viem a hex string and persist an
        // imprecise or out-of-range value. Name shape says "this is meant to be a
        // reference"; the type says "and it can actually be read as one".
        const numeric = aliases.filter((a) => /^u?int(\d+)?$/.test(typeOf.get(a) ?? ''));
        // An ARRAY is classified before this, not as a broken scalar (Codex
        // round-31 P2). A reference-shaped collection name — `uint256[]
        // loanIdList` — matches the shape rules, so it landed here as
        // "typed 'uint256[]', which Number(args…) cannot read", AND was picked up
        // by the array logic as an array-only reference. The array path is
        // allowlistable; this one is not, so the documented exemption could never
        // make `typecheck` pass. Two reports for one input, one of them a dead end.
        //
        // The array report is the RIGHT one: which element a single `loan_id`
        // should carry is a decision, not a lookup. This conflict is for a scalar
        // that cannot decode, which an array is not.
        // ...and only a NUMERIC-element array is exempt (Codex round-32 P2).
        // Round 31 excluded every type ending in `]`, which swept in `bytes32[]`
        // — elements that cannot populate the numeric `loan_id` column any more
        // than a scalar `bytes32` can, and that one is correctly an unconditional
        // conflict. The array path is the right home for arrays of IDS; an array
        // of the wrong element type is the same defect as the scalar, not a
        // different one.
        const numericArray = (t) => /^u?int(\d+)?\[\d*\]$/.test(t ?? '');
        const nonNumeric = aliases.filter(
          (a) => !numeric.includes(a) && !numericArray(typeOf.get(a)),
        );
        for (const a of nonNumeric) {
          abiConflicts.push({
            kind: 'nonNumericReference',
            event: item.name,
            message: `${item.name}.${a} — named like a ${field} reference but typed '${typeOf.get(a)}', which the Number(args…) mapping shape cannot read as an id`,
          });
        }
        if (numeric.length === 0) continue;
        if (!carries.has(item.name)) carries.set(item.name, new Set());
        carries.get(item.name).add(field);
        // Kept per event+field for the mapping check below, which must confirm the
        // returned expression reads one of THESE inputs (Codex round-3 P2).
        if (!aliasNames.has(item.name)) aliasNames.set(item.name, new Map());
        aliasNames.get(item.name).set(field, new Set(numeric));
      }
      // A PLURAL reference array carries references this checker cannot map, which
      // is not the same as carrying none (Codex round-19 P2). The shape regexes
      // deliberately exclude `loanIds` so an array never looks like a single
      // mappable id — but excluding it from the derivation entirely let an event
      // whose ONLY loan reference is `uint256[] loanIds` sit outside coverage with
      // no mapping and no exemption.
      //
      // Round 19 reported it as an unsupported ABI shape and told the author to
      // "allowlist the event with a reason" — advice the script could not honour
      // (Codex round-20 P2). An unsupported-shape report is unconditional, so no
      // entry suppressed it; and because the event never entered `carries`, the
      // entry the message asked for reported itself STALE. The only exit from the
      // failure was the one the message told the reader not to take.
      //
      // So the array field enters `carries` like any other reference and runs
      // through the ordinary gap machinery: an allowlist entry resolves it, and
      // stops reporting stale the day the ABI drops the array. Only when the field
      // has no scalar reference on the same event — with one, the scalar is what a
      // mapping should read and the array is not a gap.
      for (const [field, path] of arrayRefs) {
        if (carries.get(item.name)?.has(field)) continue;
        if (!carries.has(item.name)) carries.set(item.name, new Set());
        carries.get(item.name).add(field);
        arrayOnlyRefs.set(`${item.name}.${field}`, path);
      }
    }
  }

  // Every policy entry must state a reason (Codex round-12 P2) and be keyed
  // '<Event>.<field>' (rounds 1 + 20): an event-wide key follows the event
  // through an ABI rename and silently exempts whatever reference it carries
  // next, while its stated reason still describes the old one. An exemption
  // must also name the inputs it was granted for (#1807), and a choice the
  // input it chooses.
  {
    const problems = [];
    const keyOk = (key) => {
      const dot = key.indexOf('.');
      return dot !== -1 && REF_FIELDS.includes(key.slice(dot + 1));
    };
    for (const [key, v] of Object.entries(POLICY.notScoped ?? {})) {
      if (!keyOk(key)) problems.push(`notScoped ${key} — key must be '<Event>.<${REF_FIELDS.join('|')}>'`);
      if (typeof v?.why !== 'string' || v.why.trim() === '')
        problems.push(`notScoped ${key} — no stated reason`);
      if (!Array.isArray(v?.aliases) || v.aliases.length === 0 || v.aliases.some((a) => typeof a !== 'string' || !a))
        problems.push(`notScoped ${key} — must list the ABI input path(s) it was granted for`);
    }
    for (const [key, v] of Object.entries(POLICY.intendedAlias ?? {})) {
      if (!keyOk(key)) problems.push(`intendedAlias ${key} — key must be '<Event>.<${REF_FIELDS.join('|')}>'`);
      if (typeof v?.path !== 'string' || v.path === '') problems.push(`intendedAlias ${key} — no input path`);
      if (typeof v?.why !== 'string' || v.why.trim() === '')
        problems.push(`intendedAlias ${key} — no stated reason`);
    }
    if (problems.length) {
      throw new Error(
        '[activity-refs surface] malformed entries in packages/lib/src/activityRefsPolicy.json:\n' +
          problems.map((p) => `    ${p}`).join('\n') +
          '\n  An exemption or choice without its reason is an undocumented gap.',
      );
    }
  }

  return { carries, aliasNames, eventInputs, argShapes, arrayOnlyRefs, abiConflicts };
}

/**
 * #1807 — an exemption is bound to the reference inputs it was granted for.
 * Returns one message per entry whose live inputs differ from the recorded
 * ones: the event still carries the column, so the entry looks live, but its
 * reason was written about inputs the event no longer has (or no longer only
 * has). A human restates the reason against what the event carries now.
 */
export function exemptionAliasDrift(surface) {
  const out = [];
  for (const [key, recorded] of Object.entries(NOT_SCOPED_ALIASES)) {
    const [event, field] = key.split('.');
    if (!surface.carries.get(event)?.has(field)) continue; // dead entry: reported elsewhere
    const live = new Set(surface.aliasNames.get(event)?.get(field) ?? []);
    const arrayPath = surface.arrayOnlyRefs.get(key);
    if (arrayPath) live.add(arrayPath);
    const a = [...live].sort();
    const b = [...new Set(recorded)].sort();
    if (a.join('\u0000') !== b.join('\u0000')) {
      out.push(
        `${key} — granted for [${b.join(', ')}] but the event now carries [${a.join(', ')}]; ` +
          'restate the reason against what it carries now (or map it) and update `aliases`',
      );
    }
  }
  return out;
}
