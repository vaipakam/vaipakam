/**
 * Each page's text loads with the page (#4587).
 *
 * `copy.ts` is one file, so a bundler puts all of it on the first screen.
 * This Vite plugin splits it by its top-level blocks (`shell`, `repay`, …)
 * without splitting the file: every module that names a key of a block
 * (`'repay.title'`, `` `inbox.${kind}` ``) or reads one (`copy.flow.…`)
 * imports that block, and the bundler then puts each block where its readers
 * are. In a built or served app `copy` starts empty and each block adds
 * itself as it loads; the unit tests read `copy.ts` as it is written.
 *
 * What a module must do: name its keys with the block's name in the text. A
 * key whose block is a variable (`` `${prefix}.chainFound` ``) is found only
 * when the module that passes the block's name also names one of its keys;
 * `copyBlocks.test.ts` lists the places that do this. A block that was not
 * loaded throws by name (`copyEntry`), never a blank line.
 */
import { runnerImport, type Plugin } from 'vite';
import type { Copy } from '../shared/copy/tiers';

type Node = Copy | { readonly [k: string]: Node };
type Catalog = Readonly<Record<string, Node>>;

const BLOCK = '\0copy-block:';
const CODE_FILE = /[\\/]src[\\/].*\.tsx?$/;

const isCopy = (n: Node): n is Copy => typeof (n as Copy).tier === 'string' && typeof (n as Copy).text === 'string';

/** The blocks `code` names a key of, among `blocks`, in the file's order. */
export function blocksNamedIn(code: string, blocks: readonly string[]): string[] {
  const known = new Set(blocks);
  const found = new Set<string>();
  for (const m of code.matchAll(/(?:['"`]|\bcopy\s*\.\s*)([A-Za-z0-9_$]+)(?=\.|\b)/g)) {
    const key = m[1]!;
    if (!known.has(key)) continue;
    // A quoted block name alone is not a key; `copy.block` is a read.
    if (m[0].startsWith('copy') || code[m.index + m[0].length] === '.') found.add(key);
  }
  return blocks.filter((b) => found.has(b));
}

/** One block as source, its entries through the tier helpers. */
export function blockSource(node: Node): string {
  if (isCopy(node)) return `${node.tier}(${[node.text, node.guide].filter((x) => x !== undefined).map((x) => JSON.stringify(x)).join(',')})`;
  return `{${Object.entries(node).map(([k, v]) => `${JSON.stringify(k)}:${blockSource(v)}`).join(',')}}`;
}

export function copyBlocksPlugin(file: string, tiersFile: string): Plugin {
  let catalog: Promise<Catalog> | null = null;
  const read = () => (catalog ??= runnerImport<{ copy: Catalog }>(file, { configFile: false, logLevel: 'error' }).then((r) => r.module.copy));
  const isCatalog = (id: string) => id.split('?')[0]!.replaceAll('\\', '/') === file.replaceAll('\\', '/');
  return {
    name: 'alpha05-copy-blocks',
    // After TypeScript: comments and type-only imports are gone.
    enforce: 'post',
    resolveId(id) {
      return id.startsWith(BLOCK) ? id : null;
    },
    async load(id) {
      if (!id.startsWith(BLOCK)) return null;
      this.addWatchFile(file);
      const name = id.slice(BLOCK.length);
      const block = (await read())[name];
      if (block === undefined) this.error(`[copy-blocks] copy.ts has no block "${name}"`);
      return {
        code: `import { copy } from ${JSON.stringify(file)};\nimport { A, B, C } from ${JSON.stringify(tiersFile)};\ncopy[${JSON.stringify(name)}] = ${blockSource(block)};\n`,
        moduleSideEffects: true,
      };
    },
    async transform(code, id) {
      // The app gets an empty catalog; each block fills its own part.
      if (isCatalog(id)) return { code: 'export const copy = {};', map: null };
      if (!CODE_FILE.test(id.split('?')[0]!)) return null;
      const named = blocksNamedIn(code, Object.keys(await read()));
      if (named.length === 0) return null;
      // On the first line, so every later line keeps its number.
      return { code: named.map((b) => `import ${JSON.stringify(BLOCK + b)};`).join('') + code, map: null };
    },
    watchChange(id) {
      if (isCatalog(id)) catalog = null;
    },
    hotUpdate({ file: changed, server }) {
      if (!isCatalog(changed)) return;
      catalog = null;
      server.moduleGraph.invalidateAll();
      server.ws.send({ type: 'full-reload' });
      return [];
    },
  };
}
