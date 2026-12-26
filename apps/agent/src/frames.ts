/**
 * Phase 9.B — Farcaster Frames.
 *
 * Embeddable interactive cards for the Farcaster network. Lets users
 * check any wallet's active Vaipakam loans across every supported
 * chain without leaving their feed.
 *
 * Routes (added to the existing hf-watcher worker):
 *
 *   GET  /frames/active-loans         — initial Frame: text input + Check button
 *   POST /frames/active-loans         — handle button click; render result Frame
 *   GET  /frames/active-loans/image   — SVG image for the result Frame
 *
 * Frame spec: https://docs.farcaster.xyz/learn/what-is-farcaster/frames
 *
 * Reference UX: paste a wallet address → see "X active loans, lowest
 * HF: Y", with every network that could not be read named, + a deep-link to the Vaipakam dApp's NFT Verifier (which is
 * the existing per-token verification surface this Frame complements
 * with a per-wallet aggregate view).
 */

import { createPublicClient, http, type Address } from 'viem';
import { MetricsFacetABI, RiskFacetABI } from '@vaipakam/contracts/abis';
import type { Env } from './env';
import { getDeployedNetworks } from './env';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { redactedError } from '@vaipakam/lib/errorDescription';

/** A Farcaster Frame action: the untrusted fields plus the signed
 *  `trustedData` message (#2756). */
const MAX_FRAME_POST_BYTES = 16 * 1024;

// Diamond ABIs sourced from `@vaipakam/contracts/abis` — the same
// per-facet JSONs the indexer Worker imports. Avoids the
// hand-typed-string drift that bit the v1 of this file: it called
// the function `getActiveLoansByUser` which doesn't exist on the
// Diamond (the actual selector is `getUserActiveLoans` on
// MetricsFacet — word-order swap silently reverted every Frame
// hit). Importing the compiled ABI makes a typo a compile-time
// failure instead of a runtime FunctionDoesNotExist.
const DIAMOND_FRAME_LOANS_ABI = MetricsFacetABI;
const DIAMOND_FRAME_RISK_ABI = RiskFacetABI;

/** What an error card can say. Its picture is drawn from its address, which
 *  anyone can write, so the address carries a name from this list and never
 *  the words. */
const FRAME_ERRORS = {
  payload: 'Invalid Frame payload.',
  address: 'Address must be a 0x-prefixed 40-character hex string.',
  outdated: 'This card is out of date.',
} as const;
type FrameError = keyof typeof FRAME_ERRORS;

const HEX_ADDR = /^0x[0-9a-fA-F]{40}$/;

interface FramePostBody {
  untrustedData?: {
    inputText?: string;
    buttonIndex?: number;
    fid?: number;
  };
}

/** What one network said about the wallet. */
export type NetworkLoans =
  /** It answered: how many active loans, the lowest Health Factor read,
   *  and how many of the loans gave none. */
  | { chain: string; read: true; count: number; lowestHf: number | null; withoutHf: number }
  /** It could not be read, so it says nothing about the wallet. */
  | { chain: string; read: false };

/** What the card may say, over every network Vaipakam is on. A network
 *  that was not read is never counted as one with no loans. */
export interface LoansSummary {
  count: number;
  lowestHf: string | null;
  withoutHf: number;
  breakdown: { chain: string; count: number }[];
  /** Names of the networks that could not be read. */
  unread: string[];
  /** No network was read, so there is no figure at all. */
  nothingRead: boolean;
}

export function summariseLoans(networks: readonly NetworkLoans[]): LoansSummary {
  const read = networks.filter((n) => n.read);
  const hfs = read.flatMap((n) => (n.lowestHf === null ? [] : [n.lowestHf]));
  return {
    count: read.reduce((sum, n) => sum + n.count, 0),
    lowestHf: hfs.length === 0 ? null : Math.min(...hfs).toFixed(2),
    withoutHf: read.reduce((sum, n) => sum + n.withoutHf, 0),
    breakdown: read.flatMap((n) => (n.count > 0 ? [{ chain: n.chain, count: n.count }] : [])),
    unread: networks.flatMap((n) => (n.read ? [] : [n.chain])),
    nothingRead: read.length === 0,
  };
}

