import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { getDocument, OPS } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, test, type Page } from "@playwright/test";
import { closeDocumentSettings, fillSetting, markdownEditor, openDocumentSettings, selectSettingOption, setSwitch } from "../e2e/support";

const outputDirectory = "artifacts/m7.4/pr-review";

async function exportPdf(page: Page, fileName: string) {
  const destination = path.join(outputDirectory, fileName);
  await mkdir(outputDirectory, { recursive: true });
  const downloadPromise = page.waitForEvent("download");
  const native = page.getByRole("button", { name: "Native PDF (Experimental)" });
  await native.click();
  await expect(native).toBeEnabled({ timeout: 15_000 });
  await expect(page.getByRole("status").filter({ hasText: "Native PDF export failed." })).toHaveCount(0);
  const download = await downloadPromise;
  await download.saveAs(destination);
  const bytes = new Uint8Array(await readFile(destination));
  const pdf = await getDocument({ data: bytes, useSystemFonts: true }).promise;
  const pages: { width: number; height: number; text: string; textLines: { text: string; x: number; y: number; width: number; height: number }[]; boxes: { x: number; y: number; width: number; height: number }[]; vectorBounds: { left: number; bottom: number; right: number; top: number }[] }[] = [];
  for (let index = 1; index <= pdf.numPages; index += 1) {
    const pageProxy = await pdf.getPage(index);
    const viewport = pageProxy.getViewport({ scale: 1 });
    const textContent = await pageProxy.getTextContent();
    const operatorList = await pageProxy.getOperatorList();
    const vectorBounds = operatorList.fnArray.flatMap((fn, operatorIndex) => {
      if (fn !== OPS.constructPath) return [];
      const args = operatorList.argsArray[operatorIndex] as unknown[];
      const bounds = args[2] as Record<string, number> | null;
      if (!bounds) return [];
      return [{ left: bounds[0], bottom: bounds[1], right: bounds[2], top: bounds[3] }];
    });
    const boxes = textContent.items.flatMap((item) => {
      if (!("str" in item)) return [];
      const [, , , scaleY, x, y] = item.transform;
      return [{ x, y, width: item.width, height: Math.abs(scaleY) }];
    });
    pages.push({
      width: viewport.width,
      height: viewport.height,
      text: textContent.items.map((item) => "str" in item ? item.str : "").join(""),
      textLines: textContent.items.flatMap((item) => "str" in item ? [{
        text: item.str,
        x: item.transform[4],
        y: item.transform[5],
        width: item.width,
        height: item.height,
      }] : []),
      boxes,
      vectorBounds,
    });
  }
  const baseName = path.basename(fileName, ".pdf");
  execFileSync("pdftoppm", ["-png", "-r", "100", destination, path.join(outputDirectory, baseName)], { stdio: "pipe" });
  await writeFile(path.join(outputDirectory, `${baseName}.json`), JSON.stringify({ fileName, pages }, null, 2));
  return { destination, pages };
}

test("nested quote/list vectors render within the page content and retain aligned content", async ({ page }) => {
  await page.goto("/editor");
  await markdownEditor(page).fill(
    "> Outer quote\n>\n> > ## Nested heading\n> >\n> > ---\n> >\n> > Nested text\n> >\n> > | A | B | C | D | E | F | G |\n> > |---|---|---|---|---|---|---|\n> > | a | b | c | d | e | f | g |\n\n- List item\n\n  ## Nested list heading\n\n  ---\n\n  List content",
  );
  await selectSettingOption(page, "Theme", "Academic");
  await closeDocumentSettings(page);
  const { pages } = await exportPdf(page, "nested-vectors.pdf");
  expect(pages.length).toBe(1);
  expect(pages[0].text).toContain("Nested heading");
  expect(pages[0].text).toContain("List content");
  expect(pages[0].vectorBounds.length).toBeGreaterThan(0);
  expect(pages[0].vectorBounds.every(({ left, right }) => left >= 50 && right <= pages[0].width - 50)).toBe(true);
  expect(pages[0].boxes.every(({ x, y, width, height }) => x >= -1 && x + width <= pages[0].width + 1 && y >= -height && y <= pages[0].height + height)).toBe(true);
});

