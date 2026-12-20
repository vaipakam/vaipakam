#!/usr/bin/env tsx
/**
 * Translate the user guides (`packages/user-guide/content/userguide/
 * <Basic|Advanced>.<locale>.md`) where the English edition changed.
 *
 * A guide is cut into SEGMENTS at its anchor markers
 * (`<a id="..."></a>` on a line of its own): the text before the first
 * anchor, then each anchor up to the next one. A segment is retranslated
 * for a language when
 *
 *   - the language's edition has no segment with that anchor, or
 *   - the English segment differs from the English the last complete run
 *     translated (read from git, by the blob id kept in
 *     `packages/user-guide/translation-source.json`).
 *
 * Every other segment of a translation is kept as it is, and a segment
 * whose anchor left the English edition is dropped, so the translation
 * follows the English order. With no record yet, only missing segments
 * are translated, and the run writes the first record.
 *
 * Each reply must keep its segment's structure: the same anchors, the
 * same HTML comments (statements and summary markers), the same link
 * targets and the same heading levels, and must read as a clean guide
 * section. A reply that does not is refused, that language's edition is
 * left unchanged, and the record is not advanced, so the next run tries
 * again. Glossary terms that went missing are reported, not refused.
 *
 * Usage (from the repo root):
 *   pnpm --filter @vaipakam/i18n translate-guides -- \
 *     [--model <id>] [--effort low|medium|high] [--batch] \
 *     [--budget-usd <n>] [--spend-log <file>] [--record-only]
 *
 *   --record-only   record the current English editions as translated and
 *                   send nothing (to adopt a hand translation).
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  JOB_BOOLEAN_FLAGS,
  JOB_VALUE_FLAGS,
  POSITIONING_NOTES,
  SpendLedger,
  jobOptionsFromArgs,
  loadWordingCheck,
  runJobs,
  wordingPromptLines,
  type JobRequest,
  type WordingHit,
} from '@vaipakam/claude-jobs';
import { guideFileName, headingDepths, parseGuide } from '@vaipakam/user-guide/sections';
import { GUIDE_DIR, PACKAGE_ROOT } from '@vaipakam/user-guide/paths';
import {
  GLOSSARY_KEEP_VERBATIM,
  GLOSSARY_STYLE_NOTES,
  LOCALE_NAMES,
  type LocaleCode,
} from '../src/glossary.ts';
import { gitBlobOf, gitBlobText, readSourceRecord, recordedSourceOf, recordTranslations, translationWhenRecorded, writeSourceRecord } from './staleOps.ts';

const DEFAULT_MODEL = 'claude-sonnet-5-5';
const RECORD_FILE = path.join(PACKAGE_ROOT, 'translation-source.json');
const ANCHOR_LINE_RE = /^<a id="([^"]+)"><\/a>\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
/** The key of the text before the first anchor. */
const PREAMBLE = '';

/** One piece of a guide: its anchor ('' for the preamble) and its text. */
export interface Segment {
  readonly key: string;
  readonly text: string;
}

/**
 * Cut a guide at its anchor lines. Anchors inside fenced code are text.
 * Throws on an anchor used twice (the guide check refuses that too).
 */
export function segments(text: string): Segment[] {
  const out: { key: string; lines: string[] }[] = [{ key: PREAMBLE, lines: [] }];
  let fenced = false;
  for (const line of text.split('\n')) {
    if (FENCE_RE.test(line)) fenced = !fenced;
    const m = fenced ? null : ANCHOR_LINE_RE.exec(line);
    if (m) {
      if (out.some((s) => s.key === m[1])) throw new Error(`anchor #${m[1]} is used twice`);
      out.push({ key: m[1], lines: [] });
    }
    out[out.length - 1].lines.push(line);
  }
  return out
    .map((s) => ({ key: s.key, text: s.lines.join('\n').trim() }))
    .filter((s) => s.key !== PREAMBLE || s.text !== '');
}

/** Join segments back into a guide file. */
export function joinSegments(segs: readonly Segment[]): string {
  return segs.map((s) => s.text).join('\n\n') + '\n';
}

function outsideFences(text: string): string[] {
  let fenced = false;
  return text.split('\n').filter((line) => {
    if (FENCE_RE.test(line)) {
      fenced = !fenced;
      return false;
    }
    return !fenced;
  });
}

const sorted = (xs: Iterable<string>) => [...xs].sort();