/** The card's own sentences: the headline and the lines under it. The
 *  description and the image both use them, so the two cannot differ. */
export function loansWords(s: LoansSummary): { headline: string; notes: string[] } {
  if (s.nothingRead) {
    return {
      headline: "Couldn't check this wallet",
      notes: [
        'No network could be read just now. Try again shortly.',
        ...(s.unread.length > 0 ? [`Not read: ${s.unread.join(', ')}.`] : []),
      ],
    };
  }
  const loans = `active loan${s.count === 1 ? '' : 's'}`;
  const partial = s.unread.length > 0;
  const notes: string[] = [];
  if (s.count > 0 && s.withoutHf > 0) {
    notes.push(`${s.withoutHf} of them gave no Health Factor`);
  }
  if (partial) notes.push(`Not read: ${s.unread.join(', ')}. There may be more loans there.`);
  if (s.count === 0) {
    return partial
      ? { headline: 'No active loans on the networks read', notes }
      : { headline: 'No active loans', notes: ['This wallet has no open Vaipakam positions.'] };
  }
  return { headline: partial ? `At least ${s.count} ${loans}` : `${s.count} ${loans}`, notes };
}

/**
 * GET /frames/active-loans — initial Frame card with a text input
 * for the wallet address and a single Check button.
 */
