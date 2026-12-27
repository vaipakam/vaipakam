#!/usr/bin/env node
/**
 * #4518 — the info icons' build check. Every topic in
 * `src/shared/help/guideTopics.json` names, per mode, the guide section its
 * icon opens. This refuses the build when, in any language the guide ships:
 *   - an anchor names no section in that mode's guide, or
 *   - the section has no summary (the sheet opens on the summary).
 * It also refuses a topic id that is not a dotted or kebab-case word, and an
 * entry with neither mode, so a dead icon cannot be registered.
 *
 * Usage: node scripts/check-guide-topics.mjs [--topics <file>] [--guide-dir <dir>]
 * (the two flags exist for the tests).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseGuide, guideFileName } from '@vaipakam/user-guide/sections';
import { completeGuides } from '@vaipakam/user-guide/segments';
import { GUIDE_DIR } from '@vaipakam/user-guide/paths';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Checks a topic registry against the guide files. Pure apart from the reads
 * it is handed, so the test can drive it with fixtures.
 * @param {{topics: Record<string, {basic: string|null, advanced: string|null}>}} registry
 * @param {Array<{file: string, text: string}>} guides
 * @returns {string[]} one line per problem; empty when the registry passes
 */
export function checkGuideTopics(registry, guides) {
  const problems = [];
  const byMode = { Basic: [], Advanced: [] };
  // As the sheet shows them: a section with no translation yet is the English one.
  const shown = completeGuides(Object.fromEntries(guides.map((g) => [g.file, g.text])));
  for (const g of guides) {
    const name = guideFileName(g.file);
    if (!name) continue;
    const { sections } = parseGuide(shown[g.file]);
    byMode[name.mode].push({ locale: name.locale, sections: new Map(sections.map((s) => [s.anchor, s])) });
  }
  for (const mode of ['Basic', 'Advanced']) {
    if (byMode[mode].length === 0) problems.push(`no ${mode} guide files found`);
  }
  const topics = registry?.topics;
  if (!topics || typeof topics !== 'object') return [...problems, 'guideTopics.json has no "topics" object'];
  for (const [topic, entry] of Object.entries(topics)) {
    if (!/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(topic)) problems.push(`topic "${topic}": id must be lowercase dotted or kebab-case`);
    if (!entry || (entry.basic == null && entry.advanced == null)) {
      problems.push(`topic "${topic}": names no section in either mode`);
      continue;
    }
    for (const [key, mode] of [['basic', 'Basic'], ['advanced', 'Advanced']]) {
      const anchor = entry[key];
      if (anchor == null) continue;
      if (typeof anchor !== 'string') {
        problems.push(`topic "${topic}" ${key}: anchor must be a string or null`);
        continue;
      }
      for (const { locale, sections } of byMode[mode]) {
        const s = sections.get(anchor);
        if (!s) problems.push(`topic "${topic}": ${mode}.${locale}.md has no section "${anchor}"`);
        else if (!s.summary) problems.push(`topic "${topic}": ${mode}.${locale}.md section "${anchor}" has no summary`);
      }
    }
  }
  return problems;
}

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const topicsFile = arg('--topics') ?? join(here, '..', 'src', 'shared', 'help', 'guideTopics.json');
  const guideDir = arg('--guide-dir') ?? GUIDE_DIR;
  const registry = JSON.parse(readFileSync(topicsFile, 'utf8'));
  const guides = readdirSync(guideDir)
    .filter((f) => f.endsWith('.md'))
    .map((file) => ({ file, text: readFileSync(join(guideDir, file), 'utf8') }));
  const problems = checkGuideTopics(registry, guides);
  if (problems.length > 0) {
    console.error(`check-guide-topics: ${problems.length} problem(s)`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`check-guide-topics: ${Object.keys(registry.topics).length} topic(s) OK against ${guides.length} guide file(s)`);
}
