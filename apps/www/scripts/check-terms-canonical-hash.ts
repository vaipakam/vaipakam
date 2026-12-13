/**
 * Guard: every published Terms version's FROZEN source matches its
 * registered fingerprint, and the current one matches the canonical
 * document (#1998, hardened per #2010 round 1).
 *
 * Why this exists
 * ---------------
 * `/terms/v<N>` exists so the connected app's acceptance gate can
 * link a wallet to the EXACT text its on-chain (version, hash) pair
 * pins. Each version's page renders `src/pages/terms/v<N>.md` — a
 * frozen byte-copy of the canonical `docs/Terms/TermsOfService.md`
 * at the commit that published the version — and displays its
 * keccak256 as the version's `canonicalMdKeccak256` fingerprint, the
 * derivation the governance runbook proposes for `publishTos` / `announceTos`.
 *
 * The first cut of this feature transcribed the document into JSX by
 * hand and hashed only the Markdown — and review found the
 * transcription had ALREADY drifted from the canonical text (#2010
 * round 1 P1): the guard was green while the pinned page showed a
 * different document than the one hashed. The page now renders the
 * frozen Markdown itself, and this guard pins the whole chain:
 *
 * 1. For EVERY registry entry: `src/pages/terms/v<N>.md` exists and
 *    keccak256(its bytes) equals the entry's `canonicalMdKeccak256`.
 *    The rendered text IS the frozen file, so this binds what the
 *    reader sees to the fingerprint the page publishes — for old
 *    versions too, which must never change after publication.
 * 2. No orphan `v*.md` exists without a registry entry — a frozen
 *    file the registry does not know is unreachable text waiting to
 *    confuse the next audit.
 * 3. The CURRENT (last) entry's frozen file is byte-identical to
 *    `docs/Terms/TermsOfService.md` — the working tree's canonical
 *    document and the published page cannot diverge while a version
 *    is current. (Older versions' canonical files are superseded in
 *    `docs/` by design; their frozen copies are the record.)
 * 4. Registry versions are positive integers in the on-chain route
 *    domain (`publishTos` / `announceTos` take a uint32, and
 *    `parseTermsVersionSlug` addresses only `v<positive integer>` —
 *    a fractional or out-of-range entry would publish a version the
 *    acceptance gate could never name; #2010 round 2 P2), unique and
 *    strictly ascending, so the "current = last entry" rule the
 *    pages rely on is sound.
 * 5. Each frozen source's OWN header (`**Version:** N` /
 *    `**Effective:** date`) matches its registry entry (#2010 round
 *    2 P1): hashing alone would pass a v2 file whose embedded header
 *    still says "Version 1" — a pinned page identifying itself as a
 *    different version than the one the gate asks the user to
 *    accept.
 * 6. Each frozen archive is a REGULAR file whose working-tree bytes
 *    equal its git-index blob (#2010 rounds 3+5 P2): a symlink, or a
 *    `.gitattributes` filter transforming the checkout, would let
 *    the rendered/hashed/deployed bytes drift from the blob the
 *    base-diff immutability step actually compares.
 *
 * So a Terms edit that forgets the registry, a registry bump that
 * forgets the frozen file, or an edit to a published frozen file all
 * fail `pnpm --filter @vaipakam/www typecheck` — which CI runs for
 * `docs/Terms/` changes too (the workspaces change detector names
 * that path; #2010 round 1 P1) — instead of shipping a page whose
 * published fingerprint no longer covers its own text.
 *
 * What this script deliberately does NOT do: prove a published
 * `v<N>.md` never changes across commits. Both sides of every
 * comparison here live in the same PR-editable tree, so a rewrite
 * that updates the file AND its registered hash together passes all
 * of the above. That immutability is enforced against the PR's BASE
 * by the "Published Terms archives are unchanged from the base" step
 * inside CI's REQUIRED `workspaces` job (#2010 rounds 2–3 P1), which
 * fails any pull request that modifies or deletes a `v<N>.md` that
 * already exists on the base branch.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CURRENT_TERMS_VERSION,
  TERMS_VERSION_METAS,
} from "../src/pages/terms/versions";
import { checkTermsRegistry } from "./termsRegistryCheck";

const here = dirname(fileURLToPath(import.meta.url));
const { failures, notes } = checkTermsRegistry({
  metas: TERMS_VERSION_METAS,
  frozenDir: resolve(here, "../src/pages/terms"),
  canonicalPath: resolve(here, "../../../docs/Terms/TermsOfService.md"),
  gitRoot: resolve(here, "../../.."),
});
for (const n of notes) console.log(`[check-terms-canonical-hash] ${n}`);
const last = TERMS_VERSION_METAS[TERMS_VERSION_METAS.length - 1];
if (last && last.version !== CURRENT_TERMS_VERSION) {
  failures.push(
    `CURRENT_TERMS_VERSION (${CURRENT_TERMS_VERSION}) is not the last registry entry (v${last.version})`,
  );
}
if (failures.length) {
  for (const f of failures)
    console.error(`[check-terms-canonical-hash] FAIL: ${f}`);
  process.exit(1);
}
console.log(
  `[check-terms-canonical-hash] OK — ${TERMS_VERSION_METAS.length} published ` +
    `version(s): every frozen source matches its registered fingerprint, and ` +
    `v${CURRENT_TERMS_VERSION} matches the canonical document byte for byte.`,
);