export function handleActiveLoansFrameInitial(
  req: Request,
  env: Env,
): Response {
  const baseUrl = _baseUrl(req);
  const html = _frameHtml({
    title: 'Vaipakam — Active Loans Check',
    description: 'Paste any wallet to see its active Vaipakam loans + lowest Health Factor across every supported chain.',
    image: `${baseUrl}/frames/active-loans/image?state=initial`,
    inputPlaceholder: 'Wallet address (0x...)',
    buttons: [{ label: 'Check loans' }],
    postUrl: `${baseUrl}/frames/active-loans`,
    frontendOrigin: env.FRONTEND_ORIGIN.split(',')[0] ?? 'https://vaipakam.com',
  });
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/**
 * POST /frames/active-loans — handle the button click. Read cross-
 * chain active loans for the address in `inputText`; render a result
 * Frame with the count, lowest HF, and a "View on Vaipakam" link.
 */
export async function handleActiveLoansFramePost(
  req: Request,
  env: Env,
): Promise<Response> {
  const baseUrl = _baseUrl(req);
  const read = await readJsonBody(req, MAX_FRAME_POST_BYTES);
  if (!read.ok) return _errorFrame(baseUrl, env, 'payload');
  const body = read.value as FramePostBody;
  const inputText = (body.untrustedData?.inputText ?? '').trim();
  if (!HEX_ADDR.test(inputText)) {
    return _errorFrame(baseUrl, env, 'address');
  }
  const wallet = inputText as Address;

  // Every network Vaipakam is on, in parallel: one this service has no
  // way to read is named as not read, like one that failed to answer.
  const summary = summariseLoans(
    await Promise.all(getDeployedNetworks(env).map((n) => readNetworkLoans(n, wallet))),
  );
  const { headline, notes } = loansWords(summary);

  const imageQs = new URLSearchParams({
    state: 'result',
    addr: wallet,
    count: String(summary.count),
    withoutHf: String(summary.withoutHf),
    nothingRead: summary.nothingRead ? '1' : '0',
    // `name|name`, the networks not read; always present, so an image
    // address without it is not one of these cards.
    unread: summary.unread.join('|'),
    // `name:count|name:count`, for the image renderer.
    breakdown: summary.breakdown.map((b) => `${b.chain}:${b.count}`).join('|'),
  });
  if (summary.lowestHf !== null) imageQs.set('hf', summary.lowestHf);

  const frontendOrigin =
    env.FRONTEND_ORIGIN.split(',')[0] ?? 'https://vaipakam.com';

  // The positions page reads each network again, so it is also the next
  // step when some of them could not be read here.
  const buttons = summary.count === 0 && summary.unread.length === 0
    ? [
        { label: 'Check another wallet' },
        { label: 'Open Vaipakam', action: `${frontendOrigin}/` },
      ]
    : [
        { label: 'Check another wallet' },
        // The public position lookup is the natural drill-in for this
        // Frame's wallet aggregate: `/positions/wallet/<address>` lists
        // the wallet's Vaipakam positions on every network, each re-read
        // on chain, with no wallet connection (#4358). The address is
        // the one this Frame already validated, so the link names it
        // rather than asking the reader to paste it again.
        {
          label: 'See these positions',
          action: `${frontendOrigin}/positions/wallet/${wallet}`,
        },
      ];

  const html = _frameHtml({
    title: 'Vaipakam — Active Loans Result',
    description: [
      `Wallet ${wallet.slice(0, 6)}…${wallet.slice(-4)}: ${headline}`,
      ...(summary.lowestHf !== null ? [`Lowest Health Factor read: ${summary.lowestHf}`] : []),
      ...notes,
    ]
      .map((line) => line.replace(/\.$/, ''))
      .join('. ')
      .concat('.'),
    image: `${baseUrl}/frames/active-loans/image?${imageQs.toString()}`,
    // Keep the input visible so users can paste another address
    // without restarting from the initial Frame.
    inputPlaceholder: 'Another wallet address (0x...)',
    buttons,
    postUrl: `${baseUrl}/frames/active-loans`,
    frontendOrigin,
  });
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/** Read one network's active loans for `wallet`. Never throws. */
async function readNetworkLoans(
  chain: { name: string; rpc: string | undefined; diamond: string },
  wallet: Address,
): Promise<NetworkLoans> {
  if (!chain.rpc) return { chain: chain.name, read: false };
  const client = createPublicClient({ transport: http(chain.rpc) });
  let loanIds: readonly bigint[];
  try {
    loanIds = (await client.readContract({
      address: chain.diamond as Address,
      abi: DIAMOND_FRAME_LOANS_ABI,
      functionName: 'getUserActiveLoans',
      args: [wallet],
    })) as readonly bigint[];
  } catch (err) {
    console.error(`[frames] chain=${chain.name}`, redactedError(err));
    return { chain: chain.name, read: false };
  }
  // HF reads are individual calls — for typical wallets this is small;
  // for whales we'd want multicall.
  let lowestHf: number | null = null;
  let withoutHf = 0;
  for (const id of loanIds) {
    try {
      const hfRaw = (await client.readContract({
        address: chain.diamond as Address,
        abi: DIAMOND_FRAME_RISK_ABI,
        functionName: 'calculateHealthFactor',
        args: [id],
      })) as bigint;
      const hf = Number(hfRaw) / 1e18;
      if (lowestHf === null || hf < lowestHf) lowestHf = hf;
    } catch {
      // A loan whose collateral has no price reverts here, and a failed
      // read lands here too. Either way the loan counts, and the card
      // says how many gave no Health Factor.
      withoutHf += 1;
    }
  }
  return { chain: chain.name, read: true, count: loanIds.length, lowestHf, withoutHf };
}

/** The wallet and summary back out of an image address, or `null` when it is
 *  not one a result card writes. Every word drawn is ours: a network is one
 *  of `networks`, named at most once, and the wallet is an address. */
function resultFromQuery(
  q: URLSearchParams,
  networks: readonly string[],
): { wallet: string; summary: LoansSummary } | null {
  const wallet = q.get('addr') ?? '';
  if (!HEX_ADDR.test(wallet)) return null;
  const whole = (name: string): number | null => {
    const v = q.get(name);
    return v !== null && /^\d{1,9}$/.test(v) ? Number(v) : null;
  };
  const count = whole('count');
  const withoutHf = whole('withoutHf');
  const nothingRead = q.get('nothingRead');
  const unread = q.get('unread');
  if (count === null || withoutHf === null || unread === null) return null;
  if (nothingRead !== '0' && nothingRead !== '1') return null;
  const hf = q.get('hf');
  const names = (list: string) => list.split('|').filter((n) => n !== '');
  const unreadNames = names(unread);
  const breakdown = names(q.get('breakdown') ?? '').map((part) => {
    const at = part.lastIndexOf(':');
    const n = part.slice(at + 1);
    return { chain: part.slice(0, Math.max(at, 0)), count: /^\d{1,9}$/.test(n) ? Number(n) : NaN };
  });
  const named = [...unreadNames, ...breakdown.map((b) => b.chain)];
  if (named.some((n) => !networks.includes(n)) || new Set(named).size !== named.length) return null;
  if (breakdown.some((b) => Number.isNaN(b.count))) return null;
  return {
    wallet,
    summary: {
      count,
      withoutHf,
      nothingRead: nothingRead === '1',
      lowestHf: hf !== null && /^\d{1,21}(\.\d{1,2})?$/.test(hf) ? hf : null,
      unread: unreadNames,
      breakdown,
    },
  };
}

/**
 * GET /frames/active-loans/image — SVG image for the Frame card.
 * Stateless: renders from the query string passed by the Frame's
 * own metadata. Most Farcaster clients accept image/svg+xml.
 */
export function handleActiveLoansFrameImage(req: Request, env: Env): Response {
  const url = new URL(req.url);
  const state = url.searchParams.get('state') ?? 'initial';
  const err = url.searchParams.get('err') ?? '';

  let svg: string;
  if (state === 'error') {
    svg = _errorSvg(Object.hasOwn(FRAME_ERRORS, err) ? (err as FrameError) : 'outdated');
  } else if (state === 'initial') {
    svg = _initialSvg();
  } else {
    const result = resultFromQuery(url.searchParams, getDeployedNetworks(env).map((n) => n.name));
    svg = result ? _resultSvg(result.wallet, result.summary) : _errorSvg('outdated');
  }

  return new Response(svg, {
    status: 200,
    headers: {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'public, max-age=60',
    },
  });
}

// ─── HTML / SVG renderers ────────────────────────────────────────

interface FrameHtmlInput {
  title: string;
  description: string;
  image: string;
  inputPlaceholder?: string;
  buttons: Array<{ label: string; action?: string }>;
  postUrl: string;
  frontendOrigin: string;
}

function _frameHtml(input: FrameHtmlInput): string {
  const buttonTags = input.buttons
    .map((b, i) => {
      const idx = i + 1;
      const labelTag = `<meta property="fc:frame:button:${idx}" content="${_esc(b.label)}"/>`;
      if (b.action) {
        return (
          labelTag +
          `<meta property="fc:frame:button:${idx}:action" content="link"/>` +
          `<meta property="fc:frame:button:${idx}:target" content="${_esc(b.action)}"/>`
        );
      }
      return labelTag;
    })
    .join('\n    ');
  const inputTag = input.inputPlaceholder
    ? `<meta property="fc:frame:input:text" content="${_esc(input.inputPlaceholder)}"/>`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta property="og:title" content="${_esc(input.title)}" />
    <meta property="og:description" content="${_esc(input.description)}" />
    <meta property="og:image" content="${_esc(input.image)}" />
    <meta property="fc:frame" content="vNext" />
    <meta property="fc:frame:image" content="${_esc(input.image)}" />
    <meta property="fc:frame:image:aspect_ratio" content="1.91:1" />
    ${inputTag}
    ${buttonTags}
    <meta property="fc:frame:post_url" content="${_esc(input.postUrl)}" />
    <title>${_esc(input.title)}</title>
  </head>
  <body>
    <p>${_esc(input.description)}</p>
    <p><a href="${_esc(input.frontendOrigin)}/">Open Vaipakam</a></p>
  </body>
</html>`;
}

function _initialSvg(): string {
  return _svgFrame([
    { y: 100, size: 36, weight: 700, text: 'Vaipakam', color: '#ffffff' },
    { y: 160, size: 28, weight: 600, text: 'Active Loans Check', color: '#a5b4fc' },
    { y: 280, size: 20, weight: 400, text: 'Paste any wallet address.', color: '#e5e7eb' },
    { y: 320, size: 20, weight: 400, text: 'See active Vaipakam loans across every chain', color: '#e5e7eb' },
    { y: 350, size: 20, weight: 400, text: 'plus the lowest Health Factor.', color: '#e5e7eb' },
    { y: 530, size: 16, weight: 400, text: 'Vault-to-vault lending at a fixed rate and term.', color: '#9ca3af' },
  ]);
}

function _errorSvg(err: FrameError): string {
  return _svgFrame([
    { y: 140, size: 32, weight: 700, text: 'Vaipakam — Error', color: '#ef4444' },
    { y: 280, size: 22, weight: 400, text: FRAME_ERRORS[err], color: '#e5e7eb' },
    { y: 350, size: 20, weight: 400, text: 'Try again with a 0x-prefixed wallet address.', color: '#9ca3af' },
  ]);
}

function _resultSvg(address: string, summary: LoansSummary): string {
  const short = `${address.slice(0, 6)}…${address.slice(-4)}`;
  const { headline, notes } = loansWords(summary);
  const complete = !summary.nothingRead && summary.unread.length === 0;
  const lines: SvgLine[] = [
    { y: 90, size: 28, weight: 700, text: 'Vaipakam — Active Loans', color: '#ffffff' },
    { y: 145, size: 20, weight: 500, text: short, color: '#a5b4fc' },
    {
      y: 230,
      size: summary.count > 0 ? 52 : 30,
      weight: 800,
      text: headline,
      // Green only when every network was read and none has a loan.
      color: summary.count > 0 ? '#ffffff' : complete ? '#10b981' : '#f59e0b',
    },
  ];
  let y = 300;
  if (summary.lowestHf !== null) {
    const hfNum = parseFloat(summary.lowestHf);
    const color = hfNum < 1 ? '#ef4444' : hfNum < 1.5 ? '#f59e0b' : '#10b981';
    lines.push({ y, size: 24, weight: 600, text: `Lowest Health Factor read: ${summary.lowestHf}`, color });
    y += 45;
  }
  for (const note of notes) {
    // Wrapped, never cut: a note can name every network not read.
    for (const text of _wrap(note, 90)) {
      lines.push({ y, size: 18, weight: 400, text, color: '#e5e7eb' });
      y += 26;
    }
  }
  y += 15;
  for (const { chain, count } of summary.breakdown.slice(0, 4)) {
    lines.push({
      y,
      size: 18,
      weight: 400,
      text: `${chain}: ${count} loan${count === 1 ? '' : 's'}`,
      color: '#9ca3af',
    });
    y += 28;
  }
  const unlisted = summary.breakdown.length - 4;
  if (unlisted > 0) {
    lines.push({ y, size: 18, weight: 400, text: `and on ${unlisted} more network${unlisted === 1 ? '' : 's'}`, color: '#9ca3af' });
  }
  lines.push({
    y: 565,
    size: 14,
    weight: 400,
    text: 'vaipakam.com — vault-to-vault lending on-chain',
    color: '#6b7280',
  });
  return _svgFrame(lines);
}

interface SvgLine {
  y: number;
  size: number;
  weight: number;
  text: string;
  color: string;
}

function _svgFrame(lines: SvgLine[]): string {
  // 1.91:1 aspect ratio at 1146×600 — Farcaster's recommended size.
  const w = 1146;
  const h = 600;
  const textTags = lines
    .map(
      (l) =>
        `<text x="50%" y="${l.y}" text-anchor="middle" font-family="-apple-system, system-ui, sans-serif" font-size="${l.size}" font-weight="${l.weight}" fill="${l.color}">${_esc(l.text)}</text>`,
    )
    .join('\n  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0f0f0f"/>
      <stop offset="100%" stop-color="#1a1a2e"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect x="0" y="0" width="${w}" height="6" fill="#4f46e5"/>
  ${textTags}
</svg>`;
}

// ─── Helpers ─────────────────────────────────────────────────────

function _baseUrl(req: Request): string {
  const url = new URL(req.url);
  return `${url.protocol}//${url.host}`;
}

function _errorFrame(baseUrl: string, env: Env, err: FrameError): Response {
  const html = _frameHtml({
    title: 'Vaipakam — Error',
    description: FRAME_ERRORS[err],
    image: `${baseUrl}/frames/active-loans/image?state=error&err=${err}`,
    inputPlaceholder: 'Try again — 0x address',
    buttons: [{ label: 'Retry' }],
    postUrl: `${baseUrl}/frames/active-loans`,
    frontendOrigin: env.FRONTEND_ORIGIN.split(',')[0] ?? 'https://vaipakam.com',
  });
  return new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

function _esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Break `s` into lines of at most `max` characters, at spaces. */
function _wrap(s: string, max: number): string[] {
  const out: string[] = [];
  for (const word of s.split(' ')) {
    const last = out[out.length - 1];
    if (last !== undefined && last.length + 1 + word.length <= max) out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  return out;
}
