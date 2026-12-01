import { describe, expect, it } from "vitest";
import { createDocumentModel } from "@/lib/document-model";
import { buildPdfDefinition } from "@/lib/pdf/adapter";
import { normalizePdfFilename } from "@/lib/pdf/filename";
import { PDF_THEME_TOKENS } from "@/lib/pdf/styles/theme-tokens";

describe("native PDF adapter", () => {
  it.each([
    [19, false, 19],
    [20, false, 20],
    [21, true, 20],
  ])("keeps the diagnostic limit inclusive for %i candidates", (count, hasSummary, expectedCount) => {
    const model = createDocumentModel("");
    model.diagnostics = Array.from({ length: count }, (_, index) => ({
      type: "fixture",
      message: `Diagnostic ${index + 1}`,
    }));

    const diagnostics = buildPdfDefinition(model).diagnostics;
    expect(diagnostics).toHaveLength(expectedCount);
    expect(diagnostics.some(({ message }) => message.includes("Additional export diagnostics"))).toBe(hasSummary);
    if (hasSummary) expect(diagnostics.at(-1)?.message).toContain("unsupported: 2");
  });

  it("summarizes candidates omitted by both the 64-entry collection and final warning limit", () => {
    const model = createDocumentModel("");
    model.diagnostics = Array.from({ length: 70 }, (_, index) => ({
      type: "fixture",
      message: `Diagnostic ${index + 1}`,
    }));

    const diagnostics = buildPdfDefinition(model).diagnostics;
    expect(diagnostics).toHaveLength(20);
    expect(diagnostics.slice(0, 19).map(({ message }) => message)).toEqual(
      Array.from({ length: 19 }, (_, index) => `Diagnostic ${index + 1}`),
    );
    expect(diagnostics.at(-1)?.message).toContain("unsupported: 51");
  });

  it("keeps unsupported shaping and private-use markers ahead of many successful fallback notices", () => {
    const model = createDocumentModel("");
    model.blocks = [{ type: "paragraph", children: [{
      type: "text",
      value: `₽∈🔒⚠. `.repeat(20) + "👩‍💻" + String.fromCodePoint(0xF001),
    }] }];

    const diagnostics = buildPdfDefinition(model).diagnostics;
    const shapingIndex = diagnostics.findIndex(({ message }) => message.startsWith("Qualified shaping is unsupported"));
    const privateUseIndex = diagnostics.findIndex(({ message }) => message.startsWith("Private-use fallback"));
    const fallbackIndices = diagnostics.flatMap(({ message }, index) =>
      message.startsWith("Unicode fallback uses ") ? [index] : [],
    );

    expect(shapingIndex).toBeGreaterThanOrEqual(0);
    expect(privateUseIndex).toBeGreaterThanOrEqual(0);
    expect(fallbackIndices.length).toBeGreaterThanOrEqual(2);
    expect(Math.max(shapingIndex, privateUseIndex)).toBeLessThan(Math.min(...fallbackIndices));
    expect(diagnostics.find(({ message }) => message.startsWith("Qualified shaping"))?.kind).toBe("unsupported");
    expect(diagnostics.find(({ message }) => message.startsWith("Private-use fallback"))?.kind).toBe("unsupported");
  });

  it("maps settings, formatted text, lists, tables and explicit breaks deterministically", () => {
    const model = createDocumentModel('# Título\n\n**bold** and *italic*\n\n- uno\n- dos\n\n| A | B |\n|---|---|\n| x | y |\n\n:::pagebreak\n:::\n\nFinal');
    const result = buildPdfDefinition(model);
    const second = buildPdfDefinition(model);
    const normalize = (value: unknown) => JSON.stringify(value, (_key, entry) => typeof entry === "function" ? "[layout callback]" : entry);
    expect(normalize(result.definition)).toBe(normalize(second.definition));
    expect(result.diagnostics).toEqual(second.diagnostics);
    expect(result.fontPlan).toEqual(second.fontPlan);
    expect(result.definition.pageSize).toBe("A4");
    expect(result.definition.pageMargins[0]).toBeCloseTo(20 * 72 / 25.4);
    expect(result.definition.content.at(-1)).toMatchObject({ text: [{ text: "Final" }], margin: [0, 0, 0, 12] });
    expect(result.definition.content).toContainEqual(expect.objectContaining({ pageBreak: "after" }));
    expect(result.definition.content).toContainEqual(expect.objectContaining({ table: expect.objectContaining({ headerRows: 1 }) }));
  });

  it("composes a distinct cover before Markdown without rewriting the semantic source", () => {
    const model = createDocumentModel("# Body");
    model.settings.cover = { enabled: true, title: "Cover", subtitle: "Plain **subtitle**", author: "A", organization: "Org", date: "2026" };
    model.settings.theme = "technical";
    const source = structuredClone(model);
    const result = buildPdfDefinition(model);
    const coverTitle = result.definition.content[0] as { columns: { text: { text: string; bold?: boolean; color?: string }[]; fontSize: number; absolutePosition: { x: number; y: number } }[] };
    const body = result.definition.content.at(-1) as { text: { text: string }[] };

    expect(coverTitle.columns[0].text).toContainEqual(expect.objectContaining({ text: "Cover", bold: true, color: PDF_THEME_TOKENS.technical.coverTitleColor }));
    expect(coverTitle.columns[0].fontSize).toBeCloseTo(11 * 3.8);
    expect(coverTitle.columns[0].absolutePosition.x).toBeCloseTo(20 * 72 / 25.4);
    expect(result.definition.content.at(-2)).toMatchObject({ pageBreak: "after" });
    expect(body.text).toEqual([expect.objectContaining({ text: "Body" })]);
    expect(model).toEqual(source);
  });

  it.each([9, 11, 14, 16] as const)("measures the cover subtitle gap as 1.2 em at a %i pt base size", (baseSize) => {
    const model = createDocumentModel("# Body");
    model.settings.typography.fontSize = baseSize;
    model.settings.cover = { enabled: true, title: "Title", subtitle: "Subtitle", author: "", organization: "", date: "" };
    const { content } = buildPdfDefinition(model).definition;
    const title = content[0] as { columns: { fontSize: number; absolutePosition: { y: number } }[] };
    const subtitle = content[1] as { columns: { fontSize: number; absolutePosition: { y: number } }[] };
    const titleStyle = title.columns[0];
    const subtitleStyle = subtitle.columns[0];
    const expectedGap = 1.2 * subtitleStyle.fontSize;
    expect(subtitleStyle.absolutePosition.y - titleStyle.absolutePosition.y - titleStyle.fontSize * 1.12 * 1.3)
      .toBeCloseTo(expectedGap, 6);
  });

  it("applies the cover line-height guard to multiline subtitle and consecutive metadata fields", () => {
    const model = createDocumentModel("Body");
    model.settings.typography.fontSize = 16;
    model.settings.cover = {
      enabled: true,
      title: "Title line one\nTitle line two",
      subtitle: "Subtitle line one\nSubtitle line two",
      author: "Author line one\nAuthor line two",
      organization: "Organization line one\nOrganization line two",
      date: "Date line one\nDate line two",
    };
    const coverNodes = buildPdfDefinition(model).definition.content.slice(0, 5) as {
      columns: { text: { text: string }[]; fontSize: number; absolutePosition: { y: number } }[];
    }[];
    const [title, subtitle, author, organization, date] = coverNodes.map((node) => node.columns[0]);
    const titleLines = title.text.map(({ text }) => text).join("").split("\n").length;
    const subtitleLines = subtitle.text.map(({ text }) => text).join("").split("\n").length;
    const metadataLines = author.text.map(({ text }) => text).join("").split("\n").length;
    const titleHeight = titleLines * title.fontSize * 1.12 * 1.3;
    const subtitleGap = 1.2 * subtitle.fontSize;
    const guardedSubtitleHeight = subtitleLines * subtitle.fontSize * 1.35 * 1.3;
    const guardedMetadataLineHeight = author.fontSize * 1.55 * 1.3;

    expect(subtitle.absolutePosition.y - title.absolutePosition.y).toBeCloseTo(titleHeight + subtitleGap, 6);
    expect(author.absolutePosition.y - (subtitle.absolutePosition.y + guardedSubtitleHeight)).toBeGreaterThan(0);
    expect(organization.absolutePosition.y - author.absolutePosition.y)
      .toBeCloseTo(metadataLines * guardedMetadataLineHeight, 6);
    expect(date.absolutePosition.y - organization.absolutePosition.y)
      .toBeCloseTo(metadataLines * guardedMetadataLineHeight, 6);
  });

  it("keeps an empty enabled cover as one page and suppresses an empty Markdown body", () => {
    const model = createDocumentModel("");
    model.settings.cover.enabled = true;
    const result = buildPdfDefinition(model);
    expect(result.definition.content).toEqual([expect.objectContaining({ canvas: [], absolutePosition: expect.any(Object) })]);
    expect(result.fontPlan.assets).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it("uses the public per-page callbacks for independent plain-text headers and footers", () => {
    const model = createDocumentModel("Body");
    model.settings.margins = { top: 30, right: 30, bottom: 25, left: 10 };
    model.settings.header = { enabled: true, text: "<script>javascript:alert(1)</script>", alignment: "center" };
    model.settings.footer = { enabled: true, text: "Footer https://example.test", alignment: "right" };
    model.settings.cover.enabled = true;
    const result = buildPdfDefinition(model);
    const pageSize = { width: 595.28, height: 841.89 };
    const firstHeader = result.definition.header!(1, 2, pageSize) as { columns: { text: { text: string }[]; alignment: string }[]; margin: number[] } | null;
    const secondHeader = result.definition.header!(2, 2, pageSize) as { columns: { text: { text: string }[]; alignment: string }[]; margin: number[] } | null;
    const secondFooter = result.definition.footer!(2, 2, pageSize) as { columns: { text: { text: string }[]; alignment: string }[]; margin: number[] };

    expect(firstHeader).toBeNull();
    expect(secondHeader?.columns[0].text.map(({ text }) => text).join("")).toBe("<script>javascript:alert(1)</script>");
    expect(secondHeader?.columns[0].alignment).toBe("center");
    expect(secondHeader?.margin[0]).toBeCloseTo(10 * 72 / 25.4 + (595.28 - 40 * 72 / 25.4) / 3);
    expect(secondFooter.columns[0].alignment).toBe("right");
    expect(secondFooter.columns[0].text.map(({ text }) => text).join("")).toBe("Footer https://example.test");
    expect(secondFooter.margin[0]).toBeCloseTo(10 * 72 / 25.4 + 2 * (595.28 - 40 * 72 / 25.4) / 3);
    expect(JSON.stringify(secondFooter)).not.toContain('"link"');
    expect(result.fontPlan.assets.map(({ path }) => path)).toContain("/fonts/liberation/LiberationSans-Regular.ttf");
    expect(result.diagnostics.some(({ message }) => /cover page|header|footer/.test(message))).toBe(false);
  });

  it.each(["left", "center", "right"] as const)("uses %s header/footer slot geometry", (alignment) => {
    const model = createDocumentModel("Body");
    model.settings.header = { enabled: true, text: "Header", alignment };
    model.settings.footer = { enabled: true, text: "Footer", alignment };
    const result = buildPdfDefinition(model);
    const header = result.definition.header!(1, 1, { width: 595.28, height: 841.89 }) as { columns: { alignment: string }[] };
    const footer = result.definition.footer!(1, 1, { width: 595.28, height: 841.89 }) as { columns: { alignment: string }[] };
    expect(header.columns[0].alignment).toBe(alignment);
    expect(footer.columns[0].alignment).toBe(alignment);
  });

  it("rejects unsafe decoration overlap and covers that exceed the printable page safely", () => {
    const tightHeader = createDocumentModel("Body");
    tightHeader.settings.margins.top = 5;
    tightHeader.settings.header = { enabled: true, text: "Header", alignment: "left" };
    expect(() => buildPdfDefinition(tightHeader)).toThrow("margin below 10 mm");

    const longCover = createDocumentModel("");
    longCover.settings.cover.enabled = true;
    longCover.settings.cover.title = "Very long cover title ".repeat(100);
    expect(() => buildPdfDefinition(longCover)).toThrow("Cover content is too long");
  });

  it("preserves combined styles, nested list blocks, tasks, inline code, and code whitespace", () => {
    const model = createDocumentModel('***both*** and `inline`\n\n- outer paragraph\n\n  second paragraph\n\n  - nested\n- next\n\n- [x] done\n- [ ] pending\n\n```js\na\t b\n```');
    const result = buildPdfDefinition(model);
    const paragraph = result.definition.content[0] as { text: Record<string, unknown>[] };
    expect(paragraph.text).toContainEqual(expect.objectContaining({ text: "both", bold: true, italics: true }));
    expect(paragraph.text).toContainEqual(expect.objectContaining({ text: "inline", background: "#f3f3f0", fontSize: 9.625 }));
    const lists = result.definition.content.filter((item) => "ul" in item) as { ul: { listType?: string; stack: object[] }[] }[];
    expect(lists.length).toBeGreaterThan(0);
    const listItems = lists[0].ul;
    expect(listItems.length).toBe(4);
    expect(listItems[0].stack[0]).toMatchObject({ text: [{ text: "outer paragraph" }] });
    expect(listItems[0].stack[1]).toMatchObject({ text: [{ text: "second paragraph" }] });
    expect(listItems[0].stack[2]).toMatchObject({ ul: expect.any(Array) });
    expect(listItems[2].listType).toBe("none");
    expect(listItems[2].stack[0]).toMatchObject({ text: [{ text: "[x] ", font: "LiberationSans" }, { text: "done" }] });
    expect(listItems[3].listType).toBe("none");
    expect(listItems[3].stack[0]).toMatchObject({ text: [{ text: "[ ] ", font: "LiberationSans" }, { text: "pending" }] });
    const code = result.definition.content.find((item) => "layout" in item && "table" in item) as {
      table: { body: [[{ text: object[]; preserveLeadingSpaces: boolean; preserveTrailingSpaces: boolean }]] };
      layout: Record<string, (...args: number[]) => unknown>;
    };
    expect(code.table.body[0][0]).toMatchObject({ text: [{ text: "a     b", font: "LiberationMono" }], preserveLeadingSpaces: true, preserveTrailingSpaces: true });
    expect(code.layout.fillColor()).toBe(PDF_THEME_TOKENS.default.codeBackground);
    expect(code.layout.hLineWidth()).toBeCloseTo(0.75);
  });

  it("maps all four margins, empty tables, alignments, and empty documents structurally", () => {
    const model = createDocumentModel("| left | center | right | empty |\n|:---|:---:|---:|---|\n| uno | dos | tres | |");
    model.settings.margins = { top: 13, right: 17, bottom: 19, left: 23 };
    const result = buildPdfDefinition(model);
    expect(result.definition.pageMargins).toEqual([23, 13, 17, 19].map((value) => value * 72 / 25.4));
    const table = result.definition.content[0] as { table: { body: { text: object[]; alignment: string; verticalAlignment: string; wordBreak: string; fillColor?: string }[][] }; layout: Record<string, (...args: number[]) => unknown> };
    expect(table.table.body[1][0]).toMatchObject({ text: [{ text: "uno" }], alignment: "left" });
    expect(table.table.body[1][1]).toMatchObject({ text: [{ text: "dos" }], alignment: "center" });
    expect(table.table.body[1][2]).toMatchObject({ text: [{ text: "tres" }], alignment: "right" });
    expect(table.table.body[1][3]).toMatchObject({ text: [], alignment: "left" });
    expect(table.table.body[0][0]).toMatchObject({ fillColor: PDF_THEME_TOKENS.default.tableHeaderBackground, verticalAlignment: "top" });
    expect(table.layout.hLineColor()).toBe(PDF_THEME_TOKENS.default.tableBorderColor);
    expect(table.layout.paddingLeft()).toBe(9);
    expect(buildPdfDefinition(createDocumentModel("")).definition.content).toEqual([]);
  });

  it.each(["default", "technical", "academic", "minimal"] as const)("renders the %s H2 border as vector artwork", (theme) => {
    const model = createDocumentModel("## Section title");
    model.settings.theme = theme;
    const result = buildPdfDefinition(model);
    const h2 = result.definition.content[0] as { stack: { canvas?: { type: string; lineColor?: string; lineWidth?: number; w?: number; h?: number }[] }[] };
    const border = h2.stack[1].canvas;
    expect(border).toBeDefined();
    expect(border).toHaveLength(theme === "academic" ? 2 : 1);
    if (theme === "minimal") {
      expect(border?.[0]).toMatchObject({ type: "rect", lineWidth: 0 });
    } else {
      expect(border?.[0]).toMatchObject({ type: "line", lineColor: PDF_THEME_TOKENS[theme].headingBorderColor });
    }
    expect(result.fontPlan.assets.length).toBeGreaterThan(0);
  });

  it("styles nested quotes with inherited color, academic italics, and supported table borders", () => {
    const model = createDocumentModel("> Outer **bold** [safe](https://example.test)\n>\n> > Inner `code` ₽");
    model.settings.theme = "academic";
    const result = buildPdfDefinition(model);
    const outer = result.definition.content[0] as { table: { body: { stack: object[] }[][] }; layout: Record<string, (...args: number[]) => unknown> };
    expect(outer.layout.vLineWidth(0)).toBeCloseTo(2.25);
    expect(outer.layout.fillColor()).toBeNull();
    const outerCell = outer.table.body[0][0] as { italics: boolean; stack: { text: Record<string, unknown>[] }[] };
    expect(outerCell.italics).toBe(true);
    expect(outerCell.stack[0].text[0]).toMatchObject({ text: "Outer ", color: PDF_THEME_TOKENS.academic.blockquoteColor, italics: true });
    expect(outerCell.stack[0].text).toContainEqual(expect.objectContaining({ text: "bold", bold: true, italics: true }));
    expect(outerCell.stack[0].text).toContainEqual(expect.objectContaining({ text: "safe", link: "https://example.test/", color: PDF_THEME_TOKENS.academic.linkColor, decoration: "underline", italics: true }));
  });

  it("applies theme code/table styling, preserves task states without duplicate bullets, and draws rules without text glyphs", () => {
    const model = createDocumentModel("Inline `code`\n\n```js\n  const x = 1;\n\n  return x\n```\n\n| A | B |\n|---|---:|\n| | [safe](https://example.test) |\n\n- [x] Checked\n- [ ] Unchecked\n\n---");
    model.settings.theme = "technical";
    const result = buildPdfDefinition(model);
    const inlineParagraph = result.definition.content[0] as { text: Record<string, unknown>[] };
    expect(inlineParagraph.text).toContainEqual(expect.objectContaining({ text: "code", background: PDF_THEME_TOKENS.technical.inlineCodeBackground, font: "LiberationMono" }));
    const fencedCode = result.definition.content[1] as { table: { body: [[{ text: Record<string, unknown>[] }]] }; layout: Record<string, (...args: number[]) => unknown> };
    expect(fencedCode.layout.fillColor()).toBe(PDF_THEME_TOKENS.technical.codeBackground);
    expect(fencedCode.layout.vLineColor()).toBe(PDF_THEME_TOKENS.technical.codeBorderColor);
    expect(fencedCode.table.body[0][0].text[0]).toMatchObject({ text: "  const x = 1;\n\n  return x", font: "LiberationMono" });
    const table = result.definition.content[2] as { table: { widths: string[]; body: { alignment: string; fillColor?: string; verticalAlignment: string }[][] } };
    expect(table.table.widths).toEqual(["50%", "50%"]);
    expect(table.table.body[0].map(({ fillColor }) => fillColor)).toEqual([PDF_THEME_TOKENS.technical.tableHeaderBackground, PDF_THEME_TOKENS.technical.tableHeaderBackground]);
    expect(table.table.body[1][0]).not.toHaveProperty("wordBreak");
    expect(table.table.body[1].map(({ alignment, verticalAlignment }) => [alignment, verticalAlignment])).toEqual([["left", "top"], ["right", "top"]]);
    const list = result.definition.content.find((item) => "ul" in item) as { ul: { listType?: string; stack: { text?: Record<string, unknown>[] }[] }[] };
    expect(list.ul.map(({ listType }) => listType)).toEqual(["none", "none"]);
    expect(list.ul[0].stack[0].text?.[0]).toMatchObject({ text: "[x] " });
    expect(list.ul[1].stack[0].text?.[0]).toMatchObject({ text: "[ ] " });
    const rule = result.definition.content.at(-1) as { canvas: { type: string; lineColor: string; x2: number }[] };
    expect(rule.canvas[0]).toMatchObject({ type: "line", lineColor: PDF_THEME_TOKENS.technical.ruleColor });
    expect(rule.canvas[0].x2).toBeGreaterThan(450);

    const sparseRule = buildPdfDefinition(createDocumentModel("---"));
    expect(sparseRule.fontPlan.assets).toEqual([]);
    expect(sparseRule.definition.content[0]).toHaveProperty("canvas");

    const wide = buildPdfDefinition(createDocumentModel("| A | B | C | D | E | F | G |\n|---|---|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 | 6 | 7 |"));
    expect((wide.definition.content[0] as { table: { widths: string[] } }).table.widths).toEqual([
      ...Array(6).fill("14.285714%"), "14.285716%",
    ]);
  });

  it("wraps long ASCII tokens per run and rejects unbreakable Unicode that cannot fit a table cell", () => {
    const asciiIdentifier = "identifier_".repeat(8);
    const unicodeClusterText = `${"e\u0301".repeat(3)}-suffix`;
    const model = createDocumentModel(`| ASCII | Unicode |\n|---|---|\n| ${asciiIdentifier} | ${unicodeClusterText} |`);
    const table = buildPdfDefinition(model).definition.content[0] as {
      table: { body: { text: { text: string; wordBreak?: string }[] }[][] };
    };

    expect(table.table.body[1][0].text.some(({ wordBreak }) => wordBreak === "break-all")).toBe(true);
    expect(table.table.body[1][1].text.map(({ text }) => text).join("")).toBe(unicodeClusterText);
    expect(table.table.body[1][1].text.some(({ wordBreak }) => wordBreak === "break-all")).toBe(false);
    const tooLong = createDocumentModel(`| Unicode |\n|---|\n| ${"e\u0301".repeat(60)} |`);
    expect(() => buildPdfDefinition(tooLong)).toThrow(/unbreakable Unicode token wider/);
  });

  it("sizes nested heading borders, rules and table percentages against their parent content width", () => {
    const model = createDocumentModel("> Outer quote\n>\n> > ## Nested heading\n> >\n> > ---\n> >\n> > | A | B | C | D | E | F | G |\n> > |---|---|---|---|---|---|---|\n> > | a | b | c | d | e | f | g |\n\n- List\n\n  ## Nested list heading\n\n  ---");
    const result = buildPdfDefinition(model);
    const allNodes: { stack?: object[]; table?: { widths: string[]; body?: object[][] }; canvas?: { x2?: number }[] }[] = [];
    const visit = (value: unknown) => {
      if (Array.isArray(value)) return value.forEach(visit);
      if (!value || typeof value !== "object") return;
      allNodes.push(value as typeof allNodes[number]);
      Object.values(value).forEach(visit);
    };
    visit(result.definition.content);
    const vectorWidths = allNodes.flatMap(({ canvas }) => canvas?.map(({ x2 }) => x2 ?? 0) ?? []);
    const nestedTable = allNodes.find((item) => item.table?.widths.length === 7)?.table?.widths;
    expect(vectorWidths.length).toBeGreaterThanOrEqual(4);
    expect(Math.min(...vectorWidths)).toBeLessThan(result.definition.pageSize === "A4" ? 500 : 700);
    expect(nestedTable?.reduce((sum, width) => sum + Number.parseFloat(width), 0)).toBeCloseTo(100);
    const listHeadingWidths: number[] = [];
    const findListHeadings = (value: unknown, insideList = false): void => {
      if (Array.isArray(value)) return value.forEach((item) => findListHeadings(item, insideList));
      if (!value || typeof value !== "object") return;
      const node = value as { ul?: object[]; ol?: object[]; stack?: object[]; canvas?: { x2?: number }[] };
      const nextInsideList = insideList || Boolean(node.ul || node.ol);
      if (nextInsideList && node.canvas) listHeadingWidths.push(...node.canvas.map(({ x2 }) => x2 ?? 0));
      Object.values(value).forEach((item) => findListHeadings(item, nextInsideList));
    };
    findListHeadings(result.definition.content);
    expect(listHeadingWidths.some((width) => width > 0)).toBe(true);
    expect(Math.max(...listHeadingWidths)).toBeLessThan(result.definition.pageSize === "A4" ? 500 : 700);
  });

  it("fails recoverably when narrow page margins leave no safe width for a seven-column table", () => {
    const model = createDocumentModel("| A | B | C | D | E | F | G |\n|---|---|---|---|---|---|---|\n| a | b | c | d | e | f | g |");
    model.settings.margins = { top: 20, right: 95, bottom: 20, left: 95 };
    expect(() => buildPdfDefinition(model)).toThrow(/no safe text width/i);
  });

  it("does not validate or load skipped header/footer content on a cover-only document", () => {
    const model = createDocumentModel("");
    model.settings.cover.enabled = true;
    model.settings.header = { enabled: true, text: "\uE000", alignment: "center" };
    model.settings.footer = { enabled: true, text: "\uE001", alignment: "right" };
    const result = buildPdfDefinition(model);
    expect(result.definition.header).toBeUndefined();
    expect(result.definition.footer).toBeUndefined();
    expect(result.fontPlan.assets).toEqual([]);
    expect(result.diagnostics.some(({ message }) => /U\+E000|U\+E001/.test(message))).toBe(false);
  });

  it("retains leading, repeated, and trailing explicit page-break directives", () => {
    const model = createDocumentModel(":::pagebreak\n:::\n\n:::pagebreak\n:::\n\n# Body\n\n:::pagebreak\n:::");
    const result = buildPdfDefinition(model);
    expect(result.definition.content.filter((item) => "pageBreak" in item)).toHaveLength(3);
  });

  it("retains visible text and reports semantic diagnostics for unsupported content", () => {
    const model = createDocumentModel('[local](/page)\n\n:::toc\n:::\n\n```mermaid\ngraph TD\n```');
    const result = buildPdfDefinition(model);
    expect(result.definition.content[0]).toMatchObject({ text: [{ text: "local" }], margin: [0, 0, 0, 12] });
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "unsupported", message: "Table of contents is not generated" }),
      expect.objectContaining({ kind: "unsupported", message: "Mermaid shown as source text" }),
    ]));
  });

  it("distinguishes applied line height from approximated and ignored settings", () => {
    const model = createDocumentModel("text");
    model.settings.typography.fontFamily = "Georgia";
    model.settings.typography.alignment = "justify";
    model.settings.typography.lineHeight = 1.2;
    model.settings.cover.enabled = true;
    model.settings.header.enabled = true;
    model.settings.pageNumbers.enabled = true;
    const result = buildPdfDefinition(model);
    expect(result.definition.defaultStyle.lineHeight).toBe(1.2);
    expect(result.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "approximation", message: expect.stringContaining("Selected Georgia") }),
    ]));
    expect(result.diagnostics).not.toContainEqual(expect.objectContaining({ message: expect.stringContaining("cover page, header") }));
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ kind: "unsupported", message: "Page numbering is not generated by this export" }));
    expect(result.definition.content.at(-1)).toMatchObject({ alignment: "justify" });
    expect(result.diagnostics.some(({ message }) => message.includes("alignment") && message.includes("not applied"))).toBe(false);
    expect(result.diagnostics.some(({ message }) => message.includes("line height"))).toBe(false);
  });
});

