/**
 * The Terms registry rules over a sample history (#4305).
 *
 * The served registry restarted at version 1 for the fresh deploys, so it
 * holds one version and no frozen older one. These samples keep the
 * history rules proven: a frozen version 1 beside a current version 2,
 * and each way an edit could break them.
 */
import { strict as assert } from "node:assert";
import {
  cpSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { TermsVersionMeta } from "../src/pages/terms/versions";
import { checkTermsRegistry } from "./termsRegistryCheck";

const fixtures = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "fixtures/terms-history",
);

const SAMPLE: readonly TermsVersionMeta[] = [
  {
    version: 1,
    effective: "2026-01-01",
    canonicalMdKeccak256:
      "0x7cfbd2b6b764c9cc2f7a0265bd132582f34d4f0b372db0d8213e5c39c2375163",
  },
  {
    version: 2,
    effective: "2026-02-01",
    canonicalMdKeccak256:
      "0xd7dd0f0a6834f87769861f881e0d7b7e34778b4c6819ab9e2b8f0a818e67eef7",
  },
];

/** A scratch copy of the samples, so a case can change one file. */
function scratch(): { dir: string; canonical: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "terms-history-"));
  const dir = join(root, "terms");
  cpSync(fixtures, dir, { recursive: true });
  const canonical = join(root, "canonical.md");
  cpSync(join(dir, "canonical.md"), canonical);
  rmSync(join(dir, "canonical.md"));
  return {
    dir,
    canonical,
    done: () => rmSync(root, { recursive: true, force: true }),
  };
}

function run(
  metas: readonly TermsVersionMeta[],
  dir: string,
  canonical: string,
) {
  return checkTermsRegistry({ metas, frozenDir: dir, canonicalPath: canonical })
    .failures;
}

test("a frozen version and a current one pass", () => {
  const s = scratch();
  try {
    assert.deepEqual(run(SAMPLE, s.dir, s.canonical), []);
  } finally {
    s.done();
  }
});

test("an edit to the frozen older version is refused", () => {
  const s = scratch();
  try {
    appendFileSync(join(s.dir, "v1.md"), "An added line.\n");
    const failures = run(SAMPLE, s.dir, s.canonical);
    assert.equal(failures.length, 1);
    assert.match(failures[0]!, /v1 is a PUBLISHED version/);
  } finally {
    s.done();
  }
});

test("a changed canonical text without a new version is refused", () => {
  const s = scratch();
  try {
    appendFileSync(s.canonical, "An added line.\n");
    const failures = run(SAMPLE, s.dir, s.canonical);
    assert.equal(failures.length, 1);
    assert.match(failures[0]!, /not byte-identical to the current/);
  } finally {
    s.done();
  }
});

test("a frozen file with no registry entry is refused", () => {
  const s = scratch();
  try {
    const failures = run(SAMPLE.slice(0, 1), s.dir, s.canonical);
    assert.ok(
      failures.some((f) =>
        /v2\.md exists .* but has no versions\.ts entry/.test(f),
      ),
    );
  } finally {
    s.done();
  }
});

test("a draft beside the frozen files is refused", () => {
  const s = scratch();
  try {
    writeFileSync(join(s.dir, "v3-draft.md"), "# Draft\n");
    const failures = run(SAMPLE, s.dir, s.canonical);
    assert.ok(
      failures.some((f) =>
        /v3-draft\.md .* not a canonical v<N>\.md archive name/.test(f),
      ),
    );
  } finally {
    s.done();
  }
});

test("versions out of order are refused", () => {
  const s = scratch();
  try {
    const failures = run([SAMPLE[1]!, SAMPLE[0]!], s.dir, s.canonical);
    assert.ok(failures.some((f) => /strictly ascending/.test(f)));
  } finally {
    s.done();
  }
});

test("a header naming another version is refused", () => {
  const s = scratch();
  try {
    const wrongDate = [SAMPLE[0]!, { ...SAMPLE[1]!, effective: "2026-03-01" }];
    const failures = run(wrongDate, s.dir, s.canonical);
    assert.ok(failures.some((f) => /must state 2026-03-01/.test(f)));
  } finally {
    s.done();
  }
});

test("an empty registry is refused", () => {
  const s = scratch();
  try {
    assert.deepEqual(run([], s.dir, s.canonical), [
      "the registry is empty: at least one version must be published",
    ]);
  } finally {
    s.done();
  }
});
