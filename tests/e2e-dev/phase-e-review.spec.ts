import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, test } from "@playwright/test";
import { createDocumentModel, type Inline } from "@/lib/document-model";
import { closeDocumentSettings, markdownEditor, selectSettingOption } from "../e2e/support";

const outputDirectory = path.join("artifacts/m7.4/phase-e", "hyphenation");
const tokens = [
  "HYPHEN-ORDINARY-state-of-the-art",
  "HYPHEN-SPANISH-teórico-práctico",
  "HYPHEN-IDENTIFIER-DocmarkNativePdfEngine",
  "HYPHEN-TECHNICAL-LiberationSans-Bold",
  "HYPHEN-URL-https://example.com/alpha-beta/gamma",
  "HYPHEN-INLINE-INLINE-EXAMPLE-01",
  "HYPHEN-FENCED-FENCED-CODE-01",
  "HYPHEN-TABLE-TABLE-CELL-01",
  "HYPHEN-LINE-BOUNDARY-BOUNDARY-SEGMENT-".repeat(16),
];
const source = [
  "# Hyphen and justification investigation",
  "",
  "## Justified prose",
  "",
  "Justified in-line: **HYPHEN-ORDINARY-state-of-the-art**, **HYPHEN-SPANISH-teórico-práctico**, **HYPHEN-IDENTIFIER-DocmarkNativePdfEngine**, **HYPHEN-TECHNICAL-LiberationSans-Bold**, [HYPHEN-URL-https://example.com/alpha-beta/gamma](https://example.com/alpha-beta/gamma).",
  "",
  "Inline code stays distinct: `HYPHEN-INLINE-INLINE-EXAMPLE-01`.",
  "",
  "## Left-aligned prose",
  "",
  "Left in-line: HYPHEN-ORDINARY-state-of-the-art; HYPHEN-SPANISH-teórico-práctico; HYPHEN-IDENTIFIER-DocmarkNativePdfEngine; HYPHEN-TECHNICAL-LiberationSans-Bold.",
  "",
  "## Fenced code",
  "",
  "```text",
  'const name = "HYPHEN-FENCED-FENCED-CODE-01";',
  "```",
  "",
  "## Table cell",
  "",
  "| Kind | Content |",
  "|---|---|",
  "| Identifier | HYPHEN-TABLE-TABLE-CELL-01 |",
  "",
  "## Line-boundary candidate",
  "",
  "HYPHEN-LINE-BOUNDARY-BOUNDARY-SEGMENT-".repeat(16),
].join("\n");

function collectSemanticText(markdown: string): string[] {
  const model = createDocumentModel(markdown);
  const inlineText = (items: Inline[]): string => items.map((item) => {
    if (item.type === "text" || item.type === "code") return item.value ?? "";
    return "children" in item ? inlineText(item.children) : "";
  }).join("");
  const result: string[] = [];
  for (const block of model.blocks) {
    if (block.type === "paragraph" || block.type === "heading") result.push(inlineText(block.children));
    else if (block.type === "code") result.push(block.value);
    else if (block.type === "table") result.push(...block.header.map(inlineText), ...block.rows.flatMap((row) => row.map(inlineText)));
  }
  return result;
}

function findObservedToken(text: string, token: string): string | null {
  const pieces = token.split("-").map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return text.match(new RegExp(pieces.join("-\\s*"), "u"))?.[0] ?? null;
}

