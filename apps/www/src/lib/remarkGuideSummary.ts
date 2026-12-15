/**
 * Shows a guide section's summary first (#4518). The shared guide package
 * marks a section's summary with `<!-- summary -->` on the line before its
 * paragraph (`packages/user-guide/src/sections.mjs`); the app's info-icon
 * sheet shows that paragraph alone, and this page shows it as the section's
 * opening, styled apart by the `guide-summary` class. The marker itself is
 * raw HTML, which the page never renders.
 */
const SUMMARY_RE = /^<!--\s*summary\s*-->$/;

type Node = {
  type: string;
  value?: string;
  children?: Node[];
  data?: { hProperties?: Record<string, unknown> };
};

/** Tag the paragraph after each root-level summary marker. Returns how many
 *  it tagged (for tests). */
export function tagSummaries(children: Node[]): number {
  let tagged = 0;
  children.forEach((node, i) => {
    if (node.type !== 'html' || !SUMMARY_RE.test((node.value ?? '').trim())) return;
    const next = children[i + 1];
    if (next?.type !== 'paragraph') return;
    next.data = next.data ?? {};
    next.data.hProperties = { ...(next.data.hProperties ?? {}), className: 'guide-summary' };
    tagged++;
  });
  return tagged;
}

export function remarkGuideSummary() {
  return (tree: { children: unknown[] }) => {
    if (Array.isArray(tree.children)) tagSummaries(tree.children as Node[]);
  };
}
