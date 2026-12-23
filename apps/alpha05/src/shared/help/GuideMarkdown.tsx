import { fromMarkdown } from 'mdast-util-from-markdown';
import type { Nodes, RootContent } from 'mdast';
import { createElement, Fragment, type ReactNode } from 'react';

/**
 * #4518 — renders one guide section's markdown inside the help panel, with
 * React elements only (never inner HTML), from the same parser the site and
 * the guide package read the files with.
 *
 * What it keeps and what it drops, so a section can never smuggle markup or
 * a link the panel did not mean to offer:
 * - headings, paragraphs, emphasis, strong, inline code, code blocks,
 *   lists, quotes and rules render as their plain elements; a heading drops
 *   two levels (the panel's own heading is the h2);
 * - raw HTML is dropped (the guide's only HTML is its anchor markers);
 * - a link to another guide section (`#anchor`) becomes a link into the
 *   guide page of the reader's mode, through `anchorHref`; an `https:` link
 *   opens in a new tab; any other link (another scheme, a relative path)
 *   renders as its text alone;
 * - images render as their alt text (the panel shows no remote picture);
 * - a `{liveValue:name}` code span (a governed figure the site reads live,
 *   such as a fee or a discount tier) renders as `liveValueText`, which
 *   says where the current figure is: the panel reads no protocol
 *   setting, so it never shows the token or a figure it cannot stand behind.
 */
export function GuideMarkdown({
  markdown,
  anchorHref,
  liveValueText,
}: {
  markdown: string;
  anchorHref: (anchor: string) => string;
  liveValueText: string;
}) {
  const root = fromMarkdown(markdown);
  const ctx: Ctx = { anchorHref, liveValueText };
  return <>{root.children.map((n, i) => render(n, `${i}`, ctx))}</>;
}

/** A code span that stands for a governed figure (`{liveValue:name}`), the
 *  same token the site's guide renderer replaces with the live value. */
export const LIVE_VALUE_TOKEN = /^\{liveValue:[a-zA-Z0-9]+\}$/;

interface Ctx {
  anchorHref: (anchor: string) => string;
  liveValueText: string;
}

/** The href a guide link may carry in the panel, or null to drop it. */
export function safeGuideHref(url: string, anchorHref: (anchor: string) => string): string | null {
  if (url.startsWith('#')) {
    const anchor = url.slice(1);
    try {
      return anchorHref(anchor);
    } catch {
      return null;
    }
  }
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function kids(node: { children: RootContent[] }, key: string, ctx: Ctx): ReactNode[] {
  return node.children.map((c, i) => render(c, `${key}.${i}`, ctx));
}

function render(node: Nodes, key: string, ctx: Ctx): ReactNode {
  switch (node.type) {
    case 'text':
      return node.value;
    case 'paragraph':
      return <p key={key}>{kids(node, key, ctx)}</p>;
    case 'heading': {
      const level = Math.min(6, node.depth + 2);
      return createElement(`h${level}`, { key, className: 'guide-h' }, kids(node, key, ctx));
    }
    case 'emphasis':
      return <em key={key}>{kids(node, key, ctx)}</em>;
    case 'strong':
      return <strong key={key}>{kids(node, key, ctx)}</strong>;
    case 'delete':
      return <del key={key}>{kids(node, key, ctx)}</del>;
    case 'inlineCode':
      if (LIVE_VALUE_TOKEN.test(node.value.trim())) {
        return (
          <em key={key} className="guide-live" data-testid="guide-live-value">
            {ctx.liveValueText}
          </em>
        );
      }
      return <code key={key}>{node.value}</code>;
    case 'code':
      return (
        <pre key={key}>
          <code>{node.value}</code>
        </pre>
      );
    case 'break':
      return <br key={key} />;
    case 'thematicBreak':
      return <hr key={key} />;
    case 'blockquote':
      return <blockquote key={key}>{kids(node, key, ctx)}</blockquote>;
    case 'list':
      return node.ordered ? (
        <ol key={key} start={node.start ?? undefined}>
          {kids(node, key, ctx)}
        </ol>
      ) : (
        <ul key={key}>{kids(node, key, ctx)}</ul>
      );
    case 'listItem':
      return <li key={key}>{kids(node, key, ctx)}</li>;
    case 'link': {
      const href = safeGuideHref(node.url, ctx.anchorHref);
      const inner = kids(node, key, ctx);
      if (!href) return <Fragment key={key}>{inner}</Fragment>;
      return (
        <a key={key} href={href} target="_blank" rel="noreferrer">
          {inner}
        </a>
      );
    }
    case 'image':
      return node.alt ? <Fragment key={key}>{node.alt}</Fragment> : null;
    case 'html':
      return null;
    default:
      // Anything else (a definition, a footnote, a table without the GFM
      // extension) carries children or nothing; render the children as text.
      return 'children' in node ? <Fragment key={key}>{kids(node as { children: RootContent[] }, key, ctx)}</Fragment> : null;
  }
}
