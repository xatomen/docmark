import type { DocumentSettings } from "@/lib/document/settings";
import type { ResolvedDocumentStyle } from "./types";
import { emToPoints, mmToPoints } from "./units";
import { applySafeAsciiTokenWrapping } from "../text-layout";

type TextRunFactory = (
  text: string,
  style?: { bold?: boolean; fontSize?: number; color?: string },
) => object[];

type PdfPageSize = { width: number; height: number };
type PageCallback = (pageNumber: number, pageCount: number, pageSize: PdfPageSize) => object | null;

export type PdfPageChrome = {
  coverContent: object[];
  header?: PageCallback;
  footer?: PageCallback;
};

const MIN_DECORATION_AREA_MM = 10;
const MIN_COVER_INSET_MM = 12;

function cloneRuns(runs: object[]): object[] {
  return runs.map((run) => ({ ...run }));
}

function displayText(runs: object[]): string {
  return runs.map((run) => {
    const item = run as { text?: unknown };
    return typeof item.text === "string" ? item.text : "";
  }).join("");
}

function graphemeWidth(grapheme: string, fontSize: number): number {
  if (/^\s+$/u.test(grapheme)) return fontSize * 0.36;
  if (/^[\x00-\x7f]+$/u.test(grapheme)) {
    if (/^[ilI.,'`:;!|]+$/u.test(grapheme)) return fontSize * 0.34;
    if (/^[MW@#%&]+$/u.test(grapheme)) return fontSize * 0.9;
    return fontSize * 0.62;
  }
  return fontSize;
}

/** Conservative line estimate for rejecting decoration/cover layouts that would overlap or clip. */
function estimateWrappedLines(text: string, fontSize: number, widthPt: number, context: "cover" | "header" | "footer"): number {
  let lines = 0;
  for (const sourceLine of text.split(/\r\n|\r|\n/u)) {
    const words = sourceLine.match(/\s+|\S+/gu) ?? [""];
    let lineWidth = 0;
    let lineHasText = false;
    for (const word of words) {
      const parts = word.match(/\s+|\S+/gu) ?? [];
      for (const part of parts) {
        const width = [...part].reduce((sum, cluster) => sum + graphemeWidth(cluster, fontSize), 0);
        if (/^\s+$/u.test(part)) {
          if (lineHasText) lineWidth += width;
          continue;
        }
        if (width > widthPt) {
          // Long ASCII identifiers are rendered with break-all. Refuse an
          // oversized non-ASCII token instead of splitting a grapheme cluster.
          if (!/^[\x21-\x7e]+$/u.test(part)) {
            throw new Error(`The ${context} contains an unbreakable Unicode token wider than its safe text area.`);
          }
          lines += Math.max(1, Math.ceil(width / widthPt));
          lineWidth = width % widthPt;
          lineHasText = lineWidth > 0;
          continue;
        }
        if (lineHasText && lineWidth + width > widthPt) {
          lines += 1;
          lineWidth = width;
        } else {
          lineWidth += width;
        }
        lineHasText = true;
      }
    }
    lines += 1;
  }
  return lines;
}

function columnNode(
  x: number,
  y: number,
  width: number,
  alignment: "left" | "center" | "right",
  text: object[],
  style: { font: string; fontSize: number; lineHeight: number; color: string; characterSpacing?: number },
  absolute = true,
) {
  return {
    columns: [{
      width,
      text: cloneRuns(text),
      alignment,
      font: style.font,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      color: style.color,
      ...(style.characterSpacing === undefined ? {} : { characterSpacing: style.characterSpacing }),
      ...(absolute ? { absolutePosition: { x, y } } : {}),
      margin: [0, 0, 0, 0],
    }],
    columnGap: 0,
    margin: absolute ? [0, 0, 0, 0] : [x, y, 0, 0],
  };
}

export function composePdfPageChrome(
  settings: DocumentSettings,
  style: ResolvedDocumentStyle,
  makeTextRuns: TextRunFactory,
  primaryFontFamily: string,
  hasContentPages: boolean,
): PdfPageChrome {
  const { page, tokens, typography } = style;
  const coverContent: object[] = [];
  const cover = settings.cover;
  const coverLeftMm = Math.max(page.marginsMm.left, MIN_COVER_INSET_MM);
  const coverRightMm = Math.max(page.marginsMm.right, MIN_COVER_INSET_MM);
  const coverTopMm = Math.max(page.marginsMm.top, MIN_COVER_INSET_MM);
  const coverBottomMm = Math.max(page.marginsMm.bottom, MIN_COVER_INSET_MM);
  const coverX = mmToPoints(coverLeftMm);
  const coverWidth = page.widthPt - mmToPoints(coverLeftMm + coverRightMm);
  const coverTop = mmToPoints(coverTopMm);
  const coverBottom = page.heightPt - mmToPoints(coverBottomMm);
  const coverHeight = coverBottom - coverTop;
  const baseSize = typography.baseFontSizePt;

  if (cover.enabled) {
    const titleSize = baseSize * 3.8;
    const subtitleSize = baseSize * 1.35;
    const metadataSize = baseSize * 1.05;
    const titleRuns = cover.title ? makeTextRuns(cover.title, { bold: true, fontSize: titleSize, color: tokens.coverTitleColor }) : [];
    const subtitleRuns = cover.subtitle ? makeTextRuns(cover.subtitle, { fontSize: subtitleSize, color: tokens.coverSubtitleColor }) : [];
    const metadataFields = [cover.author, cover.organization, cover.date]
      .filter((value) => value.length > 0)
      .map((value) => makeTextRuns(value, { fontSize: metadataSize, color: tokens.coverMetadataColor }));
    const titleText = displayText(titleRuns);
    const subtitleText = displayText(subtitleRuns);
    const metadataText = metadataFields.map(displayText);
    const titleLines = titleText ? estimateWrappedLines(titleText, titleSize, coverWidth, "cover") : 0;
    const subtitleLines = subtitleText ? estimateWrappedLines(subtitleText, subtitleSize, coverWidth, "cover") : 0;
    const metadataLines = metadataText.reduce((sum, value) => sum + estimateWrappedLines(value, metadataSize, coverWidth, "cover"), 0);
    // Embedded-font metrics give pdfmake a taller line box than the nominal
    // font size. Leave a 30% guard over the requested line-height so measured
    // cover blocks cannot collide when the font's ascent/descent differs.
    const titleHeight = titleLines * titleSize * 1.12 * 1.3;
    const subtitleHeight = subtitleLines * subtitleSize * 1.35 * 1.3;
    const subtitleGap = subtitleText ? emToPoints(1.2, subtitleSize) : 0;
    const metadataHeight = metadataLines * metadataSize * 1.55 * 1.3;
    const mainPadding = coverWidth * 0.08 * 2;
    const metadataBottomPadding = coverWidth * 0.02;
    const mainHeight = titleHeight + subtitleGap + subtitleHeight + (titleText || subtitleText ? mainPadding : 0);
    const estimatedRequiredHeight = mainHeight + metadataHeight + metadataBottomPadding;
    if (estimatedRequiredHeight > coverHeight) {
      throw new Error(`Cover content is too long to fit safely within the selected page size and insets (${Math.ceil(estimatedRequiredHeight)} pt required; ${Math.floor(coverHeight)} pt available; title ${titleLines} lines, subtitle ${subtitleLines}, metadata ${metadataLines}). Shorten the cover text or choose a larger page layout.`);
    }

    let contentNodes = 0;
    if (titleText) {
      const top = coverTop + Math.max(0, (coverHeight - mainHeight - metadataHeight - metadataBottomPadding) / 2) + coverWidth * 0.08;
      coverContent.push(columnNode(coverX, top, coverWidth, "center", applySafeAsciiTokenWrapping(titleRuns, coverWidth, titleSize), {
        font: primaryFontFamily, fontSize: titleSize, lineHeight: 1.12,
        color: tokens.coverTitleColor, characterSpacing: -0.025 * titleSize,
      }));
      contentNodes += 1;
    }
    if (subtitleText) {
      const top = coverTop + Math.max(0, (coverHeight - mainHeight - metadataHeight - metadataBottomPadding) / 2)
        + coverWidth * 0.08 + titleHeight + subtitleGap;
      coverContent.push(columnNode(coverX, top, coverWidth, "center", applySafeAsciiTokenWrapping(subtitleRuns, coverWidth, subtitleSize), {
        font: primaryFontFamily, fontSize: subtitleSize, lineHeight: 1.35, color: tokens.coverSubtitleColor,
      }));
      contentNodes += 1;
    }
    let metadataTop = coverBottom - metadataBottomPadding - metadataHeight;
    for (const runs of metadataFields) {
      const text = displayText(runs);
      const lines = estimateWrappedLines(text, metadataSize, coverWidth, "cover");
      coverContent.push(columnNode(coverX, metadataTop, coverWidth, "center", applySafeAsciiTokenWrapping(runs, coverWidth, metadataSize), {
        font: primaryFontFamily, fontSize: metadataSize, lineHeight: 1.55, color: tokens.coverMetadataColor,
      }));
      metadataTop += lines * metadataSize * 1.55 * 1.3;
      contentNodes += 1;
    }
    if (contentNodes === 0) {
      // Keep the explicitly enabled, entirely empty cover as one physical page.
      // An empty text run still asks pdfmake for defaultStyle.font. A no-op
      // canvas keeps the physical cover page without loading a font asset.
      coverContent.push({ canvas: [], absolutePosition: { x: coverX, y: coverTop } });
    }
  }

  const decoration = (kind: "header" | "footer"): PageCallback | undefined => {
    if (!hasContentPages) return undefined;
    const configured = settings[kind];
    if (!configured.enabled || configured.text.length === 0) return undefined;
    const marginMm = kind === "header" ? page.marginsMm.top : page.marginsMm.bottom;
    const areaMm = Math.max(marginMm, MIN_DECORATION_AREA_MM);
    if (marginMm < MIN_DECORATION_AREA_MM) {
      throw new Error(`The ${kind} cannot be placed safely with a margin below ${MIN_DECORATION_AREA_MM} mm; increase that margin or disable the ${kind}.`);
    }
    const areaPt = mmToPoints(areaMm);
    const fontSize = baseSize;
    const textRuns = makeTextRuns(configured.text, { fontSize, color: "#686c64" });
    const text = displayText(textRuns);
    const slotWidth = page.contentWidthPt / 3;
    const lines = estimateWrappedLines(text, fontSize, slotWidth, kind);
    const textHeight = lines * fontSize * typography.lineHeight * 1.3;
    if (textHeight > areaPt) {
      throw new Error(`The ${kind} text needs about ${Math.ceil(textHeight)} pt but its ${areaMm} mm physical area is too small. Shorten the text or increase the ${kind} margin.`);
    }
    const leftPt = page.marginsPt[0];
    const slot = configured.alignment === "left" ? 0 : configured.alignment === "center" ? 1 : 2;
    const x = leftPt + slot * slotWidth;
    const y = (areaPt - textHeight) / 2;
    const wrappedRuns = applySafeAsciiTokenWrapping(textRuns, slotWidth, fontSize);
    const preparedStyle = {
      font: primaryFontFamily,
      fontSize,
      lineHeight: typography.lineHeight,
      color: "#686c64",
    };
    return (pageNumber) => {
      if (settings.cover.enabled && pageNumber === 1) return null;
      return columnNode(x, y, slotWidth, configured.alignment, wrappedRuns, preparedStyle, false);
    };
  };

  return { coverContent, header: decoration("header"), footer: decoration("footer") };
}
