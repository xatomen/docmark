import type { DocumentSettings } from "@/lib/document/settings";
import type { DocumentThemeId } from "@/lib/document/themes";

export type PdfThemeTokens = {
  bodyColor: string;
  headingColor: string;
  headingSpacingBeforeRem: number;
  headingSpacingAfterRem: number;
  headingBorderColor: string;
  paragraphSpacingRem: number;
  listSpacingRem: number;
  listItemSpacingRem: number;
  linkColor: string;
  blockquoteColor: string;
  blockquoteBorderColor: string;
  blockquoteBackground: string;
  blockquoteRadiusRem: [number, number, number, number];
  blockquotePaddingInlineRem: number;
  blockquotePaddingBlockRem: [number, number];
  blockquoteBorderWidthPx: number;
  blockquoteItalic: boolean;
  inlineCodeBorderColor: string;
  inlineCodeBackground: string;
  inlineCodeFontScale: number;
  inlineCodeRadiusRem: number;
  inlineCodePaddingEm: [number, number];
  inlineCodeBorderWidthPx: number;
  codeBorderColor: string;
  codeBackground: string;
  codePaddingRem: number;
  codeFontScale: number;
  codeLineHeight: number;
  codeRadiusRem: number;
  codeBorderWidthPx: number;
  tableBorderColor: string;
  tableHeaderBackground: string;
  tableCellPaddingRem: [number, number];
  tableFontScale: number;
  tableBorderWidthPx: number;
  ruleColor: string;
  ruleSpacingRem: number;
  ruleBorderWidthPx: number;
  coverTitleColor: string;
  coverSubtitleColor: string;
  coverMetadataColor: string;
  headingLetterSpacingEm: number;
  headingWeight: 600 | 650;
  technicalH3Weight: 700 | null;
  academicDoubleH2Border: boolean;
  minimalH2BorderTransparent: boolean;
};

export type PdfHeadingStyle = {
  depth: number;
  fontSizePt: number;
  lineHeight: number;
  color: string;
  characterSpacingPt: number;
  alignment: "left";
  cssWeight: 400 | 600 | 650 | 700;
  variant: "regular" | "bold";
  weightApproximation: boolean;
  marginBeforePt: number;
  marginAfterPt: number;
};

export type ResolvedDocumentStyle = {
  themeId: DocumentThemeId;
  tokens: PdfThemeTokens;
  page: {
    pageSize: "A4" | "LETTER";
    orientation: "portrait" | "landscape";
    widthMm: number;
    heightMm: number;
    widthPt: number;
    heightPt: number;
    marginsMm: DocumentSettings["margins"];
    /** pdfmake order: left, top, right, bottom. */
    marginsPt: [number, number, number, number];
    contentWidthPt: number;
    contentHeightPt: number;
  };
  typography: {
    fontFamily: DocumentSettings["typography"]["fontFamily"];
    baseFontSizePt: number;
    lineHeight: number;
    alignment: DocumentSettings["typography"]["alignment"];
    bodyColor: string;
    paragraphSpacingPt: number;
  };
  headings: PdfHeadingStyle[];
  inlineCode: { background: string; borderColor: string; fontSizePt: number };
  code: { background: string; borderColor: string; paddingPt: number; fontSizePt: number; lineHeight: number };
  table: { fontSizePt: number; cellPaddingPt: [number, number] };
  rule: { color: string; spacingPt: number };
};