describe("PDF download filename normalization", () => {
  it.each([
    ["Report.md", "Report.pdf"],
    ["Report.MARKDOWN", "Report.pdf"],
    ["Report.pdf", "Report.pdf"],
    ["Report.PdF", "Report.pdf"],
    ["Report.pdf.md", "Report.pdf"],
    ["Report.pdf.PDF", "Report.pdf"],
    [" Report.pdf.md ", "Report.pdf"],
    ["Report.pdf.", "Report.pdf"],
    ["Report.pdf.md.pdf", "Report.pdf"],
    ["Report.md.pdf.markdown.PDF", "Report.pdf"],
    ["Report.pdf...   ", "Report.pdf"],
    [".pdf", "Untitled document.pdf"],
    [".md", "Untitled document.pdf"],
    [".pdf.md.pdf", "Untitled document.pdf"],
    ["two  spaces.md", "two  spaces.pdf"],
    ["RÉSUMÉ-日本語.md", "RÉSUMÉ-日本語.pdf"],
    ["café.md", "café.pdf"],
    ["A / B: ?.md", "A - B- -.pdf"],
    ["", "Untitled document.pdf"],
    ["CON.md", "_CON.pdf"],
    ["Lpt9.markdown", "_Lpt9.pdf"],
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizePdfFilename(input)).toBe(expected);
  });
});

