/**
 * Write the intro of a dated release-notes file with the Claude API.
 *
 *     tsx bin/release-notes-intro.ts --file docs/ReleaseNotes/ReleaseNotes-<day>.md \
 *       [--model <id>] [--effort low|medium|high] [--budget-usd <n>] [--spend-log <file>]
 *
 * Sends the file's sections, takes back a short summary, checks it
 * (`introProblems`: no headings or comments, nothing the wording check
 * refuses in the file, no held statement id), asks once more with the reasons if it fails, and puts it
 * between the title and the first section, replacing any intro already
 * there. Exits 1, leaving the file unchanged, when no acceptable intro
 * came back.
 */
import fs from 'node:fs';
import path from 'node:path';
import { JOB_BOOLEAN_FLAGS, JOB_VALUE_FLAGS, jobOptionsFromArgs } from '../src/cli.ts';
import { SpendLedger } from '../src/ledger.ts';
import { introPrompt, introProblems, withIntro } from '../src/releaseNotes.ts';
import { runJobs } from '../src/run.ts';
import { loadWordingCheck } from '../src/wording.ts';

const DEFAULT_MODEL = 'claude-sonnet-5-5';

async function main(): Promise<number> {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const valueFlags = new Set<string>([...JOB_VALUE_FLAGS, '--file']);
  for (let i = 0; i < args.length; i++) {
    if (valueFlags.has(args[i])) i++;
    else if (!(JOB_BOOLEAN_FLAGS as readonly string[]).includes(args[i])) {
      console.error(`Unknown argument: ${args[i]}`);
      return 1;
    }
  }
  const fileArg = args[args.indexOf('--file') + 1];
  if (!args.includes('--file') || !fileArg) {
    console.error('Missing --file <ReleaseNotes-day.md>.');
    return 1;
  }
  const file = path.resolve(process.env.INIT_CWD ?? process.cwd(), fileArg);
  const doc = fs.readFileSync(file, 'utf8');
  const job = jobOptionsFromArgs(args, { model: DEFAULT_MODEL });
  const ledger = new SpendLedger({ capUsd: job.capUsd, job: `release-notes:${path.basename(file)}`, logFile: job.logFile });

  const wordingOf = await loadWordingCheck();
  const rel = path.relative(path.resolve(import.meta.dirname, '../../..'), file).split(path.sep).join('/');
  // Hits the file already carries outside the intro are not the intro's.
  const before = new Set(wordingOf(rel, withIntro(doc, '.')).map((h) => `${h.rule}|${h.text}`));

  let feedback: string[] | undefined;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const results = await runJobs(
      [{ id: `intro-${attempt}`, prompt: introPrompt(doc, feedback), maxTokens: 2_000 }],
      { model: job.model, effort: job.effort, batch: false, ledger },
    );
    const r = results.get(`intro-${attempt}`);
    if (!r || !r.ok) {
      console.error(`No intro: ${r ? r.error : 'no result'}`);
      return 1;
    }
    const next = withIntro(doc, r.text);
    const wording = wordingOf(rel, next).filter((h) => !before.has(`${h.rule}|${h.text}`));
    const problems = introProblems(r.text, wording);
    if (problems.length === 0) {
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, next);
      fs.renameSync(tmp, file);
      console.log(`Wrote the intro of ${path.basename(file)} (attempt ${attempt}, $${ledger.spentUsd().toFixed(4)} spent).`);
      return 0;
    }
    console.error(`Attempt ${attempt} refused:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    feedback = problems;
  }
  return 1;
}

process.exit(await main());
