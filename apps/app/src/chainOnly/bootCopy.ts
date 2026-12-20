/**
 * #4431 — the notices the chain-only copy shows when it does not start, and
 * the slow-start notice its page shows when the app has not loaded.
 *
 * They render BEFORE the app's language detection, which reads a cookie and
 * browser storage, and the copy touches no storage until it knows it has an
 * origin of its own. So they are fixed English text, not translated keys.
 */
export const BOOT_COPY = {
  framedTitle: 'This copy does not run inside another page',
  framedBody:
    'Another page has loaded this copy of the app inside itself. Open the copy on its own to use it.',
  framedLink: 'Open this copy on its own',
  pathTitle: 'Open this copy at its own address',
  pathBody:
    'This address gives the copy the same browser storage as other content on the same host, so the copy does not start here. Open it at an address of its own: a subdomain address of the form <content id>.ipfs.<gateway host>, a local IPFS node, or a browser that opens ipfs:// links. The website and the release notes of each release give the subdomain address.',
  slowHint: 'This is taking longer than it should. Check your connection and reload.',
  slowReload: 'Reload',
} as const;
