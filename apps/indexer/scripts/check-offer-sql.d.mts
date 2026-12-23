/** Types for `check-offer-sql.mjs` (Codex #4884 r5), for its suite. */
export declare const ROOTS: readonly string[];
export declare const PUBLIC_MARKER: RegExp;
export declare const TERM_MARKER: RegExp;
/** Every statement in `text` (file `name`) that breaks a rule. */
export declare function scanSource(name: string, text: string): string[];
/** Every breach in the tree. */
export declare function scanTree(roots?: readonly string[]): string[];
