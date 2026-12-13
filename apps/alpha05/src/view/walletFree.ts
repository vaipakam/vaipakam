/**
 * #4207 — the build's proof that the read-only link page loads no wallet
 * code. Given the emitted chunks, it walks everything the view entry can
 * load (static and dynamic imports) and names every module that is wallet
 * code: a wallet library, a connector, or this app's own wallet config.
 * The build fails on any. Pure, so the rule is tested.
 */

export interface ChunkInfo {
  fileName: string;
  name: string;
  isEntry: boolean;
  imports: readonly string[];
  dynamicImports: readonly string[];
  moduleIds: readonly string[];
}

const WALLET_MODULE = [
  /[\\/]node_modules[\\/](wagmi|@wagmi|connectkit|@walletconnect|@reown|@coinbase|@metamask|@safe-global|@safe-window)[\\/]/,
  /[\\/]src[\\/]chain[\\/](wagmi|ownRail)\.ts$/,
  /[\\/]src[\\/]chain[\\/]passkey[\\/]/,
  /[\\/]src[\\/]shared[\\/]tx[\\/]/,
];

export function isWalletModule(id: string): boolean {
  return WALLET_MODULE.some((re) => re.test(id));
}

/** The wallet modules the named entry can load; empty means the entry is
 *  wallet-free. Throws when the entry is missing, so a renamed entry cannot
 *  pass the check by not being found. */
export function walletModulesReachedFrom(entryName: string, chunks: readonly ChunkInfo[]): string[] {
  const byFile = new Map(chunks.map((c) => [c.fileName, c]));
  const entry = chunks.find((c) => c.isEntry && c.name === entryName);
  if (!entry) throw new Error(`[wallet-free] no entry chunk named "${entryName}"`);
  const seen = new Set<string>();
  const queue = [entry.fileName];
  const found: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const c = byFile.get(file);
    if (!c) continue;
    for (const id of c.moduleIds) if (isWalletModule(id)) found.push(id);
    queue.push(...c.imports, ...c.dynamicImports);
  }
  return [...new Set(found)].sort();
}
