import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_DOCUMENT_SETTINGS, DOCUMENT_FONT_SIZES, DOCUMENT_LINE_HEIGHTS } from "@/lib/document/settings";
import { createDocumentModel } from "@/lib/document-model";
import { buildPdfDefinition } from "@/lib/pdf/adapter";
import { PDF_THEME_TOKENS, resolvePdfThemeTokens } from "@/lib/pdf/styles/theme-tokens";
import { resolveDocumentStyle } from "@/lib/pdf/styles/resolve-document-style";
import { CSS_ROOT_FONT_SIZE_PX, cssPixelsToPoints, emToPoints, mmToPoints, remToPoints } from "@/lib/pdf/styles/units";

const css = readFileSync(new URL("../../../src/styles/document/base.css", import.meta.url), "utf8");

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]+)\\}`))?.[1] ?? "";
}

function cssVariable(theme: string, variable: string): string {
  const base = ruleBody(".document-theme");
  const override = theme === "default" ? "" : ruleBody(`.document-theme.docmark-theme-${theme}`);
  const find = (body: string) => body.match(new RegExp(`${variable}:\\s*([^;]+);`))?.[1]?.trim();
  const value = find(override) ?? find(base);
  if (!value) throw new Error(`Missing CSS variable ${variable} for ${theme}`);
  return value;
}

function cssProperty(selector: string, property: string, theme = "default"): string {
  const find = (body: string) => body.match(new RegExp(`${property}:\\s*([^;]+);`))?.[1]?.trim();
  const findInStylesheet = (cssSelector: string) => {
    const escaped = cssSelector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const bodies = [...css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]+)\\}`, "g"))].map((match) => match[1]);
    return bodies.map(find).find(Boolean);
  };
  const themeSelector = selector.replace(".document-theme", `.document-theme.docmark-theme-${theme}`);
  const value = (theme === "default" ? undefined : findInStylesheet(themeSelector)) ?? findInStylesheet(selector);
  if (!value) throw new Error(`Missing CSS property ${property} in ${selector}`);
  return value;
}

