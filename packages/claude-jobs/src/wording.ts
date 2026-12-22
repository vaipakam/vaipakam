/**
 * The project's wording rules, read from the one record the wording check
 * uses (`packages/lib/scripts/wording/rules.json`), for two jobs:
 *
 *  - `wordingPromptLines` turns them into instructions for a prompt, so a
 *    generated text is asked not to carry a refused word or idea in any
 *    language (translations carry several of them as loanwords);
 *  - `loadWordingCheck` runs the wording check itself on a generated text,
 *    as the file it is about to become, so a job can refuse its own output
 *    before it reaches a file.
 *
 * The check itself (`check-wording.mjs`) stays the gate on the files; this
 * module only keeps a job from producing what the gate would refuse.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export interface WordingRule {
  readonly id: string;
  readonly why: string;
  readonly say: string;
  readonly language: string;
  readonly terms: readonly string[];
  readonly allowed?: readonly string[];
}

/** The rules file, beside the wording check. */
export const WORDING_RULES_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../lib/scripts/wording/rules.json',
);

export function loadWordingRules(file: string = WORDING_RULES_FILE): WordingRule[] {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { rules: WordingRule[] };
  return raw.rules;
}

/**
 * Prompt lines, one per rule: why the wording is refused and what to write
 * instead. The terms themselves are regular expressions and are not shown;
 * the rule's reason and its replacement carry the meaning across languages.
 */
export function wordingPromptLines(rules: readonly WordingRule[] = loadWordingRules()): string {
  return rules.map((r) => `- ${r.why} Write instead: ${r.say}.`).join('\n');
}

/** The standing positioning rules a generated text must keep, in any language. */
export const POSITIONING_NOTES = [
  'Never name another company, platform, protocol or product, and never compare Vaipakam with one, by size or otherwise.',
  'Make no safety, security or trust guarantee and promise no outcome; state what the platform does and what it does not do.',
  'Never describe borrowing against borrowed money (no leverage, loops or multiplying a position).',
].join('\n');

export interface WordingHit {
  readonly rule: string;
  /** The line (or element) the term was found on, as the check reports it. */
  readonly text: string;
  readonly say: string;
}

/** The parts of `check-wording.mjs` a job calls. */
interface WordingCheckModule {
  loadData(): { rules: { id: string; say: string }[]; exceptions: { file: string; rule: string }[] };
  checkFile(rules: unknown[], rel: string, text: string): { file: string; rule: string; text: string }[];
}

/** The wording check itself, beside its rules. */
const CHECK_WORDING = path.resolve(path.dirname(WORDING_RULES_FILE), '../check-wording.mjs');

/**
 * The wording check, as a function: the refused terms `text` would carry if
 * it were the file `rel` (repository-relative), by the same rules, the same
 * reading of the file's kind and language and the same per-file exceptions
 * as `check-wording.mjs`, which stays the gate on the files. A job runs its
 * output through this before writing it, so it never writes what the gate
 * would refuse.
 */
export async function loadWordingCheck(): Promise<(rel: string, text: string) => WordingHit[]> {
  // A computed specifier: the check is plain JavaScript with no types.
  const mod = (await import(pathToFileURL(CHECK_WORDING).href)) as WordingCheckModule;
  const { rules, exceptions } = mod.loadData();
  const say = new Map(rules.map((r) => [r.id, r.say]));
  return (rel, text) =>
    mod
      .checkFile(rules, rel, text)
      .filter((h) => !exceptions.some((e) => e.file === h.file && e.rule === h.rule))
      .map((h) => ({ rule: h.rule, text: h.text, say: say.get(h.rule) ?? '' }));
}