test("seven-column tables reject unsafe margins then recover with mixed ASCII and Unicode text", async ({ page }) => {
  test.setTimeout(90_000);
  const tableMarkdown =
    "| A | B | C | D | E | F | G |\n|---|---|---|---|---|---|---|\n| alpha | beta | gamma | delta | epsilon | zeta | eta |\n| ascii | code | unicode | id | é café | value | end |";
  await page.goto("/editor");
  await selectSettingOption(page, "Page size", "a4");
  await selectSettingOption(page, "Orientation", "portrait");
  await openDocumentSettings(page, "Margins");
  await page.getByLabel("Left (mm)").fill("95");
  await expect(page.getByRole("status").filter({ hasText: "Saving" })).toHaveCount(0, { timeout: 15_000 });
  await openDocumentSettings(page, "Margins");
  const rightMargin = page.getByLabel("Right (mm)");
  await rightMargin.evaluate((input, value) => {
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    nativeSetter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, "95");
  await expect(rightMargin).toHaveValue("95");
  await closeDocumentSettings(page);
  await setSwitch(page, "Show header", true);
  await fillSetting(page, "Header text", "HEADER_abcdefghijkl é café");
  await setSwitch(page, "Show footer", true);
  await fillSetting(page, "Footer text", "FOOTER_abcdefghijkl é café");
  await closeDocumentSettings(page);
  await markdownEditor(page).fill(tableMarkdown);
  await openDocumentSettings(page, "Margins");
  await expect(page.getByLabel("Left (mm)")).toHaveValue("95");
  await expect(page.getByLabel("Right (mm)")).toHaveValue("95");
  await closeDocumentSettings(page);
  let downloadCount = 0;
  page.on("download", () => { downloadCount += 1; });
  const native = page.getByRole("button", { name: "Native PDF (Experimental)" });
  const unexpectedDownload = page.waitForEvent("download", { timeout: 1_000 }).then(() => true, () => false);
  await native.click();
  const failure = page.getByRole("status").filter({ hasText: "Native PDF export failed." });
  await expect(failure).toContainText("Some document content cannot fit safely");
  await expect(native).toBeEnabled();
  expect(await unexpectedDownload).toBe(false);
  expect(downloadCount).toBe(0);

  await openDocumentSettings(page, "Margins");
  await page.getByLabel("Left (mm)").fill("20");
  await expect(page.getByRole("status").filter({ hasText: "Saving" })).toHaveCount(0, { timeout: 15_000 });
  await openDocumentSettings(page, "Margins");
  await expect(page.getByLabel("Left (mm)")).toHaveValue("20");
  const recoveredRightMargin = page.getByLabel("Right (mm)");
  await recoveredRightMargin.evaluate((input, value) => {
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    nativeSetter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, "20");
  await expect(recoveredRightMargin).toHaveValue("20");
  await closeDocumentSettings(page);
  const { pages } = await exportPdf(page, "wide-table-mixed-code.pdf");
  const text = pages.map(({ text: content }) => content).join("\n");
  expect(text).toContain("ascii");
  expect(text.normalize("NFC")).toContain("é café");
  expect(text).toContain("HEADER_");
  expect(text).toContain("FOOTER_");
  expect(downloadCount).toBe(1);
  expect(pages[0].vectorBounds.length).toBeGreaterThan(0);
  expect(pages.every(({ vectorBounds, width }) => vectorBounds.every(({ left, right }) =>
    left >= 20 * 72 / 25.4 - 1 && right <= width - 20 * 72 / 25.4 + 1,
  ))).toBe(true);
  expect(pages.every(({ text: pageText }) => ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "ascii", "code", "unicode", "id", "value", "end"].every((cell) => pageText.includes(cell)))).toBe(true);
  expect(pages.every(({ boxes, width, height }) => boxes.every(({ x, y, width: boxWidth, height: boxHeight }) =>
    x >= -1 && x + boxWidth <= width + 1 && y >= -boxHeight && y <= height + boxHeight,
  ))).toBe(true);
});

test("cover-only exports skip decorations, while content after an explicit page break receives them", async ({ page }) => {
  await page.goto("/editor");
  await markdownEditor(page).fill("");
  await setSwitch(page, "Enable cover page", true);
  await setSwitch(page, "Show header", true);
  await fillSetting(page, "Header text", "PRIVATE HEADER MUST NOT BE PLANNED");
  await setSwitch(page, "Show footer", true);
  await fillSetting(page, "Footer text", "PRIVATE FOOTER MUST NOT BE PLANNED");
  await closeDocumentSettings(page);
  const coverOnly = await exportPdf(page, "cover-only-no-decoration.pdf");
  expect(coverOnly.pages).toHaveLength(1);
  expect(coverOnly.pages[0].text).not.toContain("PRIVATE HEADER");
  expect(coverOnly.pages[0].text).not.toContain("PRIVATE FOOTER");
  await expect(page.getByRole("list", { name: "Native PDF export diagnostics" })).toHaveCount(0);

  await markdownEditor(page).fill(":::pagebreak\n:::\n\nContent after blank page");
  await closeDocumentSettings(page);
  const explicitBlank = await exportPdf(page, "cover-explicit-blank-content-page.pdf");
  expect(explicitBlank.pages.length).toBeGreaterThanOrEqual(3);
  expect(explicitBlank.pages[1].text).toContain("PRIVATE HEADER");
  expect(explicitBlank.pages[1].text).toContain("PRIVATE FOOTER");
  expect(explicitBlank.pages.at(-1)?.text).toContain("Content after blank page");
});

test("subtitle spacing and cover bounds remain safe across large settings and local font families", async ({ page }) => {
  await page.goto("/editor");
  await markdownEditor(page).fill("# First page body\n\nContent must begin after the cover page.");
  await setSwitch(page, "Enable cover page", true);
  await fillSetting(page, "Cover title", `A styled cover title ${"A".repeat(40)} é`);
  await fillSetting(page, "Cover subtitle", "Subtitle with café and Unicode text");
  await fillSetting(page, "Cover author", "Author with a long but safe name");
  await selectSettingOption(page, "Font family", "Montserrat");
  await selectSettingOption(page, "Base font size", "14");
  await closeDocumentSettings(page);
  const { pages } = await exportPdf(page, "cover-subtitle-boundary.pdf");
  expect(pages).toHaveLength(2);
  expect(pages[0].text).toContain("styled cover");
  expect(pages[0].text).toContain("title");
  expect(pages[0].text).toContain("Subtitle with café");
  expect(pages[1].text).toContain("First page body");
  const titleLines = pages[0].textLines.filter(({ text: line }) =>
    line.includes("styled cover") || line.startsWith("title ") || /^[A ]{3,}(?:é)?$/u.test(line),
  );
  const subtitleLines = pages[0].textLines.filter(({ text: line }) => line.includes("Subtitle with café"));
  expect(titleLines.length).toBeGreaterThan(1);
  expect(subtitleLines).toHaveLength(1);
  expect(Math.max(...subtitleLines.map(({ y }) => y)))
    .toBeLessThan(Math.min(...titleLines.map(({ y, height }) => y - height)));
  expect(pages[0].boxes.every(({ x, y, width, height }) => x >= -1 && x + width <= pages[0].width + 1 && y >= -height && y <= pages[0].height + height)).toBe(true);
});