describe("PDF renderer URL policy", () => {
  it.each([
    ["https://example.test/a?q=one#two", "https://example.test/a?q=one#two"],
    ["HTTP://Example.test/a/../b", "http://example.test/b"],
  ])("normalizes valid Markdown destination %s", (destination, normalized) => {
    const result = buildPdfDefinition(createDocumentModel(`[visible](${destination})`));
    const paragraph = result.definition.content[0] as { text: { text: string; link?: string }[] };
    expect(paragraph.text).toContainEqual(expect.objectContaining({ text: "visible", link: normalized }));
  });

  it.each([
    "https:example.com", "https:/example.com", "//example.com/path", "/path", "relative/path",
    "javascript:alert(1)", "data:text/html,hello", "https://example.com/a b", "https://example.com/a\\b",
    "https://example.com/\tpath", "https://user:pass@example.com/path",
  ])("omits ambiguous direct semantic destination %j while retaining its label", (url) => {
    const model = createDocumentModel("");
    model.blocks = [{ type: "paragraph", children: [{
      type: "link", url, title: null, destination: "external", targetId: null,
      children: [{ type: "text", value: "visible" }],
    }] }];
    const result = buildPdfDefinition(model);
    const paragraph = result.definition.content[0] as { text: { text: string; link?: string }[] };
    expect(paragraph.text).toContainEqual(expect.objectContaining({ text: "visible" }));
    expect(paragraph.text[0]).not.toHaveProperty("link");
    expect(result.diagnostics).toContainEqual(expect.objectContaining({ kind: "unsafe" }));
  });

  it.each([
    "[visible](https:example.com)", "[visible](https:/example.com)",
    "[visible](javascript:alert(1))", "[visible](https://example.com/a\\b)",
  ])("retains Markdown link text after Remark parsing for %s", (markdown) => {
    const result = buildPdfDefinition(createDocumentModel(markdown));
    const output = JSON.stringify(result.definition.content);
    expect(output).toContain("visible");
    expect(output).not.toContain('"link":"javascript:');
  });
});
