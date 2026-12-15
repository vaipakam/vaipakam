import { describe, expect, it } from 'vitest';
import { introProblems, introPrompt, splitReleaseNotes, withIntro } from '../src/releaseNotes.ts';

const DOC = `# Release Notes — 2026-12-15

## First change (PR #1)

Body one.

_Committed 2026-12-15 01:00 UTC (abc)._
<!-- assembled-fragment: 1-first.md -->

## Second change

Body two.
`;

describe('release-notes intro', () => {
  it('splits title, intro and sections', () => {
    const s = splitReleaseNotes(DOC);
    expect(s.title).toBe('# Release Notes — 2026-12-15');
    expect(s.intro).toBe('');
    expect(s.sections.startsWith('## First change')).toBe(true);
  });

  it('inserts an intro and replaces it on a second run', () => {
    const once = withIntro(DOC, 'Two changes landed.\n\n**Contracts.** One thing.');
    expect(splitReleaseNotes(once).intro).toBe('Two changes landed.\n\n**Contracts.** One thing.');
    const twice = withIntro(once, 'Replaced.');
    expect(splitReleaseNotes(twice).intro).toBe('Replaced.');
    expect(splitReleaseNotes(twice).sections).toBe(splitReleaseNotes(DOC).sections);
  });

  it('refuses a file without a title or sections', () => {
    expect(() => splitReleaseNotes('no title\n')).toThrow();
    expect(() => splitReleaseNotes('# Title\n\nonly text\n')).toThrow();
  });

  it('accepts a plain intro and refuses headings, comments and held ids', () => {
    expect(introProblems('Two changes landed.\n\n**Keeper.** A new pass.')).toEqual([]);
    expect(introProblems('## Heading\ntext').length).toBeGreaterThan(0);
    expect(introProblems('text <!-- x -->').length).toBeGreaterThan(0);
    expect(introProblems('text --!> end').length).toBeGreaterThan(0);
    expect(introProblems('a <script>x</script> b').length).toBeGreaterThan(0);
    expect(introProblems('fees fell 2 < 3 and a -> b').length).toBe(0);
    expect(introProblems('It implements PLT-950.').length).toBeGreaterThan(0);
    expect(introProblems('Issue #950 is fixed.')).toEqual([]);
    expect(introProblems('')).toContain('the intro is empty');
    expect(introProblems('Fine text.', [{ rule: 'p2p-label', text: 'x', say: 'y' }])[0]).toContain('p2p-label');
  });

  it('asks with the sections and any feedback', () => {
    const p = introPrompt(DOC, ['too long']);
    expect(p).toContain('Body two.');
    expect(p).toContain('- too long');
    expect(p).toContain('2026-12-15');
  });
});