describe("native document style units and theme tokens", () => {
  it("converts CSS and physical units with the browser's 16px root rem reference", () => {
    expect(CSS_ROOT_FONT_SIZE_PX).toBe(16);
    expect(mmToPoints(25.4)).toBe(72);
    expect(cssPixelsToPoints(96)).toBe(72);
    expect(emToPoints(1.5, 12)).toBe(18);
    expect(remToPoints(1)).toBe(12);
  });

  it.each(["default", "technical", "academic", "minimal"] as const)("maps %s PDF color and spacing tokens to the reference stylesheet", (theme) => {
    const { tokens } = resolvePdfThemeTokens(theme);
    const pairs: [string, string][] = [
      ["--doc-text-color", tokens.bodyColor],
      ["--doc-heading-color", tokens.headingColor],
      ["--doc-heading-spacing-before", `${tokens.headingSpacingBeforeRem}rem`],
      ["--doc-heading-spacing-after", `${tokens.headingSpacingAfterRem}rem`],
      ["--doc-heading-border", tokens.headingBorderColor],
      ["--doc-paragraph-spacing", `${tokens.paragraphSpacingRem}rem`],
      ["--doc-list-spacing", `${tokens.listSpacingRem}rem`],
      ["--doc-list-item-spacing", `${tokens.listItemSpacingRem}rem`],
      ["--doc-link-color", tokens.linkColor],
      ["--doc-blockquote-color", tokens.blockquoteColor],
      ["--doc-blockquote-border", tokens.blockquoteBorderColor],
      ["--doc-blockquote-background", tokens.blockquoteBackground],
      ["--doc-inline-code-border", tokens.inlineCodeBorderColor],
      ["--doc-inline-code-background", tokens.inlineCodeBackground],
      ["--doc-code-border", tokens.codeBorderColor],
      ["--doc-code-background", tokens.codeBackground],
      ["--doc-table-border", tokens.tableBorderColor],
      ["--doc-table-header-background", tokens.tableHeaderBackground],
      ["--doc-rule-color", tokens.ruleColor],
    ];
    for (const [variable, expected] of pairs) expect(cssVariable(theme, variable)).toBe(expected);
    expect(cssVariable(theme, "--doc-table-cell-padding").split(/\s+/).map((value) => Number.parseFloat(value)))
      .toEqual(tokens.tableCellPaddingRem);
    const radius = cssVariable(theme, "--doc-blockquote-radius").split(/\s+/).map((value) => Number.parseFloat(value));
    expect(radius.length === 1 ? [radius[0], radius[0], radius[0], radius[0]] : radius).toEqual(tokens.blockquoteRadiusRem);
    expect(Number.parseFloat(cssProperty(".document-theme :not(pre) > code", "border-radius"))).toBe(tokens.inlineCodeRadiusRem);
    expect(cssProperty(".document-theme :not(pre) > code", "font-size")).toBe(`${tokens.inlineCodeFontScale}em`);
    expect(Number.parseFloat(cssProperty(".document-theme pre", "border-radius", theme))).toBe(tokens.codeRadiusRem);
    expect(cssProperty(".document-theme pre", "font-size")).toBe(`${tokens.codeFontScale}em`);
    expect(cssProperty(".document-theme table", "font-size")).toBe(`${tokens.tableFontScale}em`);
    expect(cssProperty(".document-theme hr", "margin")).toBe(`${tokens.ruleSpacingRem}rem 0`);
    expect(tokens.blockquoteBorderWidthPx).toBe(3);
    expect(tokens.inlineCodeBorderWidthPx).toBe(1);
    expect(tokens.codeBorderWidthPx).toBe(1);
    expect(tokens.tableBorderWidthPx).toBe(1);
    expect(tokens.ruleBorderWidthPx).toBe(1);
    expect(tokens.inlineCodePaddingEm).toEqual([0.12, 0.35]);
    expect(tokens.blockquotePaddingBlockRem).toEqual(theme === "technical" ? [0.35, 0.35] : [0.125, 0.125]);
    expect(tokens.coverTitleColor).toBe(theme === "default" ? tokens.headingColor : cssVariable(theme, "--cover-title-color"));
    expect(tokens.coverSubtitleColor).toBe(theme === "default" ? tokens.bodyColor : cssVariable(theme, "--cover-subtitle-color"));
    expect(tokens.coverMetadataColor).toBe(theme === "default" ? tokens.bodyColor : cssVariable(theme, "--cover-metadata-color"));
  });

  it("resolves unknown themes to Default without changing typography", () => {
    const settings = structuredClone(DEFAULT_DOCUMENT_SETTINGS);
    settings.theme = "unknown-theme" as typeof settings.theme;
    settings.typography.fontSize = 16;
    settings.typography.fontFamily = "Montserrat";
    settings.typography.alignment = "right";
    const result = resolveDocumentStyle(settings);
    expect(result.themeId).toBe("default");
    expect(result.typography).toMatchObject({ baseFontSizePt: 16, fontFamily: "Montserrat", alignment: "right" });
  });

  it("resolves page geometry, orientation, and each margin independently", () => {
    const settings = structuredClone(DEFAULT_DOCUMENT_SETTINGS);
    settings.margins = { top: 11, right: 17, bottom: 23, left: 29 };
    const a4 = resolveDocumentStyle(settings);
    expect(a4.page).toMatchObject({ widthMm: 210, heightMm: 297, marginsPt: [29 * 72 / 25.4, 11 * 72 / 25.4, 17 * 72 / 25.4, 23 * 72 / 25.4] });
    expect(a4.page.contentWidthPt).toBeCloseTo((210 - 29 - 17) * 72 / 25.4);
    settings.pageSize = "letter";
    settings.orientation = "landscape";
    expect(resolveDocumentStyle(settings).page).toMatchObject({ widthMm: 279.4, heightMm: 215.9 });
  });

  it.each([
    [{ top: 0, right: 110, bottom: 0, left: 0 }, "100 mm or less"],
    [{ top: 0, right: 100, bottom: 0, left: 100 }, "at least 20 mm"],
    [{ top: 100, right: 0, bottom: 100, left: 0 }, "at least 20 mm", "letter", "landscape"],
    [{ top: Number.NaN, right: 0, bottom: 0, left: 0 }, "valid number"],
  ])("rejects unusable content geometry %#", (margins, error, pageSize?: string, orientation?: string) => {
    const settings = structuredClone(DEFAULT_DOCUMENT_SETTINGS);
    settings.margins = margins as typeof settings.margins;
    if (pageSize) settings.pageSize = pageSize as typeof settings.pageSize;
    if (orientation) settings.orientation = orientation as typeof settings.orientation;
    expect(() => resolveDocumentStyle(settings)).toThrow(error as string);
  });

  it("scales six heading levels from all supported base sizes without inventing H5/H6 styles", () => {
    for (const size of DOCUMENT_FONT_SIZES) {
      const settings = structuredClone(DEFAULT_DOCUMENT_SETTINGS);
      settings.typography.fontSize = size;
      const result = resolveDocumentStyle(settings);
      expect(result.headings.map(({ fontSizePt }) => fontSizePt)).toEqual(
        [2.133333, 1.466667, 1.2, 1.066667, 1, 1].map((ratio) => ratio * size),
      );
      expect(result.headings[4]).toMatchObject({ cssWeight: 400, variant: "regular", lineHeight: settings.typography.lineHeight });
      expect(result.headings[5]).toMatchObject({ cssWeight: 400, variant: "regular", lineHeight: settings.typography.lineHeight });
      expect(result.headings[4].characterSpacingPt).toBe(0);
      expect(result.headings[5].characterSpacingPt).toBe(0);
    }
  });

  it("uses each theme's heading weight and spacing policy", () => {
    const expected = {
      default: [650, 650, 650, 650],
      technical: [650, 650, 700, 650],
      academic: [600, 600, 600, 600],
      minimal: [600, 600, 600, 600],
    } as const;
    for (const [theme, weights] of Object.entries(expected) as [keyof typeof expected, typeof expected[keyof typeof expected]][]) {
      const settings = structuredClone(DEFAULT_DOCUMENT_SETTINGS);
      settings.theme = theme;
      const headings = resolveDocumentStyle(settings).headings;
      expect(headings.slice(0, 4).map(({ cssWeight }) => cssWeight)).toEqual(weights);
      expect(headings[0].marginBeforePt).toBe(0);
      expect(headings[1].marginBeforePt).toBeGreaterThan(headings[0].marginBeforePt);
      expect(headings[2].fontSizePt).toBeGreaterThan(headings[3].fontSizePt);
      if (theme === "technical") expect(headings[3].characterSpacingPt).toBeCloseTo(-0.025 * headings[3].fontSizePt);
      expect(headings[4].characterSpacingPt).toBe(0);
      expect(headings[5].characterSpacingPt).toBe(0);
    }
  });

  it("retains all supported line-height settings", () => {
    for (const lineHeight of DOCUMENT_LINE_HEIGHTS) {
      const settings = structuredClone(DEFAULT_DOCUMENT_SETTINGS);
      settings.typography.lineHeight = lineHeight;
      expect(resolveDocumentStyle(settings).typography.lineHeight).toBe(lineHeight);
    }
  });
});

