/**
 * The intro of a dated release-notes file (`docs/ReleaseNotes/
 * ReleaseNotes-<day>.md`): the text between its title line and its first
 * `## ` section. The assembler writes the title and the sections; the
 * intro is a short summary of the day written on top of them.
 */
import { POSITIONING_NOTES, wordingPromptLines, type WordingHit } from './wording.ts';

/** The file split into title line, intro and sections (from the first `## `). */
export function splitReleaseNotes(doc: string): { title: string; intro: string; sections: string } {
  const titleEnd = doc.indexOf('\n');
  if (!doc.startsWith('# ') || titleEnd === -1) throw new Error('the file does not open with a "# " title line');
  const title = doc.slice(0, titleEnd);
  const rest = doc.slice(titleEnd + 1);
  const first = rest.startsWith('## ') ? 0 : rest.indexOf('\n## ') + 1;
  if (first === 0 && !rest.startsWith('## ')) throw new Error('the file has no "## " section');
  return { title, intro: rest.slice(0, first).trim(), sections: rest.slice(first) };
}

/** The file with its intro replaced by `intro`. */
export function withIntro(doc: string, intro: string): string {
  const { title, sections } = splitReleaseNotes(doc);
  return `${title}\n\n${intro.trim()}\n\n${sections}`;
}

/**
 * Why `intro` cannot go into the file; empty when it can. `wording` is the
 * wording check's verdict on the file with this intro in it
 * (`loadWordingCheck`), so the intro is held to the rules the file is.
 */
export function introProblems(intro: string, wording: readonly WordingHit[] = []): string[] {
  const problems: string[] = [];
  const text = intro.trim();
  if (text === '') problems.push('the intro is empty');
  if (/^#{1,6}\s/m.test(text)) problems.push('the intro carries a heading line; it must be paragraphs and bullets only');
  // The intro is plain Markdown, so ANY raw HTML (a comment, a tag, a
  // declaration) is refused, not just the comment shapes one regexp knows.
  if (/<[!?/a-zA-Z]|--!?>/.test(text)) problems.push('the intro carries raw HTML (a tag or comment)');
  if (text.length > 4000) problems.push(`the intro is ${text.length} characters; keep it under 4000`);
  // Statement ids 900-999 are held and never appear in public text.
  if (/\b[A-Z]{3}-9\d\d\b/.test(text)) problems.push('the intro names a held statement id');
  for (const hit of wording) problems.push(`refused wording (${hit.rule}) in "${hit.text.trim()}"; write instead: ${hit.say}`);
  return problems;
}

/** The request that asks for a day's intro. */
export function introPrompt(doc: string, feedback?: string[]): string {
  const { title, sections } = splitReleaseNotes(doc);
  return `Below are the release notes for one day of work on Vaipakam, a lending platform where a lender and a borrower agree a fixed rate and a fixed term, each holding assets in their own vault. Each "## " section describes one merged change. Write the short intro that goes under the title "${title.slice(2)}".

Shape (follow it):
- One opening sentence naming the day's main themes.
- Then one short paragraph per theme, each opening with a bold label such as **Contracts.** or **alpha05.**; use a bullet list under a label only when that theme has several distinct changes.
- Plain English, short sentences, present tense, no hype. Name issue or PR numbers only if the section titles do.
- At most about 250 words in all.
- No headings, no HTML comments, no links, no text before or after the intro.

Rules:
- Describe only what the sections below say. Do not add claims they do not make.
- Never name a statement id from 900 to 999.
${wordingPromptLines()}
${POSITIONING_NOTES}
${feedback && feedback.length > 0 ? `\nYour previous draft was refused for these reasons; fix them:\n${feedback.map((f) => `- ${f}`).join('\n')}\n` : ''}
<release_notes>
${sections}
</release_notes>`;
}
