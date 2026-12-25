import { readFileSync, readdirSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GUIDE_DIR } from '@vaipakam/user-guide/paths';
// @ts-expect-error -- a plain .mjs build script, typed by its JSDoc
import { checkGuideTopics } from '../../../scripts/check-guide-topics.mjs';
import { GuideMarkdown, safeGuideHref } from './GuideMarkdown';
import { guideLocale, topicSection } from './guideSection';
import { guideTopics, topicAnchor } from './guideTopics';

const ENGLISH_BASIC = readFileSync(`${GUIDE_DIR}/Basic.en.md`, 'utf8');
const GUIDES = readdirSync(GUIDE_DIR)
  .filter((f) => f.endsWith('.md'))
  .map((file) => ({ file, text: readFileSync(`${GUIDE_DIR}/${file}`, 'utf8') }));
const anchorHref = (a: string) => `https://vaipakam.com/help/basic#${a}`;

describe('#4518 guide topics', () => {
  // It parses every guide in every language: seconds of work, and close to the
  // default five-second limit on a busy CI machine. The check has no wait in it.
  it('the registry passes its own build check', { timeout: 30_000 }, () => {
    expect(checkGuideTopics({ topics: guideTopics() }, GUIDES)).toEqual([]);
  });

  it('the check refuses a missing section, a missing summary and a dead entry', () => {
    const guides = [
      { file: 'Basic.en.md', text: '<a id="a.with-summary"></a>\n\n## Has one\n\nPlain body.\n' },
      { file: 'Advanced.en.md', text: '<a id="b.x"></a>\n\n## B\n\nBody.\n' },
    ];
    const problems: string[] = checkGuideTopics(
      { topics: { 'a.gone': { basic: 'a.nowhere', advanced: null }, empty: { basic: null, advanced: null }, 'Bad Id': { basic: null, advanced: 'b.x' } } },
      guides,
    );
    expect(problems.some((p) => p.includes('has no section "a.nowhere"'))).toBe(true);
    expect(problems.some((p) => p.includes('"empty": names no section'))).toBe(true);
    expect(problems.some((p) => p.includes('"Bad Id": id must be'))).toBe(true);
    expect(problems.some((p) => p.includes('section "b.x" has no summary'))).toBe(true);
  });

  it('an unknown topic id throws rather than rendering a dead icon', () => {
    expect(() => topicAnchor('no.such-topic', 'basic')).toThrow(/not in guideTopics/);
  });

  it('reads a section of the guide by its anchor, and nothing for an unknown one', () => {
    const s = topicSection(ENGLISH_BASIC, 'dashboard.your-vault');
    expect(s?.heading).toBe('Your Vaipakam Vault');
    expect(s?.markdown).toContain('private vault');
    expect(topicSection(ENGLISH_BASIC, 'no.such-anchor')).toBeNull();
  });

  it('picks the guide language from the app language, English otherwise', () => {
    expect(guideLocale('ta')).toBe('ta');
    expect(guideLocale('pt-BR')).toBe('en');
    expect(guideLocale('zh-CN')).toBe('zh');
    expect(guideLocale(undefined)).toBe('en');
  });
});

describe('#4518 GuideMarkdown', () => {
  it('keeps guide anchors and https links, drops every other link', () => {
    expect(safeGuideHref('#dashboard.your-vault', anchorHref)).toBe('https://vaipakam.com/help/basic#dashboard.your-vault');
    expect(safeGuideHref('https://example.org/x', anchorHref)).toBe('https://example.org/x');
    expect(safeGuideHref('javascript:alert(1)', anchorHref)).toBeNull();
    expect(safeGuideHref('http://example.org', anchorHref)).toBeNull();
    expect(safeGuideHref('/help/basic', anchorHref)).toBeNull();
    expect(safeGuideHref('#Not An Anchor', (a) => {
      throw new Error(a);
    })).toBeNull();
  });

  it('renders text as elements, never raw HTML', () => {
    const html = renderToStaticMarkup(
      createElement(GuideMarkdown, {
        markdown: '### Head\n\nSome **bold** and [a link](#x.y) and [bad](javascript:alert(1)).\n\n<script>alert(1)</script>\n\n- one\n- two\n',
        anchorHref,
        liveValueText: 'LIVE',
      }),
    );
    expect(html).toContain('<h5 class="guide-h">Head</h5>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('href="https://vaipakam.com/help/basic#x.y"');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('<script');
    expect(html).toContain('<li>');
  });

  it('never shows a governed-figure token: it says where the current figure is', () => {
    const html = renderToStaticMarkup(
      createElement(GuideMarkdown, { markdown: 'Hold `{liveValue:tier1Min}` for `{liveValue:tier1DiscountBps}` off; `code` stays.', anchorHref, liveValueText: 'LIVE' }),
    );
    expect(html).not.toContain('liveValue');
    expect(html.match(/LIVE/g)).toHaveLength(2);
    expect(html).toContain('<code>code</code>');
  });
});
