import {
  getMarginValidationError,
  getPageDimensions,
  MAX_PAGE_MARGIN_MM,
  type DocumentSettings,
} from "@/lib/document/settings";
import { DEFAULT_DOCUMENT_SETTINGS } from "@/lib/document/settings";
import { resolvePdfThemeTokens } from "./theme-tokens";
import { emToPoints, mmToPoints, remToPoints } from "./units";
import type { PdfHeadingStyle, ResolvedDocumentStyle } from "./types";

export const MIN_USABLE_CONTENT_MM = 20;

/** Resolve repository settings into conservative PDF values without a renderer, DOM, or editor state. */
export function resolveDocumentStyle(settings: DocumentSettings): ResolvedDocumentStyle {
  if (!(settings.pageSize === "a4" || settings.pageSize === "letter")
    || !(settings.orientation === "portrait" || settings.orientation === "landscape")) {
    throw new Error("Invalid native PDF page size or orientation.");
  }
  const dimensions = getPageDimensions(settings.pageSize, settings.orientation);
  const marginsError = getMarginValidationError(settings.margins, dimensions);
  if (marginsError) throw new Error(`Invalid native PDF content geometry: ${marginsError}`);
  if (dimensions.widthMm - settings.margins.left - settings.margins.right <= 0
    || dimensions.heightMm - settings.margins.top - settings.margins.bottom <= 0) {
    throw new Error("Invalid native PDF content geometry: margins leave no usable page area.");
  }
  if (dimensions.widthMm - settings.margins.left - settings.margins.right < MIN_USABLE_CONTENT_MM
    || dimensions.heightMm - settings.margins.top - settings.margins.bottom < MIN_USABLE_CONTENT_MM) {
    throw new Error(`Invalid native PDF content geometry: printable width and height must each be at least ${MIN_USABLE_CONTENT_MM} mm.`);
  }

  const { themeId, tokens } = resolvePdfThemeTokens(settings.theme);
  const baseFontSizePt = settings.typography.fontSize;
  const ratios = [2.133333, 1.466667, 1.2, 1.066667, 1, 1];
  const headings: PdfHeadingStyle[] = ratios.map((ratio, index) => {
    const depth = index + 1;
    const styledHeading = depth <= 4;
    const cssWeight = !styledHeading ? 400
      : depth === 3 && tokens.technicalH3Weight ? tokens.technicalH3Weight
        : tokens.headingWeight;
    const fontSizePt = emToPoints(ratio, baseFontSizePt);
    const letterSpacingEm = !styledHeading ? 0
      : themeId === "technical" && depth > 3 ? -0.025 : tokens.headingLetterSpacingEm;
    const beforeRem = depth === 1 ? 0 : depth === 2 ? tokens.headingSpacingBeforeRem
      : depth === 3 ? tokens.headingSpacingBeforeRem * 0.75
        : depth === 4 ? tokens.headingSpacingBeforeRem * 0.625 : 0;
    const afterRem = depth === 1 ? tokens.headingSpacingAfterRem * 1.66666667
      : depth === 2 ? tokens.headingSpacingAfterRem
        : depth === 3 || depth === 4 ? tokens.headingSpacingAfterRem * 0.66666667 : 0;
    return {
      depth,
      fontSizePt,
      lineHeight: styledHeading ? 1.25 : settings.typography.lineHeight,
      color: styledHeading ? tokens.headingColor : tokens.bodyColor,
      characterSpacingPt: emToPoints(letterSpacingEm * ratio, baseFontSizePt),
      alignment: "left",
      cssWeight,
      variant: cssWeight >= 600 ? "bold" : "regular",
      weightApproximation: styledHeading && cssWeight !== 700,
      marginBeforePt: remToPoints(beforeRem),
      marginAfterPt: remToPoints(afterRem),
    };
  });
  return {
    themeId,
    tokens,
    page: {
      pageSize: settings.pageSize === "a4" ? "A4" : "LETTER",
      orientation: settings.orientation,
      widthMm: dimensions.widthMm,
      heightMm: dimensions.heightMm,
      widthPt: mmToPoints(dimensions.widthMm),
      heightPt: mmToPoints(dimensions.heightMm),
      marginsMm: { ...settings.margins },
      marginsPt: [settings.margins.left, settings.margins.top, settings.margins.right, settings.margins.bottom].map(mmToPoints) as [number, number, number, number],
      contentWidthPt: mmToPoints(dimensions.widthMm - settings.margins.left - settings.margins.right),
      contentHeightPt: mmToPoints(dimensions.heightMm - settings.margins.top - settings.margins.bottom),
    },
    typography: {
      fontFamily: settings.typography.fontFamily,
      baseFontSizePt,
      lineHeight: settings.typography.lineHeight,
      alignment: settings.typography.alignment,
      bodyColor: tokens.bodyColor,
      paragraphSpacingPt: remToPoints(tokens.paragraphSpacingRem),
    },
    headings,
    inlineCode: {
      background: tokens.inlineCodeBackground,
      borderColor: tokens.inlineCodeBorderColor,
      fontSizePt: emToPoints(tokens.inlineCodeFontScale, baseFontSizePt),
    },
    code: {
      background: tokens.codeBackground,
      borderColor: tokens.codeBorderColor,
      paddingPt: remToPoints(tokens.codePaddingRem),
      fontSizePt: emToPoints(tokens.codeFontScale, baseFontSizePt),
      lineHeight: tokens.codeLineHeight,
    },
    table: {
      fontSizePt: emToPoints(tokens.tableFontScale, baseFontSizePt),
      cellPaddingPt: tokens.tableCellPaddingRem.map((value) => remToPoints(value)) as [number, number],
    },
    rule: { color: tokens.ruleColor, spacingPt: remToPoints(tokens.ruleSpacingRem) },
  };
}

/** Shared settings remain caller-owned; defaults are used only for runtime recovery. */
export function resolveDocumentStyleOrDefault(settings: DocumentSettings | null | undefined): ResolvedDocumentStyle {
  return resolveDocumentStyle(settings ?? DEFAULT_DOCUMENT_SETTINGS);
}

export { MAX_PAGE_MARGIN_MM };
