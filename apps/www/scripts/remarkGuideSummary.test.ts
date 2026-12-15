import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { tagSummaries } from '../src/lib/remarkGuideSummary';

test('tags the paragraph after a summary marker, and nothing else', () => {
  const tree = fromMarkdown('### A\n\n<!-- summary -->\n\nShort.\n\nLong.\n\n<!-- other -->\n\nPlain.\n');
  const kids = tree.children as Parameters<typeof tagSummaries>[0];
  assert.equal(tagSummaries(kids), 1);
  const tagged = kids.filter((n) => n.data?.hProperties?.className === 'guide-summary');
  assert.equal(tagged.length, 1);
  assert.equal(tagged[0].children?.[0]?.value, 'Short.');
});

test('a marker not followed by a paragraph tags nothing', () => {
  const tree = fromMarkdown('<!-- summary -->\n\n- a list\n');
  assert.equal(tagSummaries(tree.children as Parameters<typeof tagSummaries>[0]), 0);
});