describe("native style adapter integration", () => {
  it.each(["left", "center", "right", "justify"] as const)("applies %s paragraphs while keeping structural alignment explicit", (alignment) => {
    const model = createDocumentModel("# Heading\n\nParagraph `code`.\n\n- List item\n\n> Quote\n\n| H |\n|---|\n| Cell |");
    model.settings.typography.alignment = alignment;
    const result = buildPdfDefinition(model);
    expect(result.definition.content[1]).toMatchObject({ alignment, color: PDF_THEME_TOKENS.default.bodyColor });
    expect(result.definition.content[0]).toMatchObject({ alignment: "left" });
    expect(result.definition.content[2]).toMatchObject({ alignment: "left" });
    const quote = result.definition.content[3] as { table: { body: [[{ stack: { alignment: string }[] }]] } };
    expect(quote.table.body[0][0].stack[0]).toMatchObject({ alignment: "left" });
    expect(result.definition.content[4]).toMatchObject({ table: expect.any(Object) });
    expect(result.diagnostics.some(({ message }) => message.includes("alignment") && message.includes("not applied"))).toBe(false);
  });

  it("styles safe links through nested formatting and font fallback", () => {
    const model = createDocumentModel("[**Price ₽**](https://example.test/item)");
    model.settings.theme = "technical";
    const result = buildPdfDefinition(model);
    const paragraph = result.definition.content[0] as { text: Record<string, unknown>[] };
    expect(paragraph).toMatchObject({ alignment: "left", color: "#282a27" });
    expect(paragraph.text).toContainEqual(expect.objectContaining({ text: "Price ", link: "https://example.test/item", bold: true, color: "#36586f", decoration: "underline" }));
    expect(paragraph.text).toContainEqual(expect.objectContaining({ text: "₽", link: "https://example.test/item", font: "DocmarkSignatureSans", bold: true, color: "#36586f" }));
  });

  it("applies theme and heading hierarchy without mutating settings or Markdown", () => {
    const model = createDocumentModel("# One\n\n## Two\n\n### Three\n\n#### Four\n\n##### Five\n\n###### Six");
    model.settings.theme = "academic";
    model.settings.typography.fontSize = 12;
    const before = structuredClone(model);
    const output = buildPdfDefinition(model);
    const headings = (output.definition.content as Record<string, unknown>[]).map((item) =>
      "stack" in item ? (item.stack as Record<string, unknown>[])[0] : item,
    );
    expect(headings.map(({ fontSize }) => fontSize as number)).toEqual([25.599996, 17.600004, 14.399999999999999, 12.800004, 12, 12].map((value) => expect.closeTo(value, 5)));
    expect(headings[0]).toMatchObject({ color: "#302d29", alignment: "left", lineHeight: 1.25, bold: true });
    expect(headings[4]).toMatchObject({ color: "#282a27", alignment: "left" });
    expect(headings[4]).not.toHaveProperty("bold");
    expect(output.diagnostics.some(({ message }) => message.includes("weight 600 is approximated"))).toBe(true);
    expect(model).toEqual(before);
  });

  it("uses mapped theme tokens and the resolved geometry in the pdfmake definition", () => {
    const model = createDocumentModel("# Theme\n\nParagraph");
    model.settings.theme = "minimal";
    model.settings.pageSize = "letter";
    model.settings.orientation = "landscape";
    model.settings.margins = { top: 15, right: 12, bottom: 22, left: 31 };
    const output = buildPdfDefinition(model);
    expect(output.definition).toMatchObject({
      pageSize: "LETTER",
      pageOrientation: "landscape",
      pageMargins: [31 * 72 / 25.4, 15 * 72 / 25.4, 12 * 72 / 25.4, 22 * 72 / 25.4],
      defaultStyle: { fontSize: 11, lineHeight: 1.75, color: "#282a27" },
    });
    expect(output.diagnostics.some(({ message }) => message.includes("document theme"))).toBe(false);
  });
});
