import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceSection } from './ServiceSection';
import { SERVICE_SECTIONS, type ServiceSectionName } from './serviceGaps';

const list = vi.hoisted(() => ({ gaps: [] as { app: string; path: string; issue: number }[] }));
vi.mock('@vaipakam/lib/servicePaths', () => list);

const NAMES = Object.keys(SERVICE_SECTIONS) as ServiceSectionName[];

describe('ServiceSection', () => {
  afterEach(() => {
    list.gaps.length = 0;
    vi.unstubAllEnvs();
  });
  it.each(NAMES)('%s: what stands instead while its route is to come, the section once the line is gone', (of) => {
    vi.stubEnv('VITE_SERVICE_GAPS_ANSWERED', '');
    const page = () => renderToStaticMarkup(createElement(ServiceSection, { of, instead: 'instead', children: 'section' }));
    list.gaps.push({ app: 'alpha05', path: '/x', issue: SERVICE_SECTIONS[of] });
    expect(page()).toBe('instead');
    expect(renderToStaticMarkup(createElement(ServiceSection, { of, children: 'section' }))).toBe('');
    list.gaps.length = 0;
    expect(page()).toBe('section');
  });
});

/** The components that ask a route still named by its own section. */
const RESTS_ON: Readonly<Record<string, ServiceSectionName>> = { GoalsSection: 'goals', WatchLoanCard: 'watchLoan', UnrecognisedItems: 'unrecognised' };
/** The words that send the reader to a section, and the ones said instead. */
const SAYS = { 'vault.discoveryNote': 'children', 'vault.discoveryUnlisted': 'instead' } as const;

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx$/.test(e.name) && !e.name.includes('.test.') ? [join(dir, e.name)] : []));

/** The nearest `ServiceSection` around a node: its `of`, and whether the node
 *  stands in its content or in what it shows instead. */
function around(node: ts.Node): { of: string; at: 'children' | 'instead' } | null {
  let at: 'children' | 'instead' = 'children';
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n) && n.name.getText() === 'instead') at = 'instead';
    if (!ts.isJsxElement(n) || n.openingElement.tagName.getText() !== 'ServiceSection') continue;
    const of = n.openingElement.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === 'of') as ts.JsxAttribute | undefined;
    return { of: of?.initializer && ts.isStringLiteral(of.initializer) ? of.initializer.text : '', at };
  }
  return null;
}

describe('every page shows a service section through ServiceSection', () => {
  const mounts: { what: string; file: string; in: ReturnType<typeof around> }[] = [];
  const words: { what: keyof typeof SAYS; in: ReturnType<typeof around> }[] = [];
  for (const file of files(SRC)) {
    const visit = (n: ts.Node): void => {
      if ((ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) && Object.hasOwn(RESTS_ON, n.tagName.getText()))
        mounts.push({ what: n.tagName.getText(), file: file.slice(SRC.length), in: around(n) });
      if (ts.isStringLiteral(n) && Object.hasOwn(SAYS, n.text)) words.push({ what: n.text as keyof typeof SAYS, in: around(n) });
      ts.forEachChild(n, visit);
    };
    visit(ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  }
  it('finds the four mounts', () => {
    expect(mounts.map((m) => `${m.what} ${m.file}`).sort()).toEqual([
      'GoalsSection pages/positions/PositionsPage.tsx',
      'UnrecognisedItems pages/recover/RecoverPage.tsx',
      'UnrecognisedItems pages/vault/VaultPage.tsx',
      'WatchLoanCard pages/position/PositionPage.tsx',
    ]);
  });
  it('holds each in its own section', () => {
    for (const m of mounts) expect(m.in, `${m.what} in ${m.file}`).toEqual({ of: RESTS_ON[m.what], at: 'children' });
  });
  it('sends the reader to the unrecognised items only while they are shown, and says so when they are not', () => {
    expect(words.map((w) => w.what).sort()).toEqual(['vault.discoveryNote', 'vault.discoveryUnlisted']);
    for (const w of words) expect(w.in).toEqual({ of: 'unrecognised', at: SAYS[w.what] });
  });
});
