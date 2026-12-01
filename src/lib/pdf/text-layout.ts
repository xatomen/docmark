type TextRun = Record<string, unknown> & { text: string };

const NARROW_ASCII = /^[ilI.,'`:;!|]+$/u;
const WIDE_ASCII = /^[MW@#%&]+$/u;

export function estimateAsciiTextWidthPt(value: string, fontSizePt: number): number {
  const units = [...value].reduce((sum, character) => {
    if (NARROW_ASCII.test(character)) return sum + 0.34;
    if (WIDE_ASCII.test(character)) return sum + 0.9;
    return sum + 0.68;
  }, 0);
  // A small safety factor accounts for bold faces and their font metric variance.
  return units * fontSizePt * 1.08;
}

/**
 * Ask pdfmake to break only oversized ASCII tokens. Its break-all implementation
 * iterates Unicode code points, so applying it to a mixed run can split combining
 * sequences and grapheme clusters.
 */
export function applySafeAsciiTokenWrapping(
  runs: object[],
  availableWidthPt: number,
  defaultFontSizePt: number,
): object[] {
  return runs.flatMap((input) => {
    const run = input as TextRun;
    if (typeof run.text !== "string" || !run.text) return [input];
    const parts = run.text.match(/\s+|[^\s]+/gu) ?? [run.text];
    const fontSizePt = typeof run.fontSize === "number" ? run.fontSize : defaultFontSizePt;
    const breakable = parts.filter((part) => /^[\x21-\x7e]+$/u.test(part)
      // pdfmake already has legal break opportunities after literal hyphens;
      // break-all would split short semantic segments such as cover markers.
      && !part.includes("-")
      && estimateAsciiTextWidthPt(part, fontSizePt) > availableWidthPt);
    if (breakable.length === 0) return [input];
    const output: object[] = [];
    let ordinaryText = "";
    const flushOrdinary = () => {
      if (ordinaryText) output.push({ ...run, text: ordinaryText });
      ordinaryText = "";
    };
    for (const part of parts) {
      const eligible = /^[\x21-\x7e]+$/u.test(part);
      if (eligible && !part.includes("-") && estimateAsciiTextWidthPt(part, fontSizePt) > availableWidthPt) {
        flushOrdinary();
        output.push({ ...run, text: part, wordBreak: "break-all" });
      } else ordinaryText += part;
    }
    flushOrdinary();
    return output;
  });
}

function estimateConservativeTokenWidthPt(token: string, fontSizePt: number): number {
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(token);
  let width = 0;
  for (const { segment } of graphemes) {
    if (/^[\x21-\x7e]+$/u.test(segment)) width += estimateAsciiTextWidthPt(segment, fontSizePt);
    else width += fontSizePt * 1.15;
  }
  return width;
}

function canWrapBetweenEastAsianGraphemes(token: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(token);
}

/** Throws rather than allowing a long, non-ASCII unbroken word to overflow a cell. */
export function assertUnicodeTokensFit(value: string, availableWidthPt: number, fontSizePt: number, context: string): void {
  for (const token of value.split(/\s+/u)) {
    if (!token || /^[\x00-\x7f]*$/u.test(token) || canWrapBetweenEastAsianGraphemes(token)) continue;
    // A normal line break can occur at a literal hyphen. Check each resulting word
    // independently and preserve the hyphen in the source text.
    for (const segment of token.split("-")) {
      if (!segment || /^[\x00-\x7f]*$/u.test(segment)) continue;
      if (estimateConservativeTokenWidthPt(segment, fontSizePt) > availableWidthPt) {
        throw new Error(`The ${context} contains an unbreakable Unicode token wider than its safe text area.`);
      }
    }
  }
}