/** The parts of a segment a translation must keep exactly. */
export function skeleton(text: string) {
  const lines = outsideFences(text);
  return {
    anchors: lines.flatMap((l) => {
      const m = ANCHOR_LINE_RE.exec(l);
      return m ? [m[1]] : [];
    }),
    comments: [...text.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0].replace(/\s+/g, ' ').trim()),
    links: sorted([...text.matchAll(/\]\(([^)\s]+)[^)]*\)/g)].map((m) => m[1])),
    // From the guide's own parser, so a Setext heading or a heading inside
    // a list or quote counts as it will when the guide is checked.
    headings: headingDepths(text),
  };
}

/**
 * Why a translated segment does not match its English one; empty when it
 * does. `wording` is the wording check's verdict on the reply as the
 * translation's file (`loadWordingCheck`).
 */
export function segmentProblems(english: Segment, reply: string, wording: readonly WordingHit[] = []): string[] {
  const problems: string[] = [];
  const a = skeleton(english.text);
  const b = skeleton(reply);
  const same = (x: unknown[], y: unknown[]) => JSON.stringify(x) === JSON.stringify(y);
  if (english.key !== PREAMBLE && reply.split('\n')[0].trim() !== `<a id="${english.key}"></a>`) {
    problems.push('does not open with its anchor line');
  }
  if (!same(a.anchors, b.anchors)) problems.push(`anchors [${b.anchors}] differ from [${a.anchors}]`);
  if (!same(a.comments, b.comments)) problems.push('HTML comments (statements or summary markers) changed');
  if (!same(a.links, b.links)) problems.push('link targets changed');
  if (!same(a.headings, b.headings)) problems.push(`heading levels [${b.headings}] differ from [${a.headings}]`);
  const en = parseGuide(english.text);
  const tr = parseGuide(reply);
  for (const e of tr.errors) if (en.errors.length === 0) problems.push(`line ${e.line}: ${e.message}`);
  // The guide check compares each edition with the English one section by
  // section: which sections the parser finds (an anchor sitting directly on
  // its heading), their depth, the statements each names and whether it has
  // a summary. Comparing that same projection here, from the same parser,
  // makes any reply the guide check would refuse (a paragraph slipped
  // between anchor and heading, a marker hidden in a code block) this
  // edition's failure rather than the whole run's.
  const shape = (x: typeof en) =>
    x.sections.map((sec) => `#${sec.anchor}@${sec.depth} statements[${sec.statements}]${sec.summary === null ? '' : ' summary'}`);
  const want = shape(en);
  const got = shape(tr);
  if (!same(want, got)) {
    problems.push(`sections as the guide check reads them [${got.join('; ')}] differ from [${want.join('; ')}]`);
  }
  for (const hit of wording) problems.push(`refused wording (${hit.rule}) in "${hit.text.trim()}"`);
  return problems;
}

/** Strip a ```markdown fence wrapped around the whole reply. */
export function unwrap(reply: string): string {
  const m = /^\s*```(?:markdown|md)?\s*\n([\s\S]*?)\n\s*```\s*$/.exec(reply);
  return (m ? m[1] : reply).trim();
}

function buildPrompt(english: Segment, previous: string | undefined, code: LocaleCode): string {
  const language = LOCALE_NAMES[code];
  return `You are translating one section of the Vaipakam user guide from English into ${language}. Vaipakam is a non-custodial, vault-to-vault lending platform with a fixed rate and a fixed term agreed by the lender and the borrower. The guide is read by people new to crypto, so keep the text plain and friendly, as the English is.

GLOSSARY — keep these terms VERBATIM (do not translate, do not transliterate):
${GLOSSARY_KEEP_VERBATIM.join(', ')}

STYLE NOTES:
${GLOSSARY_STYLE_NOTES}

WORDING RULES — the product's refused words and ideas. Do not carry any of them into ${language}, as a translation or as a loanword:
${wordingPromptLines()}
${POSITIONING_NOTES}

MARKDOWN RULES:
- Keep every line of the form <a id="..."></a> exactly as it is, on its own line, in the same place.
- Keep every HTML comment (such as <!-- summary --> and <!-- statements: ... -->) exactly as it is, in the same place.
- Keep the same headings at the same levels; translate their text.
- Keep every link target (the part in round brackets) and every code span unchanged; translate link text.
- Keep lists, tables, block quotes, bold and italics in the same structure.
- The paragraph after <!-- summary --> must stay at most 280 characters.
${previous ? `\nThe current ${language} translation of an earlier version of this section is below. Keep its terms and phrasing wherever the English did not change:\n\n<previous_translation>\n${previous}\n</previous_translation>\n` : ''}
<english_section>
${english.text}
</english_section>

Return ONLY the translated section as Markdown: no code fence, no commentary before or after.`;
}

