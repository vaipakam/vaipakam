/** Types for `check-offer-term-reads.mjs` (#4734), for the suites that run it. */
export declare const FIELDS: readonly { term: string; date: string; side: string }[];
export declare const TERM_RULE: ReadonlySet<string>;
export declare const MARKER: RegExp;
export declare const RESOLVED: RegExp;
/** Every offending read and offer shape in the program built from `tsconfig`. */
export declare function check(tsconfig: string): string[];
