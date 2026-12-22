/**
 * #4431 ruling C — reads the copy's bundled Terms text into blocks for its
 * `/terms` page. The frozen Terms files use a small part of Markdown
 * (headings, bullet lists, paragraphs, and bold, italic and code spans),
 * and that part is all this reads. It builds plain data that React renders
 * as elements, never HTML, so nothing in the text can become markup. The
 * text itself is unchanged: the page's fingerprint is computed from the
 * bytes, not from these blocks.
 */
export type TermsSpan = { kind: 'text' | 'strong' | 'em' | 'code'; text: string };

export type TermsBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; spans: TermsSpan[] }
  | { kind: 'paragraph'; spans: TermsSpan[] }
  | { kind: 'list'; items: TermsSpan[][] };

/** Splits a line of text into plain, bold, italic and code spans. */
export function termsSpans(text: string): TermsSpan[] {
  const out: TermsSpan[] = [];
  const pattern = /\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*/g;
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: 'text', text: text.slice(last, at) });
    if (m[1] !== undefined) out.push({ kind: 'strong', text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: 'code', text: m[2] });
    else out.push({ kind: 'em', text: m[3] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}

/** The Terms text as blocks. Lines of one paragraph or list item are joined with a space. */
export function termsBlocks(markdown: string): TermsBlock[] {
  const blocks: TermsBlock[] = [];
  let para: string[] = [];
  let list: string[][] | null = null;
  const flushPara = () => {
    if (para.length) blocks.push({ kind: 'paragraph', spans: termsSpans(para.join(' ')) });
    para = [];
  };
  const flushList = () => {
    if (list) blocks.push({ kind: 'list', items: list.map((item) => termsSpans(item.join(' '))) });
    list = null;
  };
  for (const raw of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (line.trim() === '') {
      flushPara();
      flushList();
    } else if (heading) {
      flushPara();
      flushList();
      blocks.push({ kind: 'heading', level: heading[1].length as 1 | 2 | 3, spans: termsSpans(heading[2]) });
    } else if (bullet) {
      flushPara();
      list = list ?? [];
      list.push([bullet[1]]);
    } else if (list && /^\s+/.test(raw)) {
      list[list.length - 1].push(line.trim());
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return blocks;
}