function main(): Promise<void> | void {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const known = new Set<string>([...JOB_VALUE_FLAGS, ...JOB_BOOLEAN_FLAGS, '--record-only']);
  for (let i = 0; i < args.length; i++) {
    if (!known.has(args[i])) {
      console.error(`Unknown argument: ${args[i]}`);
      process.exit(1);
    }
    if ((JOB_VALUE_FLAGS as readonly string[]).includes(args[i])) i++;
  }
  const recordOnly = args.includes('--record-only');
  const job = jobOptionsFromArgs(args, { model: DEFAULT_MODEL });

  const files = fs.readdirSync(GUIDE_DIR).filter((f) => guideFileName(f));
  const modes = [...new Set(files.map((f) => guideFileName(f)!.mode))].sort();
  const recordName = (mode: string) => path.relative(PACKAGE_ROOT, path.join(GUIDE_DIR, `${mode}.en.md`));
  /** A mode's translated editions, by their names in the record. */
  const editions = (mode: string): Record<string, string> =>
    Object.fromEntries(
      files
        .filter((f) => guideFileName(f)!.mode === mode && guideFileName(f)!.locale !== 'en')
        .map((f) => path.join(GUIDE_DIR, f))
        .map((f) => [path.relative(PACKAGE_ROOT, f), f]),
    );
  const recordMode = (mode: string) =>
    writeSourceRecord(RECORD_FILE, recordName(mode), gitBlobOf(path.join(GUIDE_DIR, `${mode}.en.md`)), editions(mode));

  if (recordOnly) {
    for (const mode of modes) {
      recordMode(mode);
    }
    console.log(`Recorded the current English guides as translated in ${RECORD_FILE}.`);
    return;
  }

  const sourceRecord = readSourceRecord(RECORD_FILE);
  interface Plan {
    mode: string;
    code: LocaleCode;
    file: string;
    english: Segment[];
    current: Map<string, string>;
    todo: Segment[];
  }
  const plans: Plan[] = [];
  for (const mode of modes) {
    const enFile = path.join(GUIDE_DIR, `${mode}.en.md`);
    const english = segments(fs.readFileSync(enFile, 'utf8'));
    const blob = sourceRecord?.sources[recordName(mode)];
    const textOf = (b: string) => new Map(segments(gitBlobText(b, PACKAGE_ROOT)).map((s) => [s.key, s.text]));
    const modeOld = blob ? textOf(blob) : null;
    if (!modeOld) console.log(`No translation record for ${recordName(mode)} yet: translating missing sections only.`);
    for (const f of files) {
      const n = guideFileName(f)!;
      if (n.mode !== mode || n.locale === 'en') continue;
      if (!(n.locale in LOCALE_NAMES)) continue;
      const file = path.join(GUIDE_DIR, f);
      const name = path.relative(PACKAGE_ROOT, file);
      // The English this edition was last completed against: its own
      // record entry's when a run that failed elsewhere finished it.
      const own = recordedSourceOf(sourceRecord, name, blob);
      let old = modeOld;
      if (own && own !== blob) {
        try {
          old = textOf(own);
        } catch {
          console.log(`${f}: its recorded English is not in this clone; using the last complete run's.`);
        }
      }
      const current = new Map(segments(fs.readFileSync(file, 'utf8')).map((s) => [s.key, s.text]));
      // The edition as the recording run left it (its blob in the record,
      // else the history at the recorded English): a section whose text
      // differs from it now was translated by hand with the English change,
      // and is kept rather than translated again (same rule as the strings).
      const thenText =
        old !== null && own ? translationWhenRecorded(sourceRecord, name, own, enFile, file) : null;
      if (old !== null && thenText === null) {
        console.log(`${f}: the history does not show the recorded point; changed sections are translated again.`);
      }
      const then = thenText === null ? null : new Map(segments(thenText).map((s) => [s.key, s.text]));
      const editedByHand = (key: string) => then !== null && then.get(key) !== current.get(key);
      const kept = english.filter(
        (s) => current.has(s.key) && old !== null && old.get(s.key) !== s.text && editedByHand(s.key),
      );
      if (kept.length > 0) console.log(`${f}: ${kept.length} changed section(s) already translated by hand; kept.`);
      const todo = english.filter(
        (s) =>
          !current.has(s.key) || (old !== null && old.get(s.key) !== s.text && !editedByHand(s.key)),
      );
      const dropped = [...current.keys()].some((k) => !english.some((s) => s.key === k));
      if (todo.length > 0 || dropped) plans.push({ mode, code: n.locale as LocaleCode, file, english, current, todo });
    }
  }

  /** Editions whose sections failed this run: left as they were. */
  const failedFiles = new Set<string>();
  const finish = (ok: boolean) => {
    if (!ok) {
      // The editions this run finished are complete against the current
      // English: record them, so their output is not mistaken for a hand
      // edit next time; the sources stay unadvanced for the failed ones.
      for (const mode of modes) {
        const done = Object.fromEntries(Object.entries(editions(mode)).filter(([, f]) => !failedFiles.has(f)));
        recordTranslations(RECORD_FILE, gitBlobOf(path.join(GUIDE_DIR, `${mode}.en.md`)), done);
      }
      console.error('\nSome sections failed: those editions are unchanged and the record is not advanced for them.');
      process.exit(1);
    }
    for (const mode of modes) {
      recordMode(mode);
    }
  };

  if (plans.length === 0) {
    console.log('Every guide translation covers the English edition.');
    finish(true);
    return;
  }

  const requests: JobRequest[] = [];
  const idOf = new Map<string, { plan: Plan; seg: Segment }>();
  for (const plan of plans) {
    console.log(`${plan.mode}.${plan.code}.md: ${plan.todo.length} section(s) to translate`);
    plan.todo.forEach((seg, i) => {
      const id = `${plan.mode}-${plan.code}-${i}`;
      idOf.set(id, { plan, seg });
      requests.push({
        id,
        prompt: buildPrompt(seg, plan.current.get(seg.key), plan.code),
        maxTokens: Math.min(32_000, Math.max(2_048, seg.text.length * 2)),
      });
    });
  }

  return (async () => {
    let failed = false;
    const replies = new Map<string, string>();
    if (requests.length > 0) {
      if (!process.env.ANTHROPIC_API_KEY) {
        console.error('Missing ANTHROPIC_API_KEY env var — needed to translate.');
        process.exit(1);
      }
      const ledger = new SpendLedger({ capUsd: job.capUsd, job: 'translate:user-guides', logFile: job.logFile });
      const results = await runJobs(requests, { model: job.model, effort: job.effort, batch: job.batch, ledger });
      const wordingOf = await loadWordingCheck();
      const repoRoot = path.resolve(PACKAGE_ROOT, '../..');
      for (const [id, { plan, seg }] of idOf) {
        const r = results.get(id);
        if (!r || !r.ok) {
          console.error(`  ✗ ${id} (#${seg.key || 'preamble'}): ${r ? r.error : 'no result'}`);
          continue;
        }
        const text = unwrap(r.text);
        const rel = path.relative(repoRoot, plan.file).split(path.sep).join('/');
        const problems = segmentProblems(seg, text, wordingOf(rel, text));
        if (problems.length > 0) {
          console.error(`  ✗ ${id} (#${seg.key || 'preamble'}): ${problems.join('; ')}`);
          continue;
        }
        replies.set(id, text);
      }
    }

    for (const plan of plans) {
      const ids = plan.todo.map((_, i) => `${plan.mode}-${plan.code}-${i}`);
      if (ids.some((id) => !replies.has(id))) {
        failed = true;
        failedFiles.add(plan.file);
        continue;
      }
      const fresh = new Map(plan.todo.map((seg, i) => [seg.key, replies.get(ids[i])!]));
      const out = plan.english.map((s) => ({ key: s.key, text: fresh.get(s.key) ?? plan.current.get(s.key)! }));
      const text = joinSegments(out);
      const sourceText = plan.todo.map((s) => s.text).join('\n');
      for (const term of GLOSSARY_KEEP_VERBATIM) {
        if (sourceText.includes(term) && ![...fresh.values()].some((t) => t.includes(term))) {
          console.warn(`  ! ${plan.mode}.${plan.code}.md: glossary term "${term}" missing from the new sections`);
        }
      }
      const tmp = `${plan.file}.tmp`;
      fs.writeFileSync(tmp, text);
      fs.renameSync(tmp, plan.file);
      console.log(`  ✓ ${path.basename(plan.file)}`);
    }
    finish(!failed);
  })();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  void main();
}
