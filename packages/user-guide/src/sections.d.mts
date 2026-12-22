export declare const SUMMARY_MAX: number;

export interface GuideSection {
  /** The anchor id, the same in every language. */
  anchor: string;
  /** The heading text, in the file's language. */
  heading: string;
  /** 2 for a chapter, 3 for a section. */
  depth: 2 | 3;
  /** The heading's line. */
  line: number;
  /** Source offsets of the section (anchor marker to the next section of the same or a higher level). */
  start: number;
  end: number;
  /** The summary paragraph's text, or null when the section has none yet. */
  summary: string | null;
  /** The canonical statement ids the section names. */
  statements: string[];
}

export interface GuideError {
  line: number;
  message: string;
}

export declare function anchorOf(node: unknown): string | null;
export declare function parseGuide(text: string): { sections: GuideSection[]; errors: GuideError[] };
export declare function sectionMarkdown(text: string, anchor: string): string | undefined;
export declare function headingDepths(text: string): number[];
export declare function guideFileName(file: string): { mode: 'Basic' | 'Advanced'; locale: string } | null;
