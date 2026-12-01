import { createServer } from "vite";
import { chromium } from "@playwright/test";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { copyFile, mkdir, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";

const root = process.cwd();
const out = path.join(root, "artifacts/m7.4");
await mkdir(out, { recursive: true });
const documentStyleContentWidth = (pageView) => pageView[2] - (40 * 72 / 25.4);
const toCodePoints = (value) => Array.from(value, (character) => `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`);
const extractBracketed = (text, label) => {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = text.match(new RegExp(`${escaped}\\[([^\\]]*)\\]`));
  assert.ok(match, `extracted text must contain ${label}[…]`);
  return match[1];
};
const coverageCheck = spawnSync("python3", ["scripts/generate-pdf-font-coverage.py", "--check"], { encoding: "utf8" });
assert.equal(coverageCheck.status, 0, `${coverageCheck.stderr}${coverageCheck.stdout}`);
const coverageFile = path.join(root, "src/lib/pdf/fonts/coverage.generated.json");
const coverageMetadata = JSON.parse(await readFile(coverageFile, "utf8"));
const coverageMetadataBytes = (await readFile(coverageFile)).byteLength;
const server = await createServer({
  configFile: false,
  root,
  resolve: { alias: { "@": path.join(root, "src") } },
  server: { host: "127.0.0.1", port: 0, strictPort: false },
});
let browser;

try {
  await server.listen();
  const address = server.httpServer.address();
  if (!address || typeof address === "string") throw new Error("Could not resolve the acceptance server port");
  const origin = `http://127.0.0.1:${address.port}`;
  const { PDF_FONT_REGISTRY, DOCUMENT_PDF_FONT_MAPPINGS } = await server.ssrLoadModule("/src/lib/pdf/fonts/registry.ts");
  const { PDF_THEME_TOKENS } = await server.ssrLoadModule("/src/lib/pdf/styles/theme-tokens.ts");
  const { DOCUMENT_FONT_REGISTRY } = await server.ssrLoadModule("/src/lib/document/font-registry.ts");
  browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : {}),
  });
  const page = await browser.newPage();
  const externalRequests = [];
  const resourceTransfers = [];
  const pendingTransferReads = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin !== origin || !(url.pathname.includes("pdfmake") || (url.pathname.startsWith("/fonts/") && url.pathname.endsWith(".ttf")))) return;
    pendingTransferReads.push(response.body().then((bytes) => {
      resourceTransfers.push({ path: url.pathname, bytes: bytes.byteLength });
    }).catch(() => {}));
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (["http:", "https:"].includes(url.protocol) && url.origin !== origin) {
      externalRequests.push(url.href);
      await route.abort();
    } else {
      await route.continue();
    }
  });
  await page.goto(`${origin}/tests/pdf-native/harness.html`);
  await page.waitForFunction(() => typeof window.generatePdf === "function");

  const fixture = await readFile(path.join(root, "tests/fixtures/pdf-engine-comparison.md"), "utf8");
  const visualFixture = await readFile(path.join(root, "tests/fixtures/m7.4-visual-fidelity.md"), "utf8");
  const markdownFence = String.fromCharCode(96).repeat(3);
  const blockStyleSource = `## Section border sample

The block fixture tests inline \`code\`, **bold**, *italic*, and a safe [link](https://example.com/block-style).

> Quote with **emphasis**, inline \`code\`, a [safe link](https://example.com/quote), and Unicode ₽.
>
> - Nested quote list
> - Another item
>
> > Nested quote with more text.

\`\`\`text
    indented code

    second block line
\`\`\`

| Start | Center | End | Empty |
|:---|:---:|---:|---|
| **Bold** | \`inline()\` | [safe](https://example.com/table) | |
| ₽ fallback | centered cell | 42 | |

3. Ordered start
4. Next item
   - Nested unordered
   - Child

- [x] Checked task
- [ ] Unchecked task

---

After the horizontal rule.`;
  const longCodeLines = Array.from({ length: 180 }, (_, index) => `    const value_${String(index + 1).padStart(3, "0")} = ${index + 1}; // CODE-LINE-${String(index + 1).padStart(3, "0")}`).join("\n");
  const nearPageCodeLines = Array.from({ length: 48 }, (_, index) => `    // NEAR-LINE-${String(index + 1).padStart(3, "0")}`).join("\n");
  const longQuote = Array.from({ length: 80 }, (_, index) => `> Quote paragraph ${String(index + 1).padStart(3, "0")}: this is long enough to verify natural page flow, inner padding and extraction across page fragments.`).join("\n>\n");
  const longTableRows = Array.from({ length: 72 }, (_, index) => `| ROW-${String(index + 1).padStart(3, "0")} | Repeated body content remains readable on every physical page | ${index + 1} |`).join("\n");
  const wideTable = `| A | B | C | D | E | F | G | H |\n|---|---|---|---|---|---|---|---|\n| ${Array.from({ length: 8 }, (_, i) => `C${i + 1}`).join(" | ")} |`;
  const longTableIdentifier = `IDENTIFIER_${"segment_".repeat(24)}END`;
  const overlongHyphenatedSegment = `${"W".repeat(200)}-END`;
  const coverThemes = ["default", "technical", "academic", "minimal"].map((theme) => ({
    name: `page-chrome-cover-${theme}`,
    source: "# BODY-MARKER\n\nThe cover is a separate physical sheet.",
    options: { settings: { theme, cover: { enabled: true, title: "COVER-TITLE", subtitle: "COVER-SUBTITLE", author: "COVER-AUTHOR", organization: "COVER-ORG", date: "COVER-DATE" } } },
    expectedPages: [["COVER-TITLE", "COVER-SUBTITLE", "COVER-AUTHOR", "COVER-ORG", "COVER-DATE"], ["BODY-MARKER"]],
    coverGeometry: true,
  }));
  const coverLayoutFields = ["COVER-TTL", "COVER-SUB", "COVER-AUTH", "COVER-ORG", "COVER-DATE"];
  const coverLayoutSettings = {
    enabled: true,
    title: "COVER-TTL ONE\nCOVER-TTL TWO",
    subtitle: "COVER-SUB ONE\nCOVER-SUB TWO Niño acción ₽ 😀",
    author: "COVER-AUTH ONE\nCOVER-AUTH TWO",
    organization: "COVER-ORG ONE\nCOVER-ORG TWO",
    date: "COVER-DATE ONE\nCOVER-DATE TWO",
  };
  const coverLayoutCases = ["Montserrat", "Georgia", "Arial"].map((fontFamily) => ({
    name: `page-chrome-cover-layout-${fontFamily.toLowerCase().replace(/[^a-z]+/gu, "-")}`,
    source: "Cover layout audit body.",
    options: { settings: { typography: { fontFamily, fontSize: 16 }, cover: coverLayoutSettings } },
    expected: ["COVER-TTL ONE", "COVER-TTL TWO", "COVER-SUB TWO", "COVER-AUTH TWO", "COVER-ORG TWO", "COVER-DATE TWO", "Cover layout audit body"],
    coverLayoutAudit: { fields: coverLayoutFields, insetMm: 12, fontFamily },
  }));
  const decorationAlignments = ["left", "center", "right"].flatMap((alignment) => [
    { name: `page-chrome-header-${alignment}`, kind: "header", marker: `HEADER-${alignment.toUpperCase()}` },
    { name: `page-chrome-footer-${alignment}`, kind: "footer", marker: `FOOTER-${alignment.toUpperCase()}` },
  ].map(({ name, kind, marker }) => ({
    name,
    source: `First page body.\n\n:::pagebreak\n:::\n\nSecond page body.`,
    options: { settings: { margins: { top: 20, right: 30, bottom: 25, left: 10 }, [kind]: { enabled: true, text: marker, alignment } } },
    expectedPages: [[marker, "First page body"], [marker, "Second page body"]],
    decorationGeometry: { kind, alignment, marker, leftMm: 10, rightMm: 30, marginMm: kind === "header" ? 20 : 25 },
  })));
  const pageChromeCases = [
    ...coverThemes,
    ...coverLayoutCases,
    { name: "page-chrome-cover-only", source: "", options: { settings: { cover: { enabled: true, title: "ONLY-COVER" } } }, expectedPages: [["ONLY-COVER"]] },
    { name: "page-chrome-empty-cover", source: "", options: { settings: { cover: { enabled: true } } }, expectedPages: [[]], expectedOnlyFonts: [] },
    { name: "page-chrome-title-only-cover", source: "Body marker.", options: { settings: { cover: { enabled: true, title: "TITLE-ONLY" } } }, expectedPages: [["TITLE-ONLY"], ["Body marker"]] },
    { name: "page-chrome-empty-document-no-cover", source: "", expectedPages: [[]], expectedOnlyFonts: [] },
    { name: "page-chrome-cover-explicit-blanks", source: "First body.\n\n:::pagebreak\n:::\n\n:::pagebreak\n:::\n\nThird body.", options: { settings: { cover: { enabled: true, title: "COVER-BLANKS" } } }, expectedPages: [["COVER-BLANKS"], ["First body"], [], ["Third body"]] },
    { name: "page-chrome-cover-trailing-break", source: "Last body.\n\n:::pagebreak\n:::" , options: { settings: { cover: { enabled: true, title: "COVER-TRAILING" } } }, expectedPages: [["COVER-TRAILING"], ["Last body"], []] },
    { name: "page-chrome-cover-letter-landscape", source: "Letter landscape body.", paper: "letter-landscape", options: { settings: { pageSize: "letter", orientation: "landscape", margins: { top: 25, right: 15, bottom: 30, left: 35 }, cover: { enabled: true, title: "LETTER-LANDSCAPE" } } }, expectedPages: [["LETTER-LANDSCAPE"], ["Letter landscape body"]] },
    { name: "page-chrome-cover-long-fields", source: "Long cover body.", options: { settings: { cover: { enabled: true, title: "Long title for cover wrapping safely across a few lines", subtitle: "First subtitle line\nSecond subtitle line", author: "A long configured author name that wraps without being truncated", organization: "A local organization name with enough words to verify natural wrapping", date: "2026-11-30" } } }, expected: ["Long title", "Second subtitle line", "A long configured author", "A local organization", "2026-11-30", "Long cover body"] },
    { name: "page-chrome-cover-unicode", source: "Unicode body.", options: { settings: { cover: { enabled: true, title: "Español acción niño ₽ 😀", subtitle: "Japanese 漢" } } }, expected: ["Español", "acción", "niño", "₽", "U+1F600", "U+6F22"], expectedFallbackFamilies: ["DocmarkSignatureSans"], expectedUnsupportedCodePoints: ["U+1F600", "U+6F22"] },
    { name: "page-chrome-unicode-header-footer", source: "Unicode body.", options: { settings: { header: { enabled: true, text: "HEADER niño ₽ 😀", alignment: "left" }, footer: { enabled: true, text: "FOOTER acción", alignment: "right" } } }, expected: ["HEADER", "niño", "₽", "U+1F600", "FOOTER", "acción"], expectedFallbackFamilies: ["DocmarkSignatureSans"], expectedUnsupportedCodePoints: ["U+1F600"] },
    { name: "page-chrome-plain-text-security", source: "Security body.", options: { settings: { margins: { top: 30, bottom: 30 }, cover: { enabled: true, title: "<script>javascript:alert(1)</script>", subtitle: "[remote](https://example.com) ![x](https://example.com/x.svg) <svg onload=alert(1)>" }, header: { enabled: true, text: "<img src=https://example.com/x onerror=alert(1)>", alignment: "left" }, footer: { enabled: true, text: "javascript: https://example.com plain text", alignment: "right" } } }, expected: ["<script>", "javascript:alert(1", "</script>", "[remote]", "https://example.com", "<svg", "<img", "onerror=alert(1)>", "Security body"], expectedPages: [["<script>", "javascript:alert(1", "[remote]", "<svg"], ["<img", "onerror=alert(1)>", "Security body"]], securityInspection: true, expectedLinks: [] },
    { name: "page-chrome-cover-overflow", source: "", options: { settings: { cover: { enabled: true, title: "Excessively long title ".repeat(100) } } }, expectedError: "Cover content is too long" },
    { name: "page-chrome-decoration-overflow", source: "Body.", options: { settings: { header: { enabled: true, text: "A very long wrapping header that cannot fit into the configured top margin. ".repeat(10), alignment: "left" } } }, expectedError: "header text needs about" },
    { name: "page-chrome-small-margin-rejected", source: "Body.", options: { settings: { margins: { top: 5 }, header: { enabled: true, text: "Header", alignment: "left" } } }, expectedError: "margin below 10 mm" },
    { name: "page-chrome-code-only-no-decoration", source: "```text\nconst value = 1;\n```", expected: ["const", "value"], expectedOnlyFonts: ["LiberationMono"] },
    { name: "page-chrome-code-only-with-decoration", source: "```text\nconst value = 1;\n```", options: { settings: { header: { enabled: true, text: "Code page", alignment: "left" } } }, expected: ["const", "value", "Code page"], expectedFontFamilies: ["LiberationMono", "LiberationSans"] },
    ...decorationAlignments,
  ];
  const cases = [
    ...pageChromeCases,
    ...["default", "technical", "academic", "minimal"].map((theme) => ({
      name: `style-theme-${theme}`,
      source: visualFixture,
      options: { settings: { theme } },
      expected: ["Document styling and visual fidelity", "Heading two", "Heading six", "First list item", "blockquote", "Theme", "answer"],
    })),
    ...["default", "technical", "academic", "minimal"].map((theme) => ({
      name: `style-paragraph-spacing-${theme}`,
      source: "First spacer paragraph.\n\nSecond spacer paragraph.",
      options: { settings: { theme } },
      expected: ["First spacer paragraph", "Second spacer paragraph"],
    })),
    ...[9, 10, 11, 12, 14, 16].map((fontSize) => ({
      name: `style-font-size-${fontSize}`,
      source: "# Scaled heading\n\nTypography changes with the chosen base size.",
      options: { settings: { typography: { fontSize } } },
      expected: ["Scaled heading", "Typography changes"],
    })),
    ...["left", "center", "right", "justify"].map((alignment) => ({
      name: `style-alignment-${alignment}`,
      source: `Alignment marker ${alignment}: alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu. ${"The long line measures paragraph placement and justification across the printable width. ".repeat(3)}`,
      options: { settings: { typography: { alignment } } },
      expected: [`Alignment marker ${alignment}`],
    })),
    ...["default", "technical", "academic", "minimal"].map((theme) => ({
      name: `block-style-theme-${theme}`,
      source: blockStyleSource,
      options: { settings: { theme } },
      expected: ["Section border sample", "Quote with", "indented", "code", "second", "line", "centered cell", "Checked task", "After the horizontal rule"],
      expectedLinks: ["https://example.com/block-style", "https://example.com/quote", "https://example.com/table"],
      securityInspection: true,
    })),
    ...["default", "technical", "academic", "minimal"].map((theme) => ({
      name: `block-style-h2-border-${theme}`,
      source: "## Vector border measurement",
      options: { settings: { theme } },
      expected: ["Vector border measurement"],
      headingBorderTheme: theme,
    })),
    {
      name: "block-style-long-blockquote",
      source: `${longQuote}\n>\n> - Nested list also remains in the quote.\n>\n> > Nested quote ends after a page boundary.\n\nOutside quote continuation.`,
      options: { settings: { theme: "technical" } },
      expected: ["Quote paragraph 001", "Quote paragraph 080", "Outside quote continuation"],
      minimumPages: 2,
      verifyTextBounds: true,
    },
    {
      name: "block-style-code-near-page-limit",
      source: `Before code.\n\n${markdownFence}text\n${nearPageCodeLines}\n${markdownFence}\n\nAfter near-page code.`,
      options: { settings: { theme: "academic" } },
      expected: ["Before code", "NEAR-LINE-001", "NEAR-LINE-048", "After near-page code"],
      expectedLineCount: 48,
      verifyTextBounds: true,
    },
    {
      name: "block-style-code-multipage",
      source: `Before multipage code.\n\n${markdownFence}text\n${longCodeLines}\n${markdownFence}\n\nAfter multipage code.`,
      options: { settings: { theme: "technical" } },
      expected: ["Before multipage code", "CODE-LINE-001", "CODE-LINE-180", "After multipage code"],
      expectedLineCount: 180,
      minimumPages: 3,
      expectedFontFamilies: ["LiberationMono", "LiberationSans"],
      verifyTextBounds: true,
    },
    {
      name: "block-style-code-long-identifiers",
      source: `${markdownFence}text\nconst ${"unbroken_identifier_".repeat(16)} = 1;\n${markdownFence}\n\nAfter long line.`,
      expected: ["unbroken_identifier", "After long line"],
      expectedFontFamilies: ["LiberationMono", "LiberationSans"],
      verifyTextBounds: true,
    },
    {
      name: "block-style-hyphenated-overlong-segment-contexts",
      paper: "a4-landscape",
      source: `Inline ${String.fromCharCode(96)}${overlongHyphenatedSegment}${String.fromCharCode(96)}.\n\n${markdownFence}text\n${overlongHyphenatedSegment}\n${markdownFence}\n\n| ID | Value |\n|---|---|\n| table | ${overlongHyphenatedSegment} |\n\n> Outer quote ${overlongHyphenatedSegment}\n>\n> > Nested quote ${overlongHyphenatedSegment}`,
      options: { settings: {
        pageSize: "a4", orientation: "landscape", typography: { fontSize: 9 },
        margins: { top: 60, right: 20, bottom: 60, left: 20 },
        header: { enabled: true, text: overlongHyphenatedSegment, alignment: "left" },
        footer: { enabled: true, text: overlongHyphenatedSegment, alignment: "right" },
      } },
      expected: ["Inline", "Nested quote", "END"],
      expectedNormalizedTextIncludes: overlongHyphenatedSegment,
      expectedHyphenatedTokenOccurrences: { token: overlongHyphenatedSegment, minimum: 7 },
      verifyTextBounds: true,
    },
    {
      name: "page-chrome-cover-hyphenated-overlong-segment",
      source: "Cover body marker.",
      options: { settings: { typography: { fontSize: 9 }, cover: { enabled: true, title: overlongHyphenatedSegment } } },
      expectedError: "Cover content is too long to fit safely",
    },
    { name: "block-style-code-empty", source: "```text\n```\n\nFollowing empty code block.", expected: ["Following empty code block"], expectedOnlyFonts: ["LiberationSans"] },
    {
      name: "block-style-code-unicode-fallback",
      source: "```text\n    const price = '₽';\n```\n\nAfter code.",
      expected: ["price", "₽", "After code"],
      expectedFontFamilies: ["LiberationMono", "LiberationSans", "DocmarkSignatureSans"],
      expectedFallbackFamilies: ["DocmarkSignatureSans"],
      expectedTextSequence: "const price = '₽';",
    },
    {
      name: "block-style-wide-table-eight-columns",
      source: `${wideTable}\n\nAfter wide table.`,
      expected: ["C1", "C8", "After wide table"],
      verifyTextBounds: true,
    },
    {
      name: "block-style-table-long-identifier",
      source: `| ID | Description |\n|---|---|\n| 1 | ${longTableIdentifier} |\n\nAfter long identifier.`,
      expected: ["IDENTIFIER", "After long identifier"],
      expectedNormalizedTextIncludes: longTableIdentifier,
      verifyTextBounds: true,
    },
    {
      name: "block-style-table-multipage",
      source: `| ID | Description | Value |\n|---|---|---:|\n${longTableRows}\n\nAfter multipage table.`,
      expected: ["ROW-001", "ROW-072", "After multipage table"],
      minimumPages: 2,
      verifyTextBounds: true,
    },
    {
      name: "block-style-long-table-row",
      source: `| ID | Content |\n|---|---|\n| LONG-ROW | ${"Long wrapped cell content remains in its table row. ".repeat(70)} |\n\nAfter long row.`,
      expected: ["LONG-", "ROW", "After long row"],
      minimumPages: 2,
      verifyTextBounds: true,
    },
    {
      name: "block-style-long-line-list-and-tasks",
      source: `5. Started at five with [safe link](https://example.com/list).\n6. Multiline list item with inline \`code\`.\n   - Nested child with ₽ fallback.\n\n- [x] Checked task remains checked.\n- [ ] Unchecked task remains unchecked.\n\n| A | B |\n|:---|---:|\n| | [safe](https://example.com/table-task) |\n\n---`,
      expected: ["5.", "Started at five", "Checked task", "Unchecked task", "safe"],
      expectedLinks: ["https://example.com/list", "https://example.com/table-task"],
      securityInspection: true,
    },
    { name: "block-style-horizontal-rule-only", source: "---", expectedPages: [[]], expectedOnlyFonts: [] },
    {
      name: "style-asymmetric-margins",
      source: "# Margin coordinate\n\nThe left edge follows the independent millimeter margin.",
      options: { settings: { margins: { top: 18, right: 12, bottom: 24, left: 35 } } },
      expected: ["Margin coordinate", "left edge"],
      expectedMarginsPt: [35 * 72 / 25.4, 18 * 72 / 25.4, 12 * 72 / 25.4, 24 * 72 / 25.4],
    },
    {
      name: "style-letter-landscape",
      source: "# Letter landscape\n\nThe native PDF uses the Letter landscape media box.",
      options: { settings: { pageSize: "letter", orientation: "landscape" } },
      paper: "letter-landscape",
      expected: ["Letter landscape"],
    },
    {
      name: "style-heading-hierarchy",
      source: "# H1 hierarchy\n\n## H2 hierarchy\n\n### H3 hierarchy\n\n#### H4 hierarchy\n\n##### H5 hierarchy\n\n###### H6 hierarchy",
      expected: ["H1 hierarchy", "H2 hierarchy", "H3 hierarchy", "H4 hierarchy", "H5 hierarchy", "H6 hierarchy"],
    },
    {
      name: "style-hyperlink-fallback",
      source: "**Styled fallback:** [safe currency ₽ link](https://example.com/m7.4-style) and `inline code`.",
      options: { settings: { theme: "technical", typography: { alignment: "justify" } } },
      expected: ["Styled fallback", "currency", "₽", "inline", "code"],
      expectedFallbackFamilies: ["DocmarkSignatureSans"],
      expectedLinks: ["https://example.com/m7.4-style"],
      securityInspection: true,
    },
    { name: "basic-document", source: "# Título\n\nInformación y **negrita** con *cursiva*, ***ambos*** y `inlineToken`.", expected: ["Título", "Información", "inlineToken"] },
    { name: "unicode-document", source: "# Español\n\nInformación, acción, niño, pingüino, ¿Cómo estás? ¡Excelente!", expected: ["Información", "niño", "pingüino", "¿Cómo"] },
    { name: "tables-and-lists", source: "3. primero\n4. segundo\n   - anidado\n\n| A | B |\n|---|---|\n| celda | valor |", expected: ["primero", "segundo", "anidado", "celda", "valor"] },
    { name: "code-blocks", source: "> cita de prueba\n\n```js\nconst value = 10;\n```", expected: ["cita de prueba", "const", "value", "10;"] },
    { name: "code-only", source: "```txt\nconst value = 1;\n```", expected: ["const", "value", "1;"], expectedFontFamilies: ["LiberationMono"], expectedOnlyFonts: ["LiberationMono"] },
    { name: "code-only-page-breaks", source: "```txt\nfirstCode\n```\n\n:::pagebreak\n:::\n\n```txt\nsecondCode\n```", expectedPages: [["firstCode"], ["secondCode"]], expectedOnlyFonts: ["LiberationMono"] },
    { name: "inline-code-only", source: "`onlyInlineCode`", expected: ["onlyInlineCode"], expectedOnlyFonts: ["LiberationMono"] },
    { name: "empty-table-cells-with-code", source: "| code | empty |\n|---|---|\n| `tableCode` | |", expected: ["tableCode"], expectedOnlyFonts: ["LiberationSans-Bold", "LiberationMono"] },
    { name: "fallback-glyphs-only", source: "₽₹₸₺₼", expected: ["₽", "₹", "₸", "₺", "₼"], expectedOnlyFonts: ["DocmarkSignatureSans-Regular"] },
    { name: "fallback-priority-unsupported-tail", source: "ԤԥԦԧԨԩԮԯ⁒⁰ⁱ₸₹₺₼₽KÅ⅄Ↄ∅▷◁ⱮⱯ😀", expected: ["Ԥ", "Ɐ", "U+1F600"], expectedDiagnostics: ["U+1F600"], expectedOnlyFonts: ["LiberationSans", "DocmarkSignatureSans-Regular"] },
    { name: "empty-document", source: "", expectedPages: [[]], expectedOnlyFonts: [] },
    { name: "explicit-page-break", source: "# Primera\n\n:::pagebreak\n:::\n\n# Segunda", expectedPages: [["Primera"], ["Segunda"]] },
    { name: "leading-page-break", source: ":::pagebreak\n:::\n\nInicio", expectedPages: [[], ["Inicio"]] },
    { name: "trailing-page-break", source: "Contenido\n\n:::pagebreak\n:::", expectedPages: [["Contenido"], []] },
    { name: "consecutive-page-breaks", source: "Primero\n\n:::pagebreak\n:::\n\n:::pagebreak\n:::\n\nSegundo", expectedPages: [["Primero"], [], ["Segundo"]] },
    { name: "letter-landscape", source: "# Landscape", options: { landscape: true }, expected: ["Landscape"], paper: "letter-landscape" },
    { name: "code-indentation", source: "```python\ndef outer():\n    first = 1\n\n        nested = first + 1\n    return nested\n```\n\n```yaml\nroot:\n  list:\n    - value\n```\n\n```json\n{\n  \"root\": {\n    \"enabled\": true\n  }\n}\n```", expected: ["def", "outer():", "first", "nested", "return", "root:", "-", '"enabled":'] },
    { name: "line-height-compact", source: "Paragraph spacing test: alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu. ".repeat(3), options: { settings: { margins: { left: 70, right: 70 }, typography: { lineHeight: 1.2 } } }, expected: ["Paragraph spacing test"] },
    { name: "line-height-loose", source: "Paragraph spacing test: alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu. ".repeat(3), options: { settings: { margins: { left: 70, right: 70 }, typography: { lineHeight: 2 } } }, expected: ["Paragraph spacing test"] },
    { name: "m7.0-fixture", source: fixture, expected: ["Información", "pingüino", "Anidado", "Código"] },
    { name: "security", source: "", options: { links: [
      { label: "safe-https", url: "https://example.com" },
      { label: "safe-http", url: "http://example.com" },
      { label: "relative", url: "/local" },
      { label: "protocol-relative", url: "//example.com/path" },
      { label: "ambiguous", url: "https:example.com" },
      { label: "javascript", url: "javascript:alert(1)" },
    ] }, expected: ["safe-https", "safe-http", "relative", "protocol-relative", "ambiguous", "javascript"] },
    { name: "unicode-primary-font", source: "Primary: café; cafe\u0301; acción; Ελληνικά; Кириллица; ∑ → ≤ ≥.", expected: ["café", "acción", "Ελληνικά", "Кириллица", "∑", "→", "≤", "≥"] },
    { name: "unicode-fallback", source: "before A₽B after", expected: ["before", "A", "₽", "B", "after"], expectedTextSequence: "before A₽B after", expectedFallbackFamilies: ["DocmarkSignatureSans"] },
    { name: "unicode-combining-marks", source: "NFC café; NFD cafe\u0301; stacked a\u0308\u0304.", expected: ["NFC", "café", "NFD", "stacked"] },
    { name: "unicode-greek-cyrillic", source: "Greek: Ελληνικά, final ς; Cyrillic: Кириллица, Ёж.", expected: ["Ελληνικά", "ς", "Кириллица", "Ёж"] },
    { name: "unicode-mathematical-symbols", source: "Supported: ∑ − → ≤ ≥ ±. Fallback: ⟨x⟩ ∈ ⇒.", expected: ["∑", "−", "→", "≤", "≥", "±", "⟨", "x", "⟩", "∈", "⇒"], expectedTextSequence: "Fallback:", expectedFallbackFamilies: ["DejaVuMathTeXGyre"] },
    { name: "unicode-styled-fallback", source: "**bold ₽**, *italic ₽*, ***both ₽***, ~~strike ₽~~.", expected: ["bold", "italic", "both", "strike", "₽"], expectedTextSequence: "bold ₽, italic ₽, both ₽, strike ₽.", expectedFallbackFamilies: ["DocmarkSignatureSans"], expectedFontFamilies: ["DocmarkSignatureSans-Bold", "DocmarkSignatureSans-Italic", "DocmarkSignatureSans-BoldItalic"] },
    { name: "unicode-monospace", source: "```text\n    price = \"₽\"\n    next = \"e\u0301\"\n```", expected: ["price", "=", "₽", "next"], expectedFallbackFamilies: ["DocmarkSignatureSans"], expectedFontFamilies: ["LiberationMono", "DocmarkSignatureSans"] },
    { name: "unicode-unsupported-glyphs", source: "Unavailable: 😀 漢字.", expected: ["Unavailable", "[U+1F600]", "[U+6F22]", "[U+5B57]"], expectedUnsupportedCodePoints: ["U+1F600", "U+6F22", "U+5B57"] },
    { name: "unicode-fallback-link", source: "[A₽B](https://example.com/fallback)", expected: ["A", "₽", "B"], expectedTextSequence: "A₽B", expectedFallbackFamilies: ["DocmarkSignatureSans"], expectedLinks: ["https://example.com/fallback"] },
    { name: "unicode-advanced-latin", source: "Crème brûlée — “Office”, ‘affinity’… £ € ¥ ₽ © ® ™; fi fl ffi.", expected: ["Crème", "brûlée", "Office", "affinity", "ffi"], expectedFallbackFamilies: ["DocmarkSignatureSans"] },
    {
      name: "unicode-nfc-nfd-comparison",
      source: "NFC_cafe[café]; NFD_cafe[cafe\u0301]; NFC_n[ñ]; NFD_n[n\u0303]; NFC_u[ü]; NFD_u[u\u0308]; stacked[a\u0308\u0304].",
      expected: ["NFC_cafe", "NFD_cafe", "NFC_n", "NFD_n", "NFC_u", "NFD_u", "stacked"],
      expectedTextSequence: "NFC_cafe[café]; NFD_cafe[café]; NFC_n[ñ]; NFD_n[ñ]; NFC_u[ü]; NFD_u[ü]; stacked[ǟ].",
      extractionSamples: [
        { label: "NFC_cafe", source: "café" }, { label: "NFD_cafe", source: "cafe\u0301" },
        { label: "NFC_n", source: "ñ" }, { label: "NFD_n", source: "n\u0303" },
        { label: "NFC_u", source: "ü" }, { label: "NFD_u", source: "u\u0308" },
        { label: "stacked", source: "a\u0308\u0304" },
      ],
      expectedDiagnostics: ["Decomposed Unicode", "code-point-identical"],
    },
    {
      name: "unicode-code-extraction",
      source: "Plain_NFD[cafe\u0301]; inline `NFD_inline[cafe\u0301]`.\n\n```text\n    NFD_fenced[cafe\u0301]\n```",
      expected: ["Plain_NFD", "NFD_inline", "NFD_fenced"],
      extractionSamples: [
        { label: "Plain_NFD", source: "cafe\u0301" },
        { label: "NFD_inline", source: "cafe\u0301" },
        { label: "NFD_fenced", source: "cafe\u0301" },
      ],
      expectedDiagnostics: ["Decomposed Unicode", "exact code retrieval"],
    },
    {
      name: "unicode-technical-symbols",
      source: "∑ ∏ √ ∞ ≠ ≤ ≥ ± → ← ↔ ⇒ ⇔ € £ ¥ ₽ © ® ™ ∈ 🔒 ⚠ ⚠️",
      expected: ["∑", "∏", "√", "∞", "≠", "≤", "≥", "±", "→", "←", "↔", "⇒", "⇔", "€", "£", "¥", "₽", "©", "®", "™", "🔒", "⚠", "[U+26A0+U+FE0F]"],
      expectedFallbackFamilies: ["DocmarkSignatureSans", "DejaVuMathTeXGyre", "NotoSansSymbols2"],
      expectedUnsupportedCodePoints: ["U+26A0", "U+FE0F"],
    },
    {
      name: "emoji-standalone",
      source: "Qualified monochrome glyphs: 🔒 ⚠. Unresolved emoji: 😀 🚀 ✅ ❌ 📄.",
      expected: ["🔒", "⚠", "[U+1F600]", "[U+1F680]", "[U+2705]", "[U+274C]", "[U+1F4C4]"],
      expectedFallbackFamilies: ["NotoSansSymbols2"],
      expectedUnsupportedCodePoints: ["U+1F600", "U+1F680", "U+2705", "U+274C", "U+1F4C4"],
    },
    {
      name: "emoji-complex-sequences",
      source: "Unqualified sequences: ⚠️ 👩🏽‍💻 🇺🇳 1️⃣.",
      expected: ["[U+26A0+U+FE0F]", "[U+1F469+U+1F3FD+U+200D+U+1F4BB]", "[U+1F1FA+U+1F1F3]", "[U+0031+U+FE0F+U+20E3]"],
      expectedUnsupportedCodePoints: ["U+FE0F", "U+1F469", "U+1F3FD", "U+200D", "U+1F1FA", "U+20E3"],
    },
    {
      name: "unicode-unsupported-scripts",
      source: "Japanese こんにちは; Chinese 漢字; Korean 한글; Arabic مرحبا; Hebrew שלום; Hindi नमस्ते.",
      expected: ["Japanese", "Chinese", "Korean", "Arabic", "Hebrew", "Hindi", "[U+0645]", "[U+05E9]"],
      expectedUnsupportedCodePoints: ["U+0645", "U+05E9"],
      expectedDiagnostics: ["Bidirectional ordering is not supported"],
    },
    {
      name: "integrated-technical-document",
      source: "# Integrated technical export\n\nEspañol: acción, niño, pingüino; NFD cafe\u0301; **bold**, *italic*, ***both***. Safe [link](https://example.com/integrated).\n\n- Lista uno ₽\n- Lista dos ∈ ⇒ 🔒 ⚠\n\n| Elemento | Valor |\n|---|---:|\n| Precio | ₽ 12 |\n| Emoji | 🔒 ⚠️ 😀 |\n\n```python\n    total = 12\n    print(total)\n```\n\nMixed: Hello (שלום), Arabic مرحبا, 123.\n\n:::pagebreak\n:::\n\n## Continuation\n\nSecond page remains selectable; code-point markers are explicit.",
      expected: ["Integrated technical export", "acción", "U+05E9", "U+0645", "U+1F600", "Continuation", "Second page"],
      expectedPages: [["Integrated technical export"], ["Continuation"]],
      expectedFallbackFamilies: ["DocmarkSignatureSans", "DejaVuMathTeXGyre", "NotoSansSymbols2"],
      expectedLinks: ["https://example.com/integrated"],
      expectedDiagnostics: ["Decomposed Unicode", "Bidirectional ordering is not supported", "Qualified shaping is unsupported"],
      securityInspection: true,
    },
    {
      name: "integrated-font-fallback",
      source: "# Serif and fallback integration\n\nPrimary serif text, **bold**, *italic*, and ***combined emphasis***.\n\nCurrency ₽; operators ∈ ⇒; pictographs 🔒 ⚠.\n\n```text\n    fixed width = true\n```\n\n[Safe destination](https://example.com/font-integration)",
      options: { settings: { typography: { fontFamily: "Georgia" } } },
      expected: ["Serif and fallback integration", "Currency", "₽", "∈", "⇒", "🔒", "⚠", "fixed", "width"],
      expectedFallbackFamilies: ["LiberationSerif", "DocmarkSignatureSans", "DejaVuMathTeXGyre", "NotoSansSymbols2", "LiberationMono"],
      expectedLinks: ["https://example.com/font-integration"],
      securityInspection: true,
    },
  ];
  const familyMarkdown = `# Tipografía española\n\nNormal: acción, niño, pingüino, ¿Qué tal? ¡Sí!\n\n**Negrita**, *cursiva* y ***negrita cursiva***.\n\nCódigo en línea: \`monoToken\`.\n\n\`\`\`text\niiii\nWWWW\n    cuatro espacios\n\`\`\``;
  const familyCases = [
    ["font-family-arial", "Arial", "LiberationSans"],
    ["font-family-helvetica", "Helvetica", "LiberationSans"],
    ["font-family-georgia", "Georgia", "LiberationSerif"],
    ["font-family-times-new-roman", "Times New Roman", "LiberationSerif"],
    ["font-family-courier-new", "Courier New", "LiberationMono"],
    ["font-family-montserrat", "Montserrat", "DocmarkSignatureSans"],
  ].map(([name, fontFamily, expectedFontFamily]) => ({
    name,
    source: familyMarkdown,
    options: { settings: { typography: { fontFamily } } },
    expected: ["acción", "niño", "pingüino", "Negrita", "cursiva", "monoToken", "cuatro", "espacios"],
    expectedFontFamily,
    expectedVariants: ["Regular", "Bold", "Italic", "BoldItalic"],
    documentFontFamily: fontFamily,
  }));
  cases.push(...familyCases);

  const artifactAliases = [
    ["font-variants.pdf", "font-family-montserrat.pdf"],
    ["sans-serif-document.pdf", "font-family-arial.pdf"],
    ["serif-document.pdf", "font-family-georgia.pdf"],
    ["monospace-code.pdf", "code-indentation.pdf"],
    ["spanish-unicode.pdf", "unicode-document.pdf"],
    ["font-substitution.pdf", "font-family-georgia.pdf"],
  ];
  const retainedPdfs = new Set([
    ...cases.map(({ name }) => `${name}.pdf`),
    ...artifactAliases.map(([alias]) => alias),
    "font-family-comparison.pdf",
    "editor-download.pdf",
    "editor-montserrat-download.pdf",
    "editor-vinext-download.pdf",
  ]);
  for (const existing of await readdir(out)) {
    if (existing.endsWith(".pdf") && !retainedPdfs.has(existing)) await unlink(path.join(out, existing));
  }
  const report = {
    runtime: "Vite browser harness using Docmark's production semantic model, PDF adapter, registry, and pdfmake 0.3.15 browser build",
    externalRequests,
    documents: {},
    lineHeightMeasurements: {},
    generationMeasurements: [],
    fontCoverage: {
      metadataPath: "src/lib/pdf/fonts/coverage.generated.json",
      metadataBytes: coverageMetadataBytes,
      schemaVersion: coverageMetadata.schemaVersion,
      generator: coverageMetadata.generator,
      fontToolsVersion: coverageMetadata.fontToolsVersion,
      assets: Object.fromEntries(Object.entries(coverageMetadata.assets).map(([assetPath, asset]) => [assetPath, {
        sha256: asset.sha256,
        bytes: asset.bytes,
        codePoints: asset.codePoints,
        ranges: asset.ranges.length,
      }])),
    },
  };

  for (const item of cases) {
    const generationStart = performance.now();
    const result = await page.evaluate(([source, options]) => window.generatePdf(source, options), [item.source, item.options ?? {}]);
    const generationMs = performance.now() - generationStart;
    if (item.expectedError) {
      assert.ok(result.error?.includes(item.expectedError), `${item.name}: expected recoverable error containing ${item.expectedError}, received ${result.error ?? "a PDF"}`);
      report.documents[item.name] = { recoverableError: result.error, generationMs, expectedError: item.expectedError };
      report.generationMeasurements.push({ name: item.name, generationMs, outputBytes: 0, recoverableError: result.error });
      continue;
    }
    assert.ok(!result.error, `${item.name}: ${result.error ?? ""} ${result.cause ?? ""} fonts=${JSON.stringify(result.fonts)} assets=${JSON.stringify(result.assets)}`);
    const bytes = Buffer.from(result.bytes);
    assert.ok(bytes.subarray(0, 5).equals(Buffer.from("%PDF-")), `${item.name}: PDF signature`);
    const file = path.join(out, `${item.name}.pdf`);
    await writeFile(file, bytes);
    const pdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
    const pages = [];
    const measurements = {};
    const pdfjsRawPages = [];
    const annotations = [];
    const pageViews = [];
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const current = await pdf.getPage(pageNumber);
      const content = await current.getTextContent();
      const textItems = content.items.map((entry) => "str" in entry ? entry.str : "");
      pages.push(textItems.join(" "));
      pdfjsRawPages.push(textItems.join(""));
      annotations.push(...await current.getAnnotations());
      pageViews.push(current.view);
    }
    if (item.expected) {
      const text = pages.join("\n");
      for (const expected of item.expected) assert.ok(text.includes(expected), `${item.name}: missing ${expected}`);
    }
    if (item.expectedPages) {
      assert.equal(pages.length, item.expectedPages.length, `${item.name}: page count`);
      item.expectedPages.forEach((expected, index) => {
        for (const value of expected) assert.ok(pages[index].includes(value), `${item.name}: page ${index + 1} missing ${value}`);
        if (!expected.length) assert.equal(pages[index].trim(), "", `${item.name}: expected blank page ${index + 1}`);
      });
    }
    if (item.coverGeometry) {
      const coverItems = (await (await pdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry && entry.str.trim());
      const title = coverItems.find((entry) => entry.str.includes("COVER-TITLE"));
      const author = coverItems.find((entry) => entry.str.includes("COVER-AUTHOR"));
      assert.ok(title && author, `${item.name}: cover title and metadata coordinates must be measurable`);
      const centerX = title.transform[4] + title.width / 2;
      assert.ok(Math.abs(centerX - pageViews[0][2] / 2) < 4, `${item.name}: title must be centered on the physical page`);
      assert.ok(author.transform[5] < 180, `${item.name}: metadata remains in the lower cover region`);
      measurements.coverCoordinatesPt = {
        title: { x: title.transform[4], y: title.transform[5], width: title.width, centerX },
        author: { x: author.transform[4], y: author.transform[5], width: author.width },
        insetPt: 20 * 72 / 25.4,
      };
    }
    if (item.coverLayoutAudit) {
      const geometry = item.coverLayoutAudit;
      const coverPage = await pdf.getPage(1);
      const coverContent = (await coverPage.getTextContent()).items.filter((entry) => "str" in entry && entry.str.trim());
      const [pageLeft, pageBottom, pageRight, pageTop] = coverPage.view;
      const insetPt = geometry.insetMm * 72 / 25.4;
      const fields = geometry.fields.map((field) => {
        const matching = coverContent.filter((entry) => entry.str.includes(field));
        assert.ok(matching.length > 0, `${item.name}: ${field} is present on the cover`);
        const bounds = {
          left: Math.min(...matching.map((entry) => entry.transform[4])),
          right: Math.max(...matching.map((entry) => entry.transform[4] + entry.width)),
          bottom: Math.min(...matching.map((entry) => entry.transform[5])),
          top: Math.max(...matching.map((entry) => entry.transform[5] + entry.height)),
          lines: [...new Set(matching.map((entry) => Math.round(entry.transform[5] * 10) / 10))].sort((a, b) => b - a),
        };
        assert.ok(bounds.left >= pageLeft + insetPt - 1, `${item.name}: ${field} stays inside the left cover inset`);
        assert.ok(bounds.right <= pageRight - insetPt + 1, `${item.name}: ${field} stays inside the right cover inset`);
        assert.ok(bounds.bottom >= pageBottom + insetPt - 1, `${item.name}: ${field} stays inside the bottom cover inset`);
        assert.ok(bounds.top <= pageTop - insetPt + 1, `${item.name}: ${field} stays inside the top cover inset`);
        return { field, ...bounds };
      });
      for (let index = 1; index < fields.length; index += 1) {
        assert.ok(fields[index - 1].bottom > fields[index].top, `${item.name}: ${fields[index - 1].field} and ${fields[index].field} do not overlap`);
      }
      measurements.coverLayoutGeometryPt = { fontFamily: geometry.fontFamily, insetPt, fields };
    }
    if (item.decorationGeometry) {
      const geometry = item.decorationGeometry;
      const pageWidth = pageViews[0][2];
      const pageHeight = pageViews[0][3];
      const contentLeft = geometry.leftMm * 72 / 25.4;
      const contentWidth = pageWidth - (geometry.leftMm + geometry.rightMm) * 72 / 25.4;
      const slotWidth = contentWidth / 3;
      const slot = geometry.alignment === "left" ? 0 : geometry.alignment === "center" ? 1 : 2;
      const expectedCenterX = contentLeft + slot * slotWidth + slotWidth / 2;
      const areaPt = Math.max(geometry.marginMm, 10) * 72 / 25.4;
      const positions = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const pageItems = (await (await pdf.getPage(pageNumber)).getTextContent()).items.filter((entry) => "str" in entry);
        const marker = pageItems.find((entry) => entry.str.includes(geometry.marker));
        assert.ok(marker, `${item.name}: ${geometry.marker} is present on physical page ${pageNumber}`);
        const centerX = marker.transform[4] + marker.width / 2;
        const centerYFromBottom = marker.transform[5] + marker.height / 2;
        const targetCenterYFromBottom = geometry.kind === "header" ? pageHeight - areaPt / 2 : areaPt / 2;
        if (geometry.alignment === "center") assert.ok(Math.abs(centerX - expectedCenterX) < 5, `${item.name}: center slot follows content-area center`);
        if (geometry.alignment === "left") assert.ok(Math.abs(marker.transform[4] - contentLeft) < 4, `${item.name}: left slot follows content left edge`);
        if (geometry.alignment === "right") assert.ok(Math.abs(marker.transform[4] + marker.width - (pageWidth - geometry.rightMm * 72 / 25.4)) < 5, `${item.name}: right slot follows content right edge`);
        assert.ok(Math.abs(centerYFromBottom - targetCenterYFromBottom) < 12, `${item.name}: vertical center matches physical decoration area`);
        positions.push({ pageNumber, x: marker.transform[4], y: marker.transform[5], width: marker.width, height: marker.height, centerX, centerYFromBottom });
      }
      measurements.decorationCoordinatesPt = { kind: geometry.kind, alignment: geometry.alignment, areaPt, positions };
    }
    if (item.minimumPages) assert.ok(pdf.numPages >= item.minimumPages, `${item.name}: expected at least ${item.minimumPages} naturally flowed pages, found ${pdf.numPages}`);
    if (item.expectedMarginsPt) {
      const firstItem = (await (await pdf.getPage(1)).getTextContent()).items.find((entry) => "str" in entry && entry.str.trim());
      assert.ok(firstItem && Math.abs(firstItem.transform[4] - item.expectedMarginsPt[0]) < 3, `${item.name}: first text x position follows the left margin`);
      measurements.measuredTextOriginPt = { x: firstItem.transform[4], y: firstItem.transform[5] };
    }
    if (item.paper === "letter-landscape") {
      assert.ok(Math.abs(pageViews[0][2] - 792) < 2);
      assert.ok(Math.abs(pageViews[0][3] - 612) < 2);
    } else if (item.paper === "letter-portrait") {
      assert.ok(Math.abs(pageViews[0][2] - 612) < 2);
      assert.ok(Math.abs(pageViews[0][3] - 792) < 2);
    } else if (item.paper === "a4-landscape") {
      assert.ok(Math.abs(pageViews[0][2] - 841.89) < 2);
      assert.ok(Math.abs(pageViews[0][3] - 595.28) < 2);
    } else {
      assert.ok(Math.abs(pageViews[0][2] - 595.28) < 2);
      assert.ok(Math.abs(pageViews[0][3] - 841.89) < 2);
    }

    const fonts = spawnSync("pdffonts", [file], { encoding: "utf8" });
    assert.equal(fonts.status, 0, fonts.stderr);
    if (item.expectedFontFamily) {
      const fontNames = fonts.stdout.split("\n").slice(2).map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
      for (const variant of item.expectedVariants ?? ["Regular"]) {
        const expectedName = variant === "Regular" && !item.expectedFontFamily.startsWith("Docmark")
          ? item.expectedFontFamily
          : `${item.expectedFontFamily}-${variant}`;
        assert.ok(fontNames.some((name) => name.endsWith(expectedName)), `${item.name}: expected embedded ${expectedName}; found ${fontNames.join(", ")}`);
      }
      const relevantRows = fonts.stdout.split("\n").slice(2).filter((line) => line.trim() && line.includes(item.expectedFontFamily));
      assert.ok(relevantRows.length > 0, `${item.name}: expected embedded family ${item.expectedFontFamily}`);
      assert.ok(relevantRows.every((line) => /yes\s+yes\s+yes/.test(line)), `${item.name}: every ${item.expectedFontFamily} face must be embedded, subset, and have Unicode mapping`);
    }
    const fontNames = fonts.stdout.split("\n").slice(2).map((line) => line.trim().split(/\s+/)[0]).filter(Boolean);
    if (item.expectedOnlyFonts) {
      const actualFamilies = fontNames.map((name) => name.replace(/^[A-Z]{6}\+/, "")).sort();
      assert.deepEqual(actualFamilies, [...item.expectedOnlyFonts].sort(), `${item.name}: unexpected font assets were embedded`);
    }
    for (const family of item.expectedFontFamilies ?? []) {
      assert.ok(fontNames.some((name) => name.includes(family)), `${item.name}: expected actual embedded font ${family}; found ${fontNames.join(", ")}`);
    }
    for (const family of item.expectedFallbackFamilies ?? []) {
      assert.ok(fontNames.some((name) => name.includes(family)), `${item.name}: expected actual fallback font ${family}; found ${fontNames.join(", ")}`);
    }
    if (item.name === "code-indentation") {
      const codePdf = await getDocument({ data: new Uint8Array(bytes), useSystemFonts: true }).promise;
      const codePage = await codePdf.getPage(1);
      const items = (await codePage.getTextContent()).items.filter((entry) => "str" in entry);
      const find = (needle) => items.find((entry) => entry.str.includes(needle));
      const zero = find("def");
      const one = find("first");
      const nested = find("nested");
      assert.ok(zero && one && nested, "Python code lines must be extractable");
      assert.ok(one.transform[4] - zero.transform[4] > 8, "four leading spaces must move the text's physical x position");
      assert.ok(nested.transform[4] - one.transform[4] > 8, "nested indentation must move text further right");
      assert.ok(zero.transform[5] - one.transform[5] > 8, "multiline code must be vertically composed");
      const narrow = items.find((entry) => entry.str.trim() === "iiii");
      const wide = items.find((entry) => entry.str.trim() === "WWWW");
      if (narrow && wide) assert.ok(Math.abs(narrow.width - wide.width) < 0.05, "equal-length code strings must have equal mono advances");
      assert.ok(fonts.stdout.includes("LiberationMono"), "fenced code must embed the dedicated mono family");
    }
    if (item.name === "unicode-monospace") {
      const codeItems = (await (await pdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry);
      const price = codeItems.find((entry) => entry.str.includes("price"));
      const next = codeItems.find((entry) => entry.str.includes("next"));
      assert.ok(price && next, "Unicode code lines remain extractable");
      assert.ok(price.transform[4] > 70, "fenced code retains four-space indentation despite font fallback");
      assert.ok(Math.abs(price.transform[4] - next.transform[4]) < 0.05, "code indentation remains aligned across fallback runs");
      assert.ok(fontNames.some((name) => name.includes("LiberationMono")), "code embeds its configured monospace face");
    }
    if (item.documentFontFamily) {
      const codePage = await pdf.getPage(1);
      const codeItems = (await codePage.getTextContent()).items.filter((entry) => "str" in entry);
      const narrow = codeItems.find((entry) => entry.str.trim() === "iiii");
      const wide = codeItems.find((entry) => entry.str.trim() === "WWWW");
      assert.ok(narrow && wide, `${item.name}: representative code strings must remain extractable`);
      assert.ok(Math.abs(narrow.width - wide.width) < 0.05, `${item.name}: monospaced characters must have equal advances`);
      assert.match(fonts.stdout, /LiberationMono/);
    }
    if (item.name === "line-height-compact" || item.name === "line-height-loose") {
      const textItems = (await (await pdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry && entry.str.trim());
      const ys = [...new Set(textItems.map((entry) => Math.round(entry.transform[5] * 100) / 100))].sort((left, right) => right - left);
      const gaps = ys.slice(1).map((value, index) => ys[index] - value).filter((gap) => gap > 2);
      assert.ok(gaps.length >= 3, `${item.name}: expected several physically wrapped text lines`);
      const sortedGaps = [...gaps].sort((left, right) => left - right);
      report.lineHeightMeasurements[item.name] = sortedGaps[Math.floor(sortedGaps.length / 2)];
    }
    if (item.name.startsWith("style-alignment-")) {
      const pageContent = await (await pdf.getPage(1)).getTextContent();
      const textItems = pageContent.items.filter((entry) => "str" in entry && entry.str.trim());
      const first = textItems[0];
      const pageWidthPt = pageViews[0][2];
      const measured = { firstTextX: first.transform[4], firstTextWidth: first.width, pageWidthPt };
      if (item.name.endsWith("center")) assert.ok(Math.abs(first.transform[4] - (pageWidthPt - first.width) / 2) < 4, `${item.name}: text is centered by its actual coordinates`);
      if (item.name.endsWith("right")) assert.ok(Math.abs(first.transform[4] + first.width - (pageWidthPt - 56.7)) < 5, `${item.name}: text ends at the right margin`);
      if (item.name.endsWith("left")) assert.ok(Math.abs(first.transform[4] - 56.7) < 3, `${item.name}: text starts at the left margin`);
      if (item.name.endsWith("justify")) assert.ok(first.width > pageWidthPt - 2 * 56.7 - 4, `${item.name}: justified first line spans the available measure`);
      measurements.measuredAlignment = measured;
    }
    if (item.name.startsWith("style-paragraph-spacing-")) {
      const textItems = (await (await pdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry && entry.str.trim());
      const first = textItems.find((entry) => entry.str.includes("First spacer paragraph"));
      const second = textItems.find((entry) => entry.str.includes("Second spacer paragraph"));
      assert.ok(first && second, `${item.name}: both paragraph lines are extractable`);
      const gapPt = first.transform[5] - second.transform[5];
      report.themeParagraphSpacingMeasurements ??= {};
      report.themeParagraphSpacingMeasurements[item.name.slice("style-paragraph-spacing-".length)] = gapPt;
      measurements.paragraphBaselineGapPt = gapPt;
    }
    if (item.name.startsWith("style-font-size-")) {
      const size = Number(item.name.slice("style-font-size-".length));
      const heading = (await (await pdf.getPage(1)).getTextContent()).items.find((entry) => "str" in entry && entry.str.includes("Scaled heading"));
      assert.ok(heading, `${item.name}: scaled heading is extractable`);
      report.fontSizeHeadingHeights ??= {};
      report.fontSizeHeadingHeights[size] = heading.height;
      measurements.headingTextHeight = heading.height;
    }
    if (item.name === "style-heading-hierarchy") {
      const items = (await (await pdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry && /H[1-6] hierarchy/.test(entry.str));
      const heights = Object.fromEntries(items.map((entry) => [entry.str.slice(0, 2), entry.height]));
      assert.ok(heights.H1 > heights.H2 && heights.H2 > heights.H3 && heights.H3 > heights.H4, `${item.name}: rendered heading sizes have measurable hierarchy`);
      assert.ok(Math.abs(heights.H5 - heights.H6) < 0.1, `${item.name}: H5/H6 retain inherited CSS size rather than invented sizes`);
      measurements.headingHeightsPt = heights;
    }
    if (item.name.startsWith("style-theme-")) {
      const operatorList = await (await pdf.getPage(1)).getOperatorList();
      const colorOperators = operatorList.fnArray.flatMap((fn, index) => fn === OPS.setFillRGBColor ? [operatorList.argsArray[index]] : []);
      measurements.pdfColorOperators = colorOperators;
      const expectedHeadingColor = {
        default: "#20211e", technical: "#243747", academic: "#302d29", minimal: "#292c29",
      }[item.name.slice("style-theme-".length)];
      assert.ok(colorOperators.some((color) => color.includes(expectedHeadingColor)), `${item.name}: expected heading theme color is present in PDF drawing operations`);
    }
    if (item.headingBorderTheme) {
      const borderColor = PDF_THEME_TOKENS[item.headingBorderTheme].headingBorderColor;
      const operations = await (await pdf.getPage(1)).getOperatorList();
      let currentColor = "";
      let currentWidth = 0;
      const matchingRules = [];
      for (let index = 0; index < operations.fnArray.length; index += 1) {
        const operation = operations.fnArray[index];
        if (operation === OPS.setStrokeRGBColor) currentColor = operations.argsArray[index][0];
        if (operation === OPS.setLineWidth) currentWidth = operations.argsArray[index][0];
        if (operation !== OPS.constructPath) continue;
        const [pathType, , rawBounds] = operations.argsArray[index];
        if (pathType !== 20 || !rawBounds) continue;
        const bounds = [rawBounds[0], rawBounds[1], rawBounds[2], rawBounds[3]];
        const width = bounds[2] - bounds[0];
        const height = bounds[3] - bounds[1];
        if (currentColor === borderColor && Math.abs(height) < 2 && width > documentStyleContentWidth(pageViews[0]) - 4) {
          matchingRules.push({ width, height, lineWidth: currentWidth, color: currentColor });
        }
      }
      const expectedRules = item.headingBorderTheme === "academic" ? 2 : item.headingBorderTheme === "minimal" ? 0 : 1;
      assert.equal(matchingRules.length, expectedRules, `${item.name}: actual vector border line count`);
      if (matchingRules.length) assert.ok(matchingRules.every(({ lineWidth }) => lineWidth <= 1), `${item.name}: border stroke remains close to the CSS pixel thickness`);
      measurements.headingBorderVectorRules = matchingRules;
    }
    if (item.name === "security") {
      const actualUrls = annotations.map((annotation) => annotation.url).filter(Boolean);
      assert.deepEqual([...new Set(actualUrls)].sort(), ["http://example.com/", "https://example.com/"]);
      assert.ok(annotations.every((annotation) => annotation.subtype === "Link"));
      assert.equal(await pdf.getAttachments(), null);
      assert.equal(await pdf.getJSActions(), null);
      const inspection = spawnSync("python3", [
        "scripts/inspect_pdf_actions.py", file,
        "--allow-uri", "https://example.com/",
        "--allow-uri", "http://example.com/",
      ], { encoding: "utf8" });
      assert.equal(inspection.status, 0, inspection.stderr);
      report.securityInspection = JSON.parse(inspection.stdout);
    }
    if (item.securityInspection) {
      const actualUrls = annotations.map((annotation) => annotation.url).filter(Boolean);
      assert.deepEqual([...new Set(actualUrls)].sort(), [...(item.expectedLinks ?? [])].sort(), `${item.name}: only its declared safe URI links are present`);
      assert.ok(annotations.every((annotation) => annotation.subtype === "Link"), `${item.name}: annotations are limited to links`);
      assert.equal(await pdf.getAttachments(), null, `${item.name}: no embedded files`);
      assert.equal(await pdf.getJSActions(), null, `${item.name}: no JavaScript actions`);
      const inspection = spawnSync("python3", [
        "scripts/inspect_pdf_actions.py", file,
        ...(item.expectedLinks ?? []).flatMap((url) => ["--allow-uri", url]),
      ], { encoding: "utf8" });
      assert.equal(inspection.status, 0, `${item.name}: ${inspection.stderr}`);
      (report.integratedSecurityInspections ??= {})[item.name] = JSON.parse(inspection.stdout);
    }
    const textFile = spawnSync("pdftotext", ["-enc", "UTF-8", file, "-"], { encoding: "utf8" });
    assert.equal(textFile.status, 0, `${item.name}: pdftotext failed: ${textFile.stderr}`);
    if (item.expectedNormalizedTextIncludes) {
      assert.ok(textFile.stdout.replace(/\s/g, "").includes(item.expectedNormalizedTextIncludes), `${item.name}: wrapped extraction must retain every identifier character`);
    }
    if (item.expectedHyphenatedTokenOccurrences) {
      const { token, minimum } = item.expectedHyphenatedTokenOccurrences;
      const exactOccurrences = textFile.stdout.replace(/\s/g, "").split(token).length - 1;
      assert.ok(exactOccurrences >= minimum, `${item.name}: inline, code, table, nested quote, header and footer token copies remain extractable (found ${exactOccurrences})`);
      measurements.hyphenatedTokenOccurrences = { tokenLength: token.length, exactOccurrences, minimum };
    }
    if (item.coverTextInsetMm) {
      const page = await pdf.getPage(1);
      const [left, bottom, right, top] = page.view;
      const insetPt = item.coverTextInsetMm * 72 / 25.4;
      const coverItems = (await page.getTextContent()).items.filter((entry) => "str" in entry && entry.str.trim());
      for (const entry of coverItems) {
        assert.ok(entry.transform[4] >= left + insetPt - 2, `${item.name}: cover text stays inside left inset`);
        assert.ok(entry.transform[4] + entry.width <= right - insetPt + 2, `${item.name}: cover text stays inside right inset`);
        assert.ok(entry.transform[5] >= bottom + insetPt - 2, `${item.name}: cover text stays inside bottom inset`);
        assert.ok(entry.transform[5] + entry.height <= top - insetPt + 2, `${item.name}: cover text stays inside top inset`);
      }
      measurements.coverTextInsetPt = insetPt;
    }
    if (item.verifyTextBounds) {
      const maxRight = pageViews[0][2] - 56.7;
      const bounds = [];
      for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
        const content = await (await pdf.getPage(pageNumber)).getTextContent();
        for (const textItem of content.items) {
          if (!("str" in textItem) || !textItem.str.trim()) continue;
          const right = textItem.transform[4] + textItem.width;
          assert.ok(right <= maxRight + 3, `${item.name}: text exceeds printable right edge (${right} > ${maxRight})`);
          bounds.push({ text: textItem.str, left: textItem.transform[4], right });
        }
      }
      measurements.printableTextBounds = { maxRight, maxMeasuredRight: Math.max(...bounds.map(({ right }) => right)) };
    }
    if (item.expectedLineCount) {
      for (let line = 1; line <= item.expectedLineCount; line += 1) {
        const token = item.name.includes("near-page") ? `NEAR-LINE-${String(line).padStart(3, "0")}` : `CODE-LINE-${String(line).padStart(3, "0")}`;
        const matches = textFile.stdout.match(new RegExp(token, "g")) ?? [];
        assert.equal(matches.length, 1, `${item.name}: ${token} must be extracted exactly once`);
      }
      measurements.extractedSourceLineCount = item.expectedLineCount;
    }
    if (item.expectedTextSequence) assert.ok(textFile.stdout.includes(item.expectedTextSequence), `${item.name}: fallback inserted whitespace or changed text order`);
    if (item.extractionSamples) {
      for (const sample of item.extractionSamples) {
        const pdfjsText = extractBracketed(pdfjsRawPages.join("\n"), sample.label);
        const popplerText = extractBracketed(textFile.stdout, sample.label);
        const comparison = {
          label: sample.label,
          sourceCodePoints: toCodePoints(sample.source),
          pdfjsCodePoints: toCodePoints(pdfjsText),
          popplerCodePoints: toCodePoints(popplerText),
          pdfjsExactCodePointMatch: pdfjsText === sample.source,
          popplerExactCodePointMatch: popplerText === sample.source,
          pdfjsCanonicallyEquivalent: pdfjsText.normalize("NFC") === sample.source.normalize("NFC"),
          popplerCanonicallyEquivalent: popplerText.normalize("NFC") === sample.source.normalize("NFC"),
        };
        assert.equal(comparison.pdfjsCanonicallyEquivalent, true, `${item.name}/${sample.label}: PDF.js text must remain canonically equivalent`);
        assert.equal(comparison.popplerCanonicallyEquivalent, true, `${item.name}/${sample.label}: Poppler text must remain canonically equivalent`);
        (report.unicodeExtractionComparisons ??= []).push({ document: item.name, ...comparison });
      }
    }
    for (const codePoint of item.expectedUnsupportedCodePoints ?? []) {
      assert.ok(result.diagnostics.some(({ message }) => message.includes(codePoint)), `${item.name}: missing visible diagnostic for ${codePoint}`);
    }
    for (const diagnostic of item.expectedDiagnostics ?? []) {
      assert.ok(result.diagnostics.some(({ message }) => message.includes(diagnostic)), `${item.name}: missing diagnostic ${diagnostic}`);
    }
    for (const link of item.expectedLinks ?? []) assert.ok(annotations.some(({ url }) => url === link), `${item.name}: missing safe link annotation ${link}`);
    if (item.name === "unicode-combining-marks") {
      assert.ok((textFile.stdout.match(/café/g) ?? []).length >= 2, "both NFC and NFD source examples remain extractable; the PDF shaper may canonical-compose NFD output");
      assert.ok(textFile.stdout.includes("a\u0308\u0304".normalize("NFC")), "stacked marks remain extractable after the font shaper's canonical composition");
    }
    if (item.name === "unicode-monospace") {
      const extractedCode = textFile.stdout.replace(/\s/g, "");
      assert.ok(extractedCode.includes('next="é"') || extractedCode.includes('next="e\u0301"'), "code extraction preserves a canonically equivalent NFD/NFC value; source Markdown and fidelity diagnostics remain unchanged");
    }
    if (item.name.startsWith("font-family-")) {
      for (const expected of ["acción", "niño", "pingüino"]) assert.ok(textFile.stdout.includes(expected), `${item.name}: pdftotext omitted ${expected}`);
      if (item.documentFontFamily === "Montserrat") {
        assert.ok(!result.diagnostics.some(({ message }) => message.includes("Montserrat is approximated")), "the OFL Montserrat design mapping should not report a substitution");
      } else {
        assert.ok(result.diagnostics.some(({ kind, message }) => kind === "approximation" && message.includes("embedded")), `${item.name}: selected document family should disclose its embedded approximation`);
      }
    }
    report.documents[item.name] = {
      bytes: bytes.length,
      pages: pdf.numPages,
      generationMs,
      documentFontFamily: item.documentFontFamily ?? null,
      pageTexts: pages,
      dimensions: pageViews,
      textAssertions: item.expected ?? [],
      fonts: fonts.stdout,
      annotations: annotations.map(({ subtype, url }) => ({ subtype, url })),
      diagnostics: result.diagnostics,
      measurements,
      fontResolution: {
        embeddedFonts: fontNames,
        expectedFallbackFamilies: item.expectedFallbackFamilies ?? [],
        unsupportedCodePoints: item.expectedUnsupportedCodePoints ?? [],
        qualifiedFallbackFamilies: item.expectedFallbackFamilies ?? [],
        extractedRawTextCodePoints: toCodePoints(pdfjsRawPages.join("\n")),
      },
    };
    report.generationMeasurements.push({ name: item.name, generationMs, outputBytes: bytes.length });
  }

  assert.ok(
    report.lineHeightMeasurements["line-height-loose"] > report.lineHeightMeasurements["line-height-compact"] * 1.3,
    "the selected line height must change actual PDF line spacing",
  );
  assert.ok(report.themeParagraphSpacingMeasurements.technical < report.themeParagraphSpacingMeasurements.default, "Technical theme's tighter paragraph spacing changes actual baselines");
  assert.ok(report.themeParagraphSpacingMeasurements.academic > report.themeParagraphSpacingMeasurements.default, "Academic theme's roomier paragraph spacing changes actual baselines");
  const sizeMeasurements = report.fontSizeHeadingHeights;
  for (const size of [10, 11, 12, 14, 16]) {
    assert.ok(Math.abs(sizeMeasurements[size] / sizeMeasurements[9] - size / 9) < 0.02, `heading height must scale with the selected ${size}pt base font size`);
  }

  const comparisonDirectory = path.join(out, "comparisons");
  await mkdir(comparisonDirectory, { recursive: true });
  const visualSamples = [
    ...["default", "technical", "academic", "minimal"].map((theme) => `style-theme-${theme}`),
    ...["default", "technical", "academic", "minimal"].map((theme) => `block-style-theme-${theme}`),
    ...["default", "technical", "academic", "minimal"].map((theme) => `block-style-h2-border-${theme}`),
    "style-heading-hierarchy",
    ...["default", "technical", "academic", "minimal"].map((theme) => `style-paragraph-spacing-${theme}`),
    ...["left", "center", "right", "justify"].map((alignment) => `style-alignment-${alignment}`),
    "style-hyperlink-fallback",
    "block-style-long-blockquote",
    "block-style-code-near-page-limit",
    "block-style-code-multipage",
    "block-style-code-long-identifiers",
    "block-style-wide-table-eight-columns",
    "block-style-table-long-identifier",
    "block-style-table-multipage",
    "block-style-long-table-row",
    "block-style-long-line-list-and-tasks",
    "block-style-horizontal-rule-only",
  ];
  for (const name of visualSamples) {
    const lastPage = report.documents[name].pages;
    const pagesToRender = lastPage > 1 ? [1, lastPage] : [1];
    for (const pageNumber of pagesToRender) {
      const imagePath = path.join(comparisonDirectory, `${name}-page-${pageNumber}`);
      const raster = spawnSync("pdftoppm", ["-f", String(pageNumber), "-l", String(pageNumber), "-png", "-singlefile", path.join(out, `${name}.pdf`), imagePath], { encoding: "utf8" });
      assert.equal(raster.status, 0, `${name} page ${pageNumber}: Poppler page raster failed: ${raster.stderr}`);
    }
  }
  await writeFile(path.join(out, "style-token-inventory.json"), JSON.stringify({
    source: "src/styles/document/base.css",
    strategy: "Typed native-PDF theme mapping plus unit tests that compare CSS custom properties with the mapping.",
    cssRootFontSizeReferencePx: 16,
    unitConversions: { pointsPerInch: 72, millimetersPerInch: 25.4, cssPixelsPerInch: 96, remReference: "16px root computed size measured in Chromium; rem does not follow the selected document font size." },
    themes: PDF_THEME_TOKENS,
    headingCss: { h1: "2.133333em", h2: "1.466667em", h3: "1.2em", h4: "1.066667em", h5: "inherited size and weight after Tailwind preflight reset", h6: "inherited size and weight after Tailwind preflight reset", lineHeight: "1.25 for H1-H4" },
    deferred: ["exact browser-identical pagination", "orphan/widow control", "rounded corners", "inline-code border and padding"],
  }, null, 2));
  await writeFile(path.join(out, "style-acceptance-report.json"), JSON.stringify({
    generatedStyleCases: visualSamples,
    measurements: Object.fromEntries(visualSamples.map((name) => [name, report.documents[name]?.measurements ?? {}])),
    geometryCases: ["style-asymmetric-margins", "style-letter-landscape"],
    lineHeightMeasurements: report.lineHeightMeasurements,
    renderer: "Chromium browser harness using the semantic model, production PDF adapter, font resolver, and pdfmake.",
  }, null, 2));

  const comparisonFile = path.join(out, "font-family-comparison.pdf");
  const merge = spawnSync("python3", ["-c", "import sys; from pypdf import PdfWriter; w=PdfWriter(); [w.append(p) for p in sys.argv[2:]]; w.write(sys.argv[1])", comparisonFile, ...familyCases.map(({ name }) => path.join(out, `${name}.pdf`))], { encoding: "utf8" });
  assert.equal(merge.status, 0, merge.stderr);
  for (const [alias, source] of artifactAliases) await copyFile(path.join(out, source), path.join(out, alias));
  const comparisonPdf = await getDocument({ data: new Uint8Array(await readFile(comparisonFile)), useSystemFonts: true }).promise;
  assert.equal(comparisonPdf.numPages, familyCases.length, "comparison PDF must include one production-generated page per selectable family");
  report.comparisonDocument = { path: "font-family-comparison.pdf", pages: comparisonPdf.numPages, componentDocuments: familyCases.map(({ name }) => `${name}.pdf`) };

  const featureProbe = await page.evaluate(() => window.probePdfmakeFontFeatures("NFD[cafe\u0301]", { ccmp: false, liga: false }));
  const featureProbeBytes = Buffer.from(featureProbe.bytes);
  const featureProbePath = path.join(out, "unicode-fontfeatures-disabled.pdf");
  await writeFile(featureProbePath, featureProbeBytes);
  const featureProbePdf = await getDocument({ data: new Uint8Array(featureProbeBytes), useSystemFonts: true }).promise;
  const featureProbeText = (await (await featureProbePdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry).map((entry) => entry.str).join("");
  const featureProbePoppler = spawnSync("pdftotext", ["-enc", "UTF-8", featureProbePath, "-"], { encoding: "utf8" });
  assert.equal(featureProbePoppler.status, 0, featureProbePoppler.stderr);
  assert.ok(featureProbeText.includes("NFD[café]"), "disabling ccmp and liga does not stop fontkit's canonical composition stage");
  assert.ok(featureProbePoppler.stdout.includes("NFD[café]"), "Poppler reports the same canonical composition with ccmp and liga disabled");

  const precomposedProbeText = "café";
  const decomposedProbeText = "cafe\u0301";
  const actualTextProbe = spawnSync("node", ["scripts/probe-pdfkit-actualtext.mjs"], {
    encoding: "utf8",
    env: { ...process.env, PDF_ACCEPTANCE_OUTPUT_DIR: "artifacts/m7.4" },
  });
  assert.equal(actualTextProbe.status, 0, `${actualTextProbe.stderr}${actualTextProbe.stdout}`);
  const actualTextPath = path.join(out, "pdfkit-actualtext-nfd-probe.pdf");
  const actualTextBytes = await readFile(actualTextPath);
  const actualTextPdf = await getDocument({ data: new Uint8Array(actualTextBytes), useSystemFonts: true }).promise;
  const actualTextPdfJs = (await (await actualTextPdf.getPage(1)).getTextContent()).items.filter((entry) => "str" in entry).map((entry) => entry.str).join("");
  const actualTextPoppler = spawnSync("pdftotext", ["-enc", "UTF-8", actualTextPath, "-"], { encoding: "utf8" });
  assert.equal(actualTextPoppler.status, 0, actualTextPoppler.stderr);
  const actualTextContainsNfd = (text) => text.includes("cafe\u0301");
  assert.equal(actualTextContainsNfd(actualTextPdfJs), false, "PDF.js ignores this non-structural ActualText marked-content value and extracts the visible NFC glyph");
  assert.equal(actualTextContainsNfd(actualTextPoppler.stdout), true, "Poppler extracts the NFD ActualText value in the direct PDFKit API probe");
  const actualTextStream = spawnSync("python3", ["-c", "from pypdf import PdfReader; import sys; print('/ActualText' in PdfReader(sys.argv[1]).pages[0].get_contents().get_data().decode('latin1'))", actualTextPath], { encoding: "utf8" });
  assert.equal(actualTextStream.status, 0, actualTextStream.stderr);
  assert.equal(actualTextStream.stdout.trim(), "True", "PDFKit writes an ActualText marked-content property");
  const toUnicodeInspection = spawnSync("python3", ["-c", [
    "import json, sys",
    "from pypdf import PdfReader",
    "reader = PdfReader(sys.argv[1])",
    "fonts = reader.pages[0]['/Resources']['/Font'].get_object()",
    "result = []",
    "for name, ref in fonts.items():",
    " font = ref.get_object(); stream = font.get('/ToUnicode')",
    " if stream:",
    "  cmap = stream.get_object().get_data().decode('latin1')",
    "  result.append({'font': str(font.get('/BaseFont')), 'cmap': cmap})",
    "print(json.dumps(result))",
  ].join("\n"), path.join(out, "unicode-nfc-nfd-comparison.pdf")], { encoding: "utf8" });
  assert.equal(toUnicodeInspection.status, 0, toUnicodeInspection.stderr);
  const toUnicodeMaps = JSON.parse(toUnicodeInspection.stdout);
  assert.ok(toUnicodeMaps.some(({ cmap }) => cmap.toLowerCase().includes("<00e9>")), "ToUnicode maps the composed e-acute code point");
  assert.ok(toUnicodeMaps.every(({ cmap }) => !cmap.toLowerCase().includes("<0301>")), "ToUnicode has no decomposed acute mapping when fontkit composed the source cluster");
  report.nfdInvestigation = {
    versions: { pdfmake: "0.3.15", pdfkit: "0.21.0", fontkit: "3.0.0", pdfjsDist: "6.5.438", poppler: "25.03.0" },
    findings: [
      { stage: "Docmark segmentation and resolver", result: "Preserve source code points; unit tests assert run concatenation equals the original input." },
      { stage: "pdfmake text API", result: "The supported fontFeatures option reaches PDFKit, but ccmp:false and liga:false do not disable fontkit's earlier grapheme mark composition." },
      { stage: "fontkit shaping", result: "DefaultShaper.assignFeatures calls composeGlyphs; composeCodePoints decomposes to NFD and recomposes to a cmap-supported NFC glyph before OpenType feature application." },
      { stage: "PDFKit ToUnicode", result: "PDFKit records each shaped glyph's glyph.codePoints; therefore the precomposed glyph's code point is what appears in ToUnicode." },
      { stage: "PDF.js and Poppler", result: "Both extract canonical NFC from the production pdfmake fixture, including code, while remaining visually canonical-equivalent." },
      { stage: "ActualText", result: "The direct public PDFKit markContent('Span', { actual }) API writes /ActualText; Poppler honors it but this PDF.js version ignores non-structural ActualText and extracts the visible NFC glyph. pdfmake has no supported per-inline ActualText option or hook to call it during Renderer.drawLine, so this cannot safely fix production output." },
    ],
    toUnicodeInspection: { document: "unicode-nfc-nfd-comparison.pdf", maps: toUnicodeMaps, containsComposedEAcuteMapping: true, containsCombiningAcuteMapping: false },
    fontFeaturesProbe: { path: "unicode-fontfeatures-disabled.pdf", fontFeatures: featureProbe.fontFeatures, pdfjsText: featureProbeText, popplerText: featureProbePoppler.stdout.trim(), nfdPreservedByEither: false },
    directPdfkitActualTextProbe: { path: "pdfkit-actualtext-nfd-probe.pdf", containsActualTextMarkedContent: true, visibleText: precomposedProbeText, sourceActualText: decomposedProbeText, pdfjsCodePoints: toCodePoints(actualTextPdfJs), pdfjsHonorsActualText: false, popplerCodePoints: toCodePoints(actualTextPoppler.stdout.trim()), popplerExtractsExactNfd: true, productionPdfmakeUsesThisApi: false },
  };

  const woff2Probe = await page.evaluate(() => window.probePdfFontFormat("/fonts/montserrat/Montserrat-Regular.woff2", "woff2"));
  report.formatCompatibility = {
    pdfmakeVersion: "0.3.15",
    trueType: { status: "supported-and-verified", evidence: "All supported family and variant acceptance PDFs parsed with PDF.js and reported embedded/subset/Unicode mappings with pdffonts." },
    woff: { status: "supported-and-verified", probe: "Transient WOFF conversion of Liberation Sans Regular using fontTools 4.61.1; not redistributed", inputBytes: 209924, generatedPdfBytes: 7027 },
    woff2: { status: woff2Probe.supported ? "supported" : "unsupported", error: woff2Probe.error ?? null, probePdfBytes: woff2Probe.bytes ?? null },
    staticOpenTypeCff: { status: "supported-and-verified", probe: "NimbusSans-Regular.otf (system-only test input, not redistributed)", inputBytes: 82264, generatedPdfBytes: 4624, note: "A separate Chromium call through the same installed pdfmake browser build generated a PDF Blob from a static CFF OpenType face. Phase A registry assets remain TrueType." },
    trueTypeCollections: { status: "unsupported-in-probe", probe: "Two-face Liberation Sans collection built transiently with fontTools 4.61.1; not redistributed", inputBytes: 821448, error: "this.font.createSubset is not a function", note: "The browser PDFMake code accepts TTC-style array descriptors, but embedding/subsetting failed for this collection." },
    variableFonts: { status: "parsed-but-not-axis-selectable", probe: "Pinned Montserrat variable TTF parsed by PDFMake browser build and generated a PDF Blob", inputBytes: 744936, generatedPdfBytes: 6220, note: "pdfmake font registration exposes separate normal/bold/italic file slots but no variable-axis selection; Phase A uses static 400/700 instances to produce reliable variants." },
  };

  const nativeFontInventory = {};
  for (const [familyId, family] of Object.entries(PDF_FONT_REGISTRY)) {
    const variants = {};
    for (const [variant, asset] of Object.entries(family.variants)) {
      const file = path.join(root, "public", asset.path.slice(1));
      const bytes = await readFile(file);
      const hash = createHash("sha256").update(bytes).digest("hex");
      assert.equal(hash, asset.sha256, `registry hash mismatch for ${asset.path}`);
      assert.deepEqual([...bytes.subarray(0, 4)], [0, 1, 0, 0], `${asset.fileName} must be a TrueType outline font`);
      variants[variant] = { path: asset.path, bytes: bytes.length, sha256: hash, format: "TrueType sfnt" };
    }
    const licensePath = path.join(root, "public", family.license.path.slice(1));
    const licenseText = await readFile(licensePath, "utf8");
    if (family.license.id === "SIL-OFL-1.1") assert.match(licenseText, /SIL OPEN FONT LICENSE Version 1\.1/);
    else if (family.license.id === "Bitstream-Vera") assert.match(licenseText, /Permission is hereby granted, free of charge/);
    else assert.fail(`Unvalidated font license ${family.license.id}`);
    nativeFontInventory[familyId] = {
      displayName: family.displayName,
      category: family.category,
      variants,
      uniqueAssetPaths: [...new Set(Object.values(variants).map(({ path }) => path))],
      totalVariantBytes: [...new Map(Object.values(variants).map((variant) => [variant.path, variant.bytes])).values()].reduce((sum, bytes) => sum + bytes, 0),
      license: { id: family.license.id, path: family.license.path, sourceUrl: family.license.sourceUrl },
      provenance: family.provenance,
    };
  }
  const browserMontserrat = {};
  for (const fileName of ["Montserrat-Regular.woff2", "Montserrat-SemiBold.woff2", "Montserrat-Bold.woff2"]) {
    const filePath = path.join(root, "public/fonts/montserrat", fileName);
    const bytes = await readFile(filePath);
    browserMontserrat[fileName] = { path: `/fonts/montserrat/${fileName}`, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), format: "WOFF2, HTML/print only" };
  }
  const expectedBinaryPaths = new Set([
    ...Object.values(nativeFontInventory).flatMap(({ variants }) => Object.values(variants).map(({ path: assetPath }) => assetPath)),
    ...Object.values(browserMontserrat).map(({ path: assetPath }) => assetPath),
  ]);
  const listPublicFontBinaries = async (directory = "public/fonts") => {
    const result = [];
    for (const entry of await readdir(path.join(root, directory), { withFileTypes: true })) {
      const relative = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) result.push(...await listPublicFontBinaries(relative));
      else if (/\.(?:ttf|woff2)$/i.test(entry.name)) result.push(`/${relative.slice("public/".length)}`);
    }
    return result;
  };
  const actualBinaryPaths = await listPublicFontBinaries();
  assert.deepEqual([...actualBinaryPaths].sort(), [...expectedBinaryPaths].sort(), "Every distributed font binary is inventoried and no proprietary/unregistered face is shipped");
  const fontIntegrityAssets = [];
  for (const [familyId, family] of Object.entries(PDF_FONT_REGISTRY)) {
    const uniqueVariants = new Map(Object.entries(family.variants).map(([variant, asset]) => [asset.path, { variant, asset }]));
    for (const { variant, asset } of uniqueVariants.values()) {
      const file = path.join(root, "public", asset.path.slice(1));
      const fontNames = spawnSync("python3", ["-c", [
        "import json, sys",
        "from fontTools.ttLib import TTFont",
        "font = TTFont(sys.argv[1], lazy=True)",
        "table = font['name']",
        "print(json.dumps([{'id': record.nameID, 'name': record.toUnicode()} for record in table.names if record.nameID in (1, 4, 6, 16, 18)]))",
        "font.close()",
      ].join("\n"), file], { encoding: "utf8" });
      assert.equal(fontNames.status, 0, `${asset.path}: ${fontNames.stderr}`);
      const names = JSON.parse(fontNames.stdout).map(({ name }) => name);
      assert.ok(names.some((name) => name === family.internalFamilyName || name.startsWith(`${family.internalFamilyName} `)), `${asset.path}: internal name should identify ${family.internalFamilyName}`);
      if (familyId === "DocmarkSignatureSans") assert.ok(names.every((name) => !/Montserrat/i.test(name)), "modified Montserrat derivatives must not retain the OFL-reserved family name");
      fontIntegrityAssets.push({
        familyId,
        variant,
        path: asset.path,
        bytes: (await readFile(file)).length,
        sha256: createHash("sha256").update(await readFile(file)).digest("hex"),
        expectedSha256: asset.sha256,
        internalNames: [...new Set(names)],
      });
    }
  }
  const fontIntegrity = {
    checkedAt: new Date().toISOString(),
    distributedBinaryCount: actualBinaryPaths.length,
    nativeFamilyCount: Object.keys(PDF_FONT_REGISTRY).length,
    uniqueNativeAssetCount: new Set(fontIntegrityAssets.map(({ path: assetPath }) => assetPath)).size,
    noUnregisteredOrProprietaryBinaryAssets: true,
    assets: fontIntegrityAssets,
    browserOnlyMontserratAssets: Object.entries(browserMontserrat).map(([fileName, asset]) => ({ fileName, ...asset })),
    licenseChecks: Object.entries(nativeFontInventory).map(([familyId, family]) => ({ familyId, ...family.license })),
    cacheNotes: {
      loader: "The module-level loader retains one Uint8Array per successfully loaded path and deduplicates concurrent/repeated fetches. Failed promises are removed so subsequent exports retry.",
      pdfmake: "Installed pdfmake 0.3.15 addVirtualFileSystem decodes each base64 VFS value to a Buffer and writes it into persistent shared VirtualFileSystem storage. Same filenames overwrite; distinct previously used font files remain for the browser session. addFonts replaces top-level descriptors per family, so previous variant mappings do not leak into the next export.",
      duplicates: "One raw Uint8Array cache and one pdfmake VFS Buffer persist per requested face, plus transient base64 conversion and PDF embedding/subset buffers during generation. pdfmake exposes no supported VFS eviction API; no internal storage mutation or persistent browser cache was added.",
    },
  };
  await writeFile(path.join(out, "font-integrity-report.json"), JSON.stringify(fontIntegrity, null, 2));
  const fontInventory = {
    documentFamilies: Object.entries(DOCUMENT_FONT_REGISTRY).map(([id, definition]) => ({ id, cssFamily: definition.cssFamily, source: definition.source, weights: definition.weights ?? [] })),
    nativeMappings: DOCUMENT_PDF_FONT_MAPPINGS,
    defaultDocumentFamily: "Arial",
    defaultMonospaceFamily: "LiberationMono",
    nativeFonts: nativeFontInventory,
    integrityReport: "font-integrity-report.json",
    existingHtmlMontserrat: browserMontserrat,
    coverage: report.fontCoverage,
    formatCompatibility: report.formatCompatibility,
    dependency: { pdfmake: "0.3.15", additionalRuntimeFontDependencies: [] },
  };
  await writeFile(path.join(out, "font-inventory.json"), JSON.stringify(fontInventory, null, 2));

  await Promise.all(pendingTransferReads);
  const uniqueTransfers = [...new Map(resourceTransfers.map((item) => [item.path, item])).values()];
  report.resourceMeasurements = {
    observedColdAssetTransfers: uniqueTransfers,
    observedUniqueTransferBytes: uniqueTransfers.reduce((sum, item) => sum + item.bytes, 0),
    pdfmakeBytes: uniqueTransfers.filter(({ path }) => path.includes("pdfmake")).reduce((sum, item) => sum + item.bytes, 0),
    pdfFontBytes: uniqueTransfers.filter(({ path }) => path.startsWith("/fonts/") && path.endsWith(".ttf")).reduce((sum, item) => sum + item.bytes, 0),
    note: "Measured response-body bytes from the actual browser harness. Repeated family variants and exports share the browser loader cache during this run; these are observations, not a performance budget.",
  };
  report.unicodeNormalization = {
    sourceMutation: false,
    rendererObservation: "Markdown and semantic text remain unchanged. pdfmake/fontkit composes Latin NFD sequences to NFC in generated PDF text extraction, including code runs; the engine does not normalize source or code before calling pdfmake.",
    compatibilityNormalizationNfkcAppliedByDocmark: false,
  };
  report.unicodeQualificationMatrix = {
    qualifiedTextSamples: [
      { range: "Spanish and extended Latin", evidence: "NFC text, PDF.js/Poppler extraction, real embedded fonts; NFD equivalents are canonically composed by fontkit." },
      { range: "Greek and Cyrillic", evidence: "Representative Greek/Cyrillic acceptance document; glyphs embedded and extracted." },
      { range: "selected math and technical symbols", evidence: "Primary-face symbols plus measured DejaVu Math TeX Gyre fallback for U+2208 (∈) and U+21D2 (⇒); exact PDF.js/Poppler text extraction." },
      { range: "monochrome pictographs", evidence: "Noto Sans Symbols2 standalone U+1F512 (🔒) and U+26A0 (⚠) generated with an embedded subset and extracted in PDF.js and Poppler." },
    ],
    notQualifiedSamples: [
      { value: "U+26A0 U+FE0F (⚠️)", result: "whole grapheme replaced by a code-point marker; emoji presentation sequence is not qualified." },
      { value: "U+1F469 U+1F3FD U+200D U+1F4BB (👩🏽‍💻)", result: "whole ZWJ/modifier grapheme replaced by one marker." },
      { value: "U+1F1FA U+1F1F3 (🇺🇳)", result: "regional-indicator sequence replaced by one marker." },
      { value: "U+0031 U+FE0F U+20E3 (1️⃣)", result: "keycap sequence replaced by one marker." },
      { value: "😀 🚀 ✅ ❌ 📄", result: "not covered by the configured text fonts; individual code-point markers are emitted." },
    ],
    scripts: {
      japaneseChineseKoreanArabicDevanagari: "The tested phrases use explicit markers because registered fonts do not cover those sample clusters.",
      hebrewAndArabic: "Unqualified Hebrew and Arabic grapheme clusters are replaced by explicit code-point markers because no bidi layout engine is present, even where a cmap has the glyphs. LTR content remains readable and the source model is unchanged.",
    },
    measuredCmapCoverageIsNotShapingGuarantee: true,
  };
  try {
    report.emojiFontCompatibility = JSON.parse(await readFile(path.join(out, "emoji-font-compatibility.json"), "utf8"));
  } catch {
    report.emojiFontCompatibility = { status: "Font-format experiments are recorded separately; run scripts/probe-pdfkit-emoji-formats.mjs with local CBDT and COLRv1 test fonts to regenerate the report." };
  }

  assert.deepEqual(externalRequests, []);
  const adversarial = spawnSync("python3", ["tests/pdf-native/test-action-inspector.py"], { encoding: "utf8" });
  assert.equal(adversarial.status, 0, adversarial.stderr || adversarial.stdout);
  report.actionInspectorAdversarialTests = adversarial.stdout.trim();
  await writeFile(path.join(out, "validation-report.json"), JSON.stringify(report, null, 2));
  await writeFile(path.join(out, "unicode-compatibility-matrix.json"), JSON.stringify({
    generatedFrom: "validation-report.json",
    unicodeNormalization: report.unicodeNormalization,
    exactAndCanonicalExtractionComparisons: report.unicodeExtractionComparisons,
    qualification: report.unicodeQualificationMatrix,
    diagnosticPolicy: {
      decomposedUnicode: "Warn once if text containing decomposed Unicode may be composition-normalized by pdfmake/fontkit; source Markdown and semantic model remain unchanged. Exact code retrieval relies on Markdown until M7.8 attachments.",
      directionality: "Hebrew, Arabic and bidi controls are represented with explicit code-point markers; cmap presence alone is not treated as bidi support.",
      complexSequences: "Unqualified VS, ZWJ, modifier, regional indicator and keycap sequences remain whole-cluster markers.",
      missingGlyphs: "Uncovered graphemes use explicit [U+…] markers. Export diagnostics are deduplicated, capped at 20 messages, and capped at 240 characters per message.",
    },
  }, null, 2));
  console.log(`PDF acceptance passed: ${cases.length} documents, action adversarial fixtures passed in ${out}`);
} finally {
  await browser?.close();
  await server.close();
}