test("Phase E isolates hyphen spacing across prose, identifiers, links, code, tables, and alignment", async ({ page }) => {
  test.setTimeout(120_000);
  await mkdir(path.join(outputDirectory, "poppler"), { recursive: true });
  await page.goto("/editor");
  const editor = markdownEditor(page);
  await editor.fill(source);
  await selectSettingOption(page, "Document theme", "academic");
  await selectSettingOption(page, "Font family", "Georgia");
  await selectSettingOption(page, "Base font size", "14");
  const semanticText = collectSemanticText(source).join("\n");
  for (const token of tokens) expect(semanticText).toContain(token);
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) externalRequests.push(request.url());
  });

  const outputs: Record<string, unknown> = {};
  for (const alignment of ["left", "justify"] as const) {
    await selectSettingOption(page, "Text alignment", alignment);
    await closeDocumentSettings(page);
    const originalEditorText = await editor.textContent();
    const nativePath = path.join(outputDirectory, `hyphen-${alignment}-native.pdf`);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
    const download = await downloadPromise;
    await download.saveAs(nativePath);
    const traditionalPath = path.join(outputDirectory, `hyphen-${alignment}-traditional-print.pdf`);
    await page.pdf({ path: traditionalPath, printBackground: true, preferCSSPageSize: true });
    expect(await editor.textContent()).toBe(originalEditorText);

    const variants: Record<string, unknown> = {};
    for (const kind of ["native", "traditional-print"] as const) {
      const pdfPath = kind === "native" ? nativePath : traditionalPath;
      const popplerPrefix = path.join(outputDirectory, "poppler", `hyphen-${alignment}-${kind}`);
      const plain = execFileSync("pdftotext", [pdfPath, "-"], { encoding: "utf8" });
      const layout = execFileSync("pdftotext", ["-layout", pdfPath, "-"], { encoding: "utf8" });
      await writeFile(`${popplerPrefix}-text.txt`, plain);
      await writeFile(`${popplerPrefix}-layout.txt`, layout);
      await writeFile(`${popplerPrefix}-pdfinfo.txt`, execFileSync("pdfinfo", [pdfPath], { encoding: "utf8" }));
      await writeFile(`${popplerPrefix}-pdffonts.txt`, execFileSync("pdffonts", [pdfPath], { encoding: "utf8" }));
      const document = await getDocument({ data: new Uint8Array(await readFile(pdfPath)), useSystemFonts: true }).promise;
      const pages = await Promise.all(Array.from({ length: document.numPages }, async (_, index) => {
        const content = await (await document.getPage(index + 1)).getTextContent();
        return content.items.filter((item) => "str" in item).map((item) => item.str).join(" ");
      }));
      const pdfJsText = pages.join("\n");
      variants[kind] = {
        exactPdfJsPages: pages,
        exactPopplerText: plain,
        exactPopplerLayout: layout,
        tokenResults: tokens.map((token) => ({
          source: token,
          pdfJsObserved: findObservedToken(pdfJsText, token),
          popplerObserved: findObservedToken(plain, token),
          pdfJsHasExactSource: pdfJsText.includes(token),
          popplerHasExactSource: plain.includes(token),
          pdfJsExact: pdfJsText.includes(token),
          popplerExact: plain.includes(token),
        })),
        pages: document.numPages,
        pageBoxes: await Promise.all(Array.from({ length: document.numPages }, async (_, index) => (await document.getPage(index + 1)).view)),
      };
    }
    for (const kind of ["native", "traditional-print"] as const) {
      expect((variants[kind] as { pages: number }).pages).toBeGreaterThan(1);
    }
    outputs[alignment] = { editorTextContentStableAcrossExport: true, semanticTokensPreserved: tokens.every((token) => semanticText.includes(token)), renderers: variants };
  }
  expect(externalRequests).toEqual([]);
  await writeFile(path.join(outputDirectory, "hyphen-investigation.json"), JSON.stringify({
    fixtureMarkdown: source,
    documentSettings: { theme: "academic", family: "Georgia (mapped to embedded Liberation Serif)", sizePt: 14, alignments: ["left", "justify"] },
    semanticModelTextContainsEverySourceToken: tokens.every((token) => semanticText.includes(token)),
    externalRequests,
    outputs,
    method: "Actual editor native export and same-DOM Chromium print; PDF.js text runs and Poppler pdftotext with/without -layout are preserved independently. No extraction normalization is applied to raw output.",
  }, null, 2));
});
