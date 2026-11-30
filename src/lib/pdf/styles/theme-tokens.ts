import { getDocumentThemeDefinition, type DocumentThemeId } from "@/lib/document/themes";
import type { PdfThemeTokens } from "./types";

/**
 * Typed PDF mapping of the custom properties in styles/document/base.css.
 * Keep paired with tests/unit/pdf/styles.test.ts, which audits the source CSS.
 */
export const PDF_THEME_TOKENS: Record<DocumentThemeId, PdfThemeTokens> = {
  default: {
    bodyColor: "#282a27", headingColor: "#20211e", headingSpacingBeforeRem: 2,
    headingSpacingAfterRem: 0.75, headingBorderColor: "#dedfd9", paragraphSpacingRem: 1,
    listSpacingRem: 1, listItemSpacingRem: 0.25, linkColor: "#456c49",
    blockquoteColor: "#686c64", blockquoteBorderColor: "#91b993", blockquoteBackground: "transparent",
    blockquoteRadiusRem: [0, 0, 0, 0], blockquotePaddingInlineRem: 1, blockquotePaddingBlockRem: [0.125, 0.125], blockquoteBorderWidthPx: 3, blockquoteItalic: false,
    inlineCodeBorderColor: "#e1e2dc", inlineCodeBackground: "#f3f3f0", inlineCodeFontScale: 0.875, inlineCodeRadiusRem: 0.25, inlineCodePaddingEm: [0.12, 0.35], inlineCodeBorderWidthPx: 1,
    codeBorderColor: "#dedfd9", codeBackground: "#f5f5f2", codePaddingRem: 1, codeFontScale: 0.866667,
    codeLineHeight: 1.65, codeRadiusRem: 0.375, codeBorderWidthPx: 1, tableBorderColor: "#dedfd9", tableHeaderBackground: "#f3f3f0",
    tableCellPaddingRem: [0.5, 0.75], tableFontScale: 0.933333, tableBorderWidthPx: 1, ruleColor: "#dedfd9", ruleSpacingRem: 1.75, ruleBorderWidthPx: 1,
    coverTitleColor: "#20211e", coverSubtitleColor: "#282a27", coverMetadataColor: "#282a27",
    headingLetterSpacingEm: -0.025, headingWeight: 650, technicalH3Weight: null,
    academicDoubleH2Border: false, minimalH2BorderTransparent: false,
  },
  technical: {
    bodyColor: "#282a27", headingColor: "#243747", headingSpacingBeforeRem: 2.1,
    headingSpacingAfterRem: 0.65, headingBorderColor: "#bdcbd5", paragraphSpacingRem: 0.9,
    listSpacingRem: 0.9, listItemSpacingRem: 0.25, linkColor: "#36586f",
    blockquoteColor: "#405768", blockquoteBorderColor: "#738b9c", blockquoteBackground: "#f4f7f8",
    blockquoteRadiusRem: [0, 0.2, 0.2, 0], blockquotePaddingInlineRem: 1, blockquotePaddingBlockRem: [0.35, 0.35], blockquoteBorderWidthPx: 3, blockquoteItalic: false,
    inlineCodeBorderColor: "#d3dce2", inlineCodeBackground: "#f0f3f5", inlineCodeFontScale: 0.875, inlineCodeRadiusRem: 0.25, inlineCodePaddingEm: [0.12, 0.35], inlineCodeBorderWidthPx: 1,
    codeBorderColor: "#c5d0d8", codeBackground: "#eef2f5", codePaddingRem: 1, codeFontScale: 0.866667,
    codeLineHeight: 1.65, codeRadiusRem: 0.375, codeBorderWidthPx: 1, tableBorderColor: "#c2cdd5", tableHeaderBackground: "#e8eef2",
    tableCellPaddingRem: [0.42, 0.65], tableFontScale: 0.933333, tableBorderWidthPx: 1, ruleColor: "#c8d1d8", ruleSpacingRem: 1.75, ruleBorderWidthPx: 1,
    coverTitleColor: "#243747", coverSubtitleColor: "#405768", coverMetadataColor: "#536a7a",
    headingLetterSpacingEm: -0.015, headingWeight: 650, technicalH3Weight: 700,
    academicDoubleH2Border: false, minimalH2BorderTransparent: false,
  },
  academic: {
    bodyColor: "#282a27", headingColor: "#302d29", headingSpacingBeforeRem: 2,
    headingSpacingAfterRem: 0.8, headingBorderColor: "#d8d5cf", paragraphSpacingRem: 1.15,
    listSpacingRem: 1.15, listItemSpacingRem: 0.25, linkColor: "#4b514d",
    blockquoteColor: "#5b5954", blockquoteBorderColor: "#aaa69d", blockquoteBackground: "transparent",
    blockquoteRadiusRem: [0, 0, 0, 0], blockquotePaddingInlineRem: 1.25, blockquotePaddingBlockRem: [0.125, 0.125], blockquoteBorderWidthPx: 3, blockquoteItalic: true,
    inlineCodeBorderColor: "#e4e1db", inlineCodeBackground: "#f6f5f2", inlineCodeFontScale: 0.875, inlineCodeRadiusRem: 0.25, inlineCodePaddingEm: [0.12, 0.35], inlineCodeBorderWidthPx: 1,
    codeBorderColor: "#dedbd5", codeBackground: "#f7f6f3", codePaddingRem: 1, codeFontScale: 0.866667,
    codeLineHeight: 1.65, codeRadiusRem: 0.375, codeBorderWidthPx: 1, tableBorderColor: "#d5d2cc", tableHeaderBackground: "#faf9f7",
    tableCellPaddingRem: [0.45, 0.7], tableFontScale: 0.933333, tableBorderWidthPx: 1, ruleColor: "#d8d5cf", ruleSpacingRem: 1.75, ruleBorderWidthPx: 1,
    coverTitleColor: "#302d29", coverSubtitleColor: "#514c45", coverMetadataColor: "#5b5954",
    headingLetterSpacingEm: 0, headingWeight: 600, technicalH3Weight: null,
    academicDoubleH2Border: true, minimalH2BorderTransparent: false,
  },
  minimal: {
    bodyColor: "#282a27", headingColor: "#292c29", headingSpacingBeforeRem: 2.2,
    headingSpacingAfterRem: 0.9, headingBorderColor: "#e7e8e4", paragraphSpacingRem: 1.15,
    listSpacingRem: 1.1, listItemSpacingRem: 0.25, linkColor: "#465e50",
    blockquoteColor: "#676c66", blockquoteBorderColor: "#c7cec7", blockquoteBackground: "transparent",
    blockquoteRadiusRem: [0, 0, 0, 0], blockquotePaddingInlineRem: 1.15, blockquotePaddingBlockRem: [0.125, 0.125], blockquoteBorderWidthPx: 3, blockquoteItalic: false,
    inlineCodeBorderColor: "#e8e9e5", inlineCodeBackground: "#f7f8f6", inlineCodeFontScale: 0.875, inlineCodeRadiusRem: 0.25, inlineCodePaddingEm: [0.12, 0.35], inlineCodeBorderWidthPx: 1,
    codeBorderColor: "#e5e7e2", codeBackground: "#f7f8f6", codePaddingRem: 1, codeFontScale: 0.866667,
    codeLineHeight: 1.65, codeRadiusRem: 0.2, codeBorderWidthPx: 1, tableBorderColor: "#e2e4df", tableHeaderBackground: "#fafbf9",
    tableCellPaddingRem: [0.55, 0.75], tableFontScale: 0.933333, tableBorderWidthPx: 1, ruleColor: "#e5e7e2", ruleSpacingRem: 1.75, ruleBorderWidthPx: 1,
    coverTitleColor: "#292c29", coverSubtitleColor: "#465e50", coverMetadataColor: "#676c66",
    headingLetterSpacingEm: 0, headingWeight: 600, technicalH3Weight: null,
    academicDoubleH2Border: false, minimalH2BorderTransparent: true,
  },
};

export function resolvePdfThemeTokens(themeId: unknown): { themeId: DocumentThemeId; tokens: PdfThemeTokens } {
  const theme = getDocumentThemeDefinition(themeId);
  return { themeId: theme.id, tokens: PDF_THEME_TOKENS[theme.id] };
}
