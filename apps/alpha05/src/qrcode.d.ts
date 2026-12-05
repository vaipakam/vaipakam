/** The one call this app makes of `qrcode` (#4204), which ships no types. */
declare module 'qrcode' {
  export function toString(
    text: string,
    options: { type: 'svg'; errorCorrectionLevel?: 'L' | 'M' | 'Q' | 'H'; margin?: number; color?: { dark?: string; light?: string } },
  ): Promise<string>;
}
