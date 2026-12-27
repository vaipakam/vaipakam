/** One piece of a guide: its anchor ('' for the text before the first) and its text. */
export interface Segment {
  readonly key: string;
  readonly text: string;
}
export declare const PREAMBLE: '';
export declare function segments(text: string): Segment[];
export declare function joinSegments(segs: readonly Segment[]): string;
/** The English sections `translated` does not have yet, by key, in order. */
export declare function untranslatedKeys(english: string, translated: string): string[];
/** A language's edition as a reader gets it: English where a section is not translated yet. */
export declare function completeGuide(english: string, translated: string): string;
/** Every guide file as a reader gets it, under the same keys (paths ending in `<Mode>.<locale>.md`). */
export declare function completeGuides(files: Readonly<Record<string, string>>): Record<string, string>;
