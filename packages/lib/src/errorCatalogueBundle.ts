/**
 * The error catalogue as an app's bundle carries it.
 *
 * `@vaipakam/contracts/error-catalogue` keeps, for every error, more than an
 * app shows: its parameters, where it is declared and who can act on it. The
 * shared decoder (`decodeContractError`) reads only the signature, the name,
 * the message and three marks, and an app loads the catalogue with its first
 * screen. This Vite plugin therefore swaps the catalogue's JSON for a module
 * that carries those fields alone and rebuilds each name from its signature.
 * The generated file stays the one source: nothing here is written by hand.
 *
 * An app that uses the plugin must not read `inputs`, `source` or `actor`
 * from a catalogue row: they are left out.
 */

interface Row {
  signature: string;
  name: string;
  message?: string;
  internal?: boolean;
  shownByName?: boolean;
  walletRepayOpen?: boolean;
}

/** One error in the bundle: selector, signature, message (0 when none is
 *  written) and marks (1 internal, 2 shown by name, 4 wallet repayment open). */
export type PackedError = readonly [selector: string, signature: string, message: string | 0, marks: number];

export function packErrors(errors: Readonly<Record<string, Row>>): PackedError[] {
  return Object.entries(errors).map(([selector, r]) => {
    if (r.signature.slice(0, r.signature.indexOf('(')) !== r.name) throw new Error(`errorCatalogueBundle: ${selector} is named ${r.name}, but its signature is ${r.signature}`);
    return [selector, r.signature, r.message ?? 0, (r.internal ? 1 : 0) | (r.shownByName ? 2 : 0) | (r.walletRepayOpen ? 4 : 0)];
  });
}

/** The inverse of {@link packErrors}. Its own source text goes into the
 *  bundle, so it uses nothing from outside itself. */
export function unpackErrors(packed: readonly PackedError[]): Record<string, Row> {
  return Object.fromEntries(
    packed.map(([selector, signature, message, marks]) => {
      const row: Row = { signature, name: signature.slice(0, signature.indexOf('(')) };
      if (message !== 0) row.message = message;
      if (marks & 1) row.internal = true;
      if (marks & 2) row.shownByName = true;
      if (marks & 4) row.walletRepayOpen = true;
      return [selector, row];
    }),
  );
}

/** The module that stands in for `errorCatalogue.json`. */
export function catalogueModule(json: string): string {
  const { errors } = JSON.parse(json) as { errors: Record<string, Row> };
  const packed = JSON.stringify(JSON.stringify(packErrors(errors)));
  return `${unpackErrors.toString()}\nexport default { errors: /*#__PURE__*/ unpackErrors(JSON.parse(${packed})) };\n`;
}

const FILE = 'errorCatalogue.json';
const VIRTUAL = '\0error-catalogue-bundle';

/** The plugin. `read` returns the generated catalogue's text. */
export function errorCatalogueBundlePlugin(read: () => string) {
  return {
    name: 'vaipakam-error-catalogue-bundle',
    enforce: 'pre' as const,
    resolveId(source: string, importer?: string) {
      return source === `./${FILE}` && importer !== undefined && /[\\/]packages[\\/]contracts[\\/]src[\\/]errorCatalogue\.ts/.test(importer) ? VIRTUAL : null;
    },
    load(id: string) {
      return id === VIRTUAL ? catalogueModule(read()) : null;
    },
  };
}
