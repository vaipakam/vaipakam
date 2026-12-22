import { describe, expect, it } from 'vitest';
import { termsBlocks, termsSpans } from './termsMarkdown';

describe('the copy reads its Terms text into blocks (#4431)', () => {
  it('reads headings, paragraphs and bullet lists with continuation lines', () => {
    const blocks = termsBlocks('# Title\n\n**Version:** 1\n**Effective:** 2026-12-07\n\n## Risks\n\n- one\n  more\n- two\n\nAfter.\n');
    expect(blocks).toEqual([
      { kind: 'heading', level: 1, spans: [{ kind: 'text', text: 'Title' }] },
      {
        kind: 'paragraph',
        spans: [
          { kind: 'strong', text: 'Version:' },
          { kind: 'text', text: ' 1 ' },
          { kind: 'strong', text: 'Effective:' },
          { kind: 'text', text: ' 2026-12-07' },
        ],
      },
      { kind: 'heading', level: 2, spans: [{ kind: 'text', text: 'Risks' }] },
      { kind: 'list', items: [[{ kind: 'text', text: 'one more' }], [{ kind: 'text', text: 'two' }]] },
      { kind: 'paragraph', spans: [{ kind: 'text', text: 'After.' }] },
    ]);
  });

  it('keeps markup-looking text as text', () => {
    expect(termsSpans('a <script>x</script> `code` *em*')).toEqual([
      { kind: 'text', text: 'a <script>x</script> ' },
      { kind: 'code', text: 'code' },
      { kind: 'text', text: ' ' },
      { kind: 'em', text: 'em' },
    ]);
  });
});
