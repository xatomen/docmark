import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, test } from "@playwright/test";
import { closeDocumentSettings, fillSetting, markdownEditor, openDocumentSettings, selectSettingOption, setSwitch } from "../e2e/support";

test("M7.4 compares the actual HTML print pipeline with native PDF using one fixture and settings snapshot", async ({ page }) => {
  test.setTimeout(90_000);
  const source = await readFile("tests/fixtures/m7.4-visual-fidelity.md", "utf8");
  const outputDirectory = path.join("artifacts/m7.4", "actual-editor");
  await mkdir(outputDirectory, { recursive: true });
  await page.goto("/editor");
  await markdownEditor(page).fill(source);
  await selectSettingOption(page, "Document theme", "technical");
  await selectSettingOption(page, "Base font size", "11");
  await selectSettingOption(page, "Line height", "1.75");
  await selectSettingOption(page, "Text alignment", "justify");
  await closeDocumentSettings(page);

  const content = page.locator(".physical-page .document-content").first();
  await expect(content).toHaveAttribute("data-docmark-theme", "technical");
  await expect(content.locator("h6")).toHaveText("Heading six");
  const computedStyles = await content.evaluate((element) => {
    const select = (selector: string) => {
      const node = element.querySelector(selector);
      if (!node) return null;
      const style = getComputedStyle(node);
      return {
        fontSize: style.fontSize,
        fontWeight: style.fontWeight,
        lineHeight: style.lineHeight,
        color: style.color,
        textAlign: style.textAlign,
        marginTop: style.marginTop,
        marginBottom: style.marginBottom,
        letterSpacing: style.letterSpacing,
      };
    };
    return {
      rootFontSize: getComputedStyle(document.documentElement).fontSize,
      bodyFontSize: getComputedStyle(element).fontSize,
      bodyLineHeight: getComputedStyle(element).lineHeight,
      paragraph: select("p"),
      headings: Object.fromEntries(["h1", "h2", "h3", "h4", "h5", "h6"].map((tag) => [tag, select(tag)])),
      link: select("a"),
      quote: select("blockquote"),
    };
  });
  expect(computedStyles.rootFontSize).toBe("16px");
  expect(computedStyles.paragraph?.textAlign).toBe("justify");
  expect(computedStyles.headings.h5?.fontSize).toBe(computedStyles.bodyFontSize);
  expect(computedStyles.headings.h6?.fontSize).toBe(computedStyles.bodyFontSize);
  await content.screenshot({ path: path.join(outputDirectory, "html-preview-page-1.png") });

  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) externalRequests.push(request.url());
  });
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("Untitled document.pdf");
  const nativePdfPath = path.join(outputDirectory, "native-pdf.pdf");
  await download.saveAs(nativePdfPath);

  const traditionalPdfPath = path.join(outputDirectory, "traditional-chromium-print.pdf");
  const traditionalBytes = await page.pdf({ path: traditionalPdfPath, printBackground: true, preferCSSPageSize: true });
  const nativeBytes = new Uint8Array(await readFile(nativePdfPath));
  const nativePdf = await getDocument({ data: nativeBytes, useSystemFonts: true }).promise;
  const traditionalPdf = await getDocument({ data: new Uint8Array(traditionalBytes), useSystemFonts: true }).promise;
  const firstNativePage = await nativePdf.getPage(1);
  const firstTraditionalPage = await traditionalPdf.getPage(1);
  const nativeTextItems = (await firstNativePage.getTextContent()).items.filter((item) => "str" in item);
  const traditionalTextItems = (await firstTraditionalPage.getTextContent()).items.filter((item) => "str" in item);
  const nativeText = nativeTextItems.map((item) => item.str).join(" ");
  const traditionalText = traditionalTextItems.map((item) => item.str).join(" ");
  expect(nativeText).toContain("Document styling and visual fidelity");
  expect(traditionalText).toContain("Document styling and visual fidelity");
  expect(nativeText).toContain("Heading six");
  expect(traditionalText).toContain("Heading six");
  expect(nativeText).toContain("niño");
  expect(traditionalText).toContain("niño");
  const nativeAnnotations = await firstNativePage.getAnnotations();
  const traditionalAnnotations = await firstTraditionalPage.getAnnotations();
  expect(nativeAnnotations.some((annotation) => annotation.url === "https://example.com/m7.4")).toBe(true);
  expect(traditionalAnnotations.some((annotation) => annotation.url === "https://example.com/m7.4")).toBe(true);
  expect(firstNativePage.view[2]).toBeCloseTo(firstTraditionalPage.view[2], 0);
  expect(firstNativePage.view[3]).toBeCloseTo(firstTraditionalPage.view[3], 0);

  execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-png", "-singlefile", nativePdfPath, path.join(outputDirectory, "native-pdf-page-1")]);
  execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-png", "-singlefile", traditionalPdfPath, path.join(outputDirectory, "traditional-print-page-1")]);
  expect(externalRequests).toEqual([]);
  const comparison = {
    fixture: "tests/fixtures/m7.4-visual-fidelity.md",
    settings: { theme: "technical", pageSize: "a4", orientation: "portrait", marginsMm: { top: 20, right: 20, bottom: 20, left: 20 }, fontFamily: "Arial", fontSizePt: 11, lineHeight: 1.75, alignment: "justify" },
    computedStyles,
    nativePdf: { file: "native-pdf.pdf", pages: nativePdf.numPages, pageView: firstNativePage.view, textOrigin: nativeTextItems[0]?.transform.slice(4, 6), annotationUrls: nativeAnnotations.map(({ url }) => url).filter(Boolean), extractedText: nativeText },
    traditionalChromiumPrint: { file: "traditional-chromium-print.pdf", pages: traditionalPdf.numPages, pageView: firstTraditionalPage.view, textOrigin: traditionalTextItems[0]?.transform.slice(4, 6), annotationUrls: traditionalAnnotations.map(({ url }) => url).filter(Boolean), extractedText: traditionalText },
    images: ["html-preview-page-1.png", "native-pdf-page-1.png", "traditional-print-page-1.png"],
    externalRequests,
    expectedDifferences: ["Independent text engines may wrap at different words and paginate differently.", "Native PDF phase A styles do not yet draw all CSS borders, backgrounds, table padding, or rounded corners."],
  };
  await writeFile(path.join(outputDirectory, "comparison.json"), JSON.stringify(comparison, null, 2));
  await writeFile(path.join("artifacts/m7.4", "visual-fidelity-report.json"), JSON.stringify(comparison, null, 2));
});

test("M7.4 compares block styling across themes and natural multipage flow in the actual editor", async ({ page }) => {
  test.setTimeout(120_000);
  const source = await readFile("tests/fixtures/m7.4-block-styling.md", "utf8");
  const phaseBDirectory = path.join("artifacts/m7.4", "actual-editor", "phase-b");
  await mkdir(phaseBDirectory, { recursive: true });
  await page.goto("/editor");
  await markdownEditor(page).fill(source);
  await selectSettingOption(page, "Base font size", "11");
  await selectSettingOption(page, "Line height", "1.5");
  await selectSettingOption(page, "Text alignment", "justify");
  await closeDocumentSettings(page);

  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) externalRequests.push(request.url());
  });

  const themeComparisons: Record<string, unknown> = {};
  for (const theme of ["default", "technical", "academic", "minimal"] as const) {
    await selectSettingOption(page, "Document theme", theme);
    await closeDocumentSettings(page);
    const content = page.locator(".physical-page .document-content").first();
    await expect(content).toHaveAttribute("data-docmark-theme", theme);
    await expect(content.locator("h2")).toHaveText("H2 Border Sample");
    const computed = await content.evaluate((element) => {
      const css = (selector: string) => {
        const node = element.querySelector(selector) ?? Array.from(document.querySelectorAll(".physical-page .document-content"))
          .map((root) => root.querySelector(selector)).find((candidate) => candidate !== null);
        if (!node) return null;
        const style = getComputedStyle(node);
        return {
          color: style.color,
          backgroundColor: style.backgroundColor,
          borderColor: style.borderColor,
          borderWidth: style.borderWidth,
          borderStyle: style.borderStyle,
          borderBottomStyle: style.borderBottomStyle,
          padding: style.padding,
          margin: style.margin,
          fontSize: style.fontSize,
          fontStyle: style.fontStyle,
          textAlign: style.textAlign,
          listStyleType: style.listStyleType,
        };
      };
      return {
        heading: css("h2"),
        quote: css("blockquote"),
        inlineCode: css("p code"),
        fencedCode: css("pre"),
        table: css("table"),
        tableHeader: css("th"),
        list: css("ul"),
        checkedTask: css('input[type="checkbox"]:checked'),
        rule: css("hr"),
        paragraph: css("p"),
      };
    });
    expect(computed.heading?.borderBottomStyle).toBe(theme === "academic" ? "double" : theme === "minimal" ? "solid" : "solid");
    expect(computed.paragraph?.textAlign).toBe("justify");
    expect(computed.fencedCode?.textAlign).toBe("left");
    expect(computed.table?.textAlign).toBe("left");
    expect(computed.quote?.borderWidth).toContain("3px");
    expect(computed.tableHeader?.fontSize).toBeTruthy();

    await content.screenshot({ path: path.join(phaseBDirectory, `html-preview-${theme}.png`) });
    const nativePath = path.join(phaseBDirectory, `${theme}-native.pdf`);
    const nativeDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
    const download = await nativeDownload;
    expect(download.suggestedFilename()).toBe("Untitled document.pdf");
    await download.saveAs(nativePath);
    const traditionalPath = path.join(phaseBDirectory, `${theme}-traditional-print.pdf`);
    const traditionalBytes = await page.pdf({ path: traditionalPath, printBackground: true, preferCSSPageSize: true });
    const nativePdf = await getDocument({ data: new Uint8Array(await readFile(nativePath)), useSystemFonts: true }).promise;
    const traditionalPdf = await getDocument({ data: new Uint8Array(traditionalBytes), useSystemFonts: true }).promise;
    const readDocument = async (document: typeof nativePdf) => {
      const pages: string[] = [];
      const annotations: string[] = [];
      for (let number = 1; number <= document.numPages; number += 1) {
        const current = await document.getPage(number);
        const text = await current.getTextContent();
        pages.push(text.items.filter((item) => "str" in item).map((item) => item.str).join(" "));
        annotations.push(...(await current.getAnnotations()).map((annotation) => annotation.url).filter((url): url is string => typeof url === "string"));
      }
      return { pages, text: pages.join(" "), annotations };
    };
    const native = await readDocument(nativePdf);
    const traditional = await readDocument(traditionalPdf);
    for (const value of [native.text, traditional.text]) {
      expect(value).toContain("H2 Border Sample");
      expect(value).toContain("Checked task");
      expect(value).toContain("Unchecked task");
      expect(value).toContain("Text after the horizontal rule");
      expect(value).toContain("niño");
    }
    expect(native.annotations).toContain("https://example.com/quoted-link");
    expect(native.annotations).toContain("https://example.com/table-link");
    expect(traditional.annotations).toContain("https://example.com/quoted-link");
    expect(externalRequests).toEqual([]);
    const nativeFirst = await nativePdf.getPage(1);
    const printFirst = await traditionalPdf.getPage(1);
    expect(nativeFirst.view[2]).toBeCloseTo(printFirst.view[2], 0);
    expect(nativeFirst.view[3]).toBeCloseTo(printFirst.view[3], 0);
    execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-png", "-singlefile", nativePath, path.join(phaseBDirectory, `${theme}-native-page-1`)]);
    execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-png", "-singlefile", traditionalPath, path.join(phaseBDirectory, `${theme}-traditional-page-1`)]);
    themeComparisons[theme] = {
      computedHtml: computed,
      native: { pages: nativePdf.numPages, dimensions: nativeFirst.view, annotations: native.annotations, extractedText: native.text },
      traditional: { pages: traditionalPdf.numPages, dimensions: printFirst.view, annotations: traditional.annotations, extractedText: traditional.text },
      screenshots: [`html-preview-${theme}.png`, `${theme}-native-page-1.png`, `${theme}-traditional-page-1.png`],
    };
  }

  const codeLines = Array.from({ length: 180 }, (_, index) => `    const block_${String(index + 1).padStart(3, "0")} = ${index + 1}; // EDITOR-LINE-${String(index + 1).padStart(3, "0")}`).join("\n");
  const tableRows = Array.from({ length: 54 }, (_, index) => {
    const id = String(index + 1).padStart(3, "0");
    return `| ROW-${id} | CELL-${id} description remains attached to its row | VALUE-${id} |`;
  }).join("\n");
  const longSource = `# Long technical document\n\n## Code continues across pages\n\n\`\`\`typescript\n${codeLines}\n\`\`\`\n\n## Table continues across pages\n\n| ID | Description | Value |\n|---|---|---:|\n${tableRows}\n\n> Long technical documents keep their surrounding quote and final content after multipage code and tables.\n\nEnd sentinel after all blocks.`;
  await markdownEditor(page).fill(longSource);
  await selectSettingOption(page, "Document theme", "technical");
  await closeDocumentSettings(page);
  const longContent = page.locator(".physical-page .document-content").first();
  await expect(longContent.locator("h1")).toHaveText("Long technical document");
  const longNativePath = path.join(phaseBDirectory, "long-technical-native.pdf");
  const longNativeDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  await (await longNativeDownload).saveAs(longNativePath);
  const longTraditionalPath = path.join(phaseBDirectory, "long-technical-traditional-print.pdf");
  const longTraditionalBytes = await page.pdf({ path: longTraditionalPath, printBackground: true, preferCSSPageSize: true });
  const longNativePdf = await getDocument({ data: new Uint8Array(await readFile(longNativePath)), useSystemFonts: true }).promise;
  const longTraditionalPdf = await getDocument({ data: new Uint8Array(longTraditionalBytes), useSystemFonts: true }).promise;
  const extractAllPages = async (document: typeof longNativePdf) => {
    const result: string[] = [];
    for (let number = 1; number <= document.numPages; number += 1) {
      const content = await document.getPage(number).then((current) => current.getTextContent());
      result.push(content.items.filter((item) => "str" in item).map((item) => item.str).join(" "));
    }
    return result;
  };
  const nativeLongPages = await extractAllPages(longNativePdf);
  const printLongPages = await extractAllPages(longTraditionalPdf);
  const codeMarkers = Array.from({ length: 180 }, (_, index) => `EDITOR-LINE-${String(index + 1).padStart(3, "0")}`);
  const tableMarkers = Array.from({ length: 54 }, (_, index) => {
    const id = String(index + 1).padStart(3, "0");
    return [`ROW-${id}`, `CELL-${id}`, `VALUE-${id}`];
  }).flat();
  const markerIntegrity = (pages: string[]) => {
    const exactPageText = pages.join("\n");
    const markers = [...codeMarkers, ...tableMarkers, "End sentinel after all blocks"];
    const positions = markers.map((marker) => exactPageText.indexOf(marker));
    const counts = markers.map((marker) => exactPageText.split(marker).length - 1);
    const result = {
      exactExtractedPageText: pages,
      whitespaceNormalizedText: exactPageText.replace(/\s+/gu, " ").trim(),
      nfcCanonicalText: exactPageText.normalize("NFC"),
      markerCount: markers.length,
      missingMarkers: markers.filter((_, index) => positions[index] < 0),
      duplicatedMarkers: markers.filter((_, index) => counts[index] !== 1 && counts[index] > 1),
      sourceOrderPreserved: positions.every((position, index) => position >= 0 && (index === 0 || positions[index - 1] < position)),
    };
    expect(result.missingMarkers).toEqual([]);
    expect(result.duplicatedMarkers).toEqual([]);
    expect(result.sourceOrderPreserved).toBe(true);
    return result;
  };
  const nativeIntegrity = markerIntegrity(nativeLongPages);
  const printIntegrity = markerIntegrity(printLongPages);
  for (const text of [nativeLongPages.join(" "), printLongPages.join(" ")]) {
    expect(text).toContain("EDITOR-LINE-001");
    expect(text).toContain("EDITOR-LINE-180");
    expect(text).toContain("ROW-001");
    expect(text).toContain("ROW-054");
    expect(text).toContain("CELL-054");
    expect(text).toContain("VALUE-054");
    expect(text).toContain("End sentinel after all blocks");
  }
  expect(longNativePdf.numPages).toBeGreaterThanOrEqual(3);
  expect(longTraditionalPdf.numPages).toBeGreaterThanOrEqual(2);
  for (const [document, pathName, totalPages] of [
    [longNativePdf, longNativePath, longNativePdf.numPages],
    [longTraditionalPdf, longTraditionalPath, longTraditionalPdf.numPages],
  ] as const) {
    execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-png", "-singlefile", pathName, path.join(phaseBDirectory, `${path.basename(pathName, ".pdf")}-page-1`)]);
    execFileSync("pdftoppm", ["-f", String(totalPages), "-l", String(totalPages), "-png", "-singlefile", pathName, path.join(phaseBDirectory, `${path.basename(pathName, ".pdf")}-page-${totalPages}`)]);
    expect(document.numPages).toBe(totalPages);
  }
  expect(externalRequests).toEqual([]);
  const phaseDDirectory = path.join("artifacts/m7.4", "phase-d", "complete-content");
  await mkdir(phaseDDirectory, { recursive: true });
  const phaseDNativePath = path.join(phaseDDirectory, "technical-native.pdf");
  const phaseDPrintPath = path.join(phaseDDirectory, "technical-traditional-print.pdf");
  await Promise.all([copyFile(longNativePath, phaseDNativePath), copyFile(longTraditionalPath, phaseDPrintPath)]);
  await writeFile(path.join(phaseDDirectory, "full-content-integrity.json"), JSON.stringify({
    fixture: "tests/e2e-dev/style-fidelity.spec.ts generated 180 unique code-line markers and 54 unique row/cell/value triplets",
    renderers: {
      native: { pages: longNativePdf.numPages, ...nativeIntegrity },
      traditional: { pages: longTraditionalPdf.numPages, ...printIntegrity },
    },
    normalization: "Original semantic Markdown is unchanged. Exact extracted page strings are retained; whitespace normalization and NFC are separate report views and are not used to mask missing or duplicated source identifiers.",
    knownExtractionCaveat: "The existing tall-row fixture may split a token across page extraction order; this integrated fixture uses compact rows and checks each body row/cell/value marker once in source order.",
  }, null, 2));
  const phaseB = { fixture: "tests/fixtures/m7.4-block-styling.md", settings: { pageSize: "a4", fontFamily: "Arial", fontSize: 11, lineHeight: 1.5, paragraphAlignment: "justify" }, themes: themeComparisons, longTechnicalDocument: { native: { pages: longNativePdf.numPages, pageTexts: nativeLongPages }, traditional: { pages: longTraditionalPdf.numPages, pageTexts: printLongPages }, externalRequests } };
  await writeFile(path.join(phaseBDirectory, "theme-comparisons.json"), JSON.stringify(phaseB, null, 2));
  const visualReportPath = path.join("artifacts/m7.4", "visual-fidelity-report.json");
  let visualReport: Record<string, unknown> = {};
  try {
    visualReport = JSON.parse(await readFile(visualReportPath, "utf8")) as Record<string, unknown>;
  } catch {
    // The focused Phase B test can run without first running the Phase A comparison.
  }
  visualReport.phaseB = phaseB;
  await writeFile(visualReportPath, JSON.stringify(visualReport, null, 2));
});

test("M7.4 Phase C compares native cover and page decorations with the actual HTML print renderer", async ({ page }) => {
  test.setTimeout(180_000);
  const outputDirectory = path.join("artifacts/m7.4", "actual-editor", "phase-c");
  await mkdir(outputDirectory, { recursive: true });
  await page.goto("/editor");
  await markdownEditor(page).fill("# BODY-FIRST\n\nA paragraph with niño and ₽.\n\n:::pagebreak\n:::\n\n# BODY-SECOND\n\nFinal content marker.");
  await setSwitch(page, "Enable cover page", true);
  await fillSetting(page, "Cover title", "COVER-TITLE <script>literal</script>");
  await fillSetting(page, "Cover subtitle", "COVER-SUBTITLE\nSecond subtitle line");
  await fillSetting(page, "Cover author", "COVER-AUTHOR niño ₽");
  await fillSetting(page, "Cover organization", "COVER-ORGANIZATION");
  await fillSetting(page, "Cover date", "2026-11-30");
  await openDocumentSettings(page, "Margins");
  await page.getByLabel("Top (mm)").fill("20");
  await page.getByLabel("Right (mm)").fill("30");
  await page.getByLabel("Bottom (mm)").fill("20");
  await page.getByLabel("Left (mm)").fill("10");
  await setSwitch(page, "Show header", true);
  await fillSetting(page, "Header text", "HEADER-REPEATABLE niño");
  await selectSettingOption(page, "Header alignment", "center");
  await setSwitch(page, "Show footer", true);
  await fillSetting(page, "Footer text", "FOOTER-REPEATABLE local");
  await selectSettingOption(page, "Footer alignment", "right");
  await closeDocumentSettings(page);

  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) externalRequests.push(request.url());
  });
  let releaseFontRequests!: () => void;
  let markFontRequestStarted!: () => void;
  const fontRequestGate = new Promise<void>((resolve) => { releaseFontRequests = resolve; });
  const fontRequestStarted = new Promise<void>((resolve) => { markFontRequestStarted = resolve; });
  await page.route(/\/fonts\/liberation\/.*\.ttf$/u, async (route) => {
    markFontRequestStarted();
    await fontRequestGate;
    await route.continue();
  });
  const snapshotDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  await fontRequestStarted;
  await fillSetting(page, "Cover title", "SNAPSHOT-NEW-TITLE");
  await fillSetting(page, "Header text", "SNAPSHOT-NEW-HEADER");
  releaseFontRequests();
  const snapshotDownload = await snapshotDownloadPromise;
  const snapshotPath = path.join(outputDirectory, "settings-snapshot-native.pdf");
  await snapshotDownload.saveAs(snapshotPath);
  await page.unroute(/\/fonts\/liberation\/.*\.ttf$/u);
  const snapshotPdf = await getDocument({ data: new Uint8Array(await readFile(snapshotPath)), useSystemFonts: true }).promise;
  const snapshotPages = await Promise.all(Array.from({ length: snapshotPdf.numPages }, async (_, index) => {
    const current = await snapshotPdf.getPage(index + 1);
    return (await current.getTextContent()).items.filter((item) => "str" in item).map((item) => item.str).join(" ");
  }));
  expect(snapshotPages[0]).toContain("COVER-TITLE");
  expect(snapshotPages[0]).not.toContain("SNAPSHOT-NEW-TITLE");
  expect(snapshotPages.slice(1).join(" ")).toContain("HEADER-REPEATABLE");
  expect(snapshotPages.slice(1).join(" ")).not.toContain("SNAPSHOT-NEW-HEADER");
  await fillSetting(page, "Cover title", "COVER-TITLE <script>literal</script>");
  await fillSetting(page, "Header text", "HEADER-REPEATABLE niño");
  await closeDocumentSettings(page);

  const comparisons: Record<string, unknown> = {};
  for (const theme of ["default", "technical", "academic", "minimal"] as const) {
    await selectSettingOption(page, "Document theme", theme);
    await closeDocumentSettings(page);
    const coverPage = page.locator('.physical-page[data-page-kind="cover"]');
    await expect(coverPage).toHaveCount(1);
    const htmlCover = await coverPage.locator(".document-cover").evaluate((element) => {
      const title = element.querySelector(".document-cover-title")!;
      const metadata = element.querySelector(".document-cover-metadata")!;
      const titleStyle = getComputedStyle(title);
      return {
        pageCount: document.querySelectorAll(".physical-page").length,
        insets: getComputedStyle(element).inset,
        title: { fontFamily: titleStyle.fontFamily, fontSize: titleStyle.fontSize, fontWeight: titleStyle.fontWeight, color: titleStyle.color, textAlign: titleStyle.textAlign },
        metadataColor: getComputedStyle(metadata).color,
        coverDecorationCount: element.closest("article")!.querySelectorAll("[data-page-decoration]").length,
      };
    });
    expect(htmlCover.pageCount).toBe(3);
    expect(htmlCover.coverDecorationCount).toBe(0);
    await coverPage.screenshot({ path: path.join(outputDirectory, `${theme}-html-cover.png`) });

    const nativePath = path.join(outputDirectory, `${theme}-native.pdf`);
    const nativeDownload = page.waitForEvent("download");
    await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
    await (await nativeDownload).saveAs(nativePath);
    const traditionalPath = path.join(outputDirectory, `${theme}-traditional-print.pdf`);
    const traditionalBytes = await page.pdf({ path: traditionalPath, printBackground: true, preferCSSPageSize: true });
    const nativePdf = await getDocument({ data: new Uint8Array(await readFile(nativePath)), useSystemFonts: true }).promise;
    const traditionalPdf = await getDocument({ data: new Uint8Array(traditionalBytes), useSystemFonts: true }).promise;
    const readPages = async (pdf: typeof nativePdf) => Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const current = await pdf.getPage(index + 1);
      const items = (await current.getTextContent()).items.filter((item) => "str" in item);
      const annotations = (await current.getAnnotations()).map((annotation) => annotation.url).filter(Boolean);
      return { text: items.map((item) => item.str).join(" "), items, annotations, dimensions: current.view };
    }));
    const nativePages = await readPages(nativePdf);
    const traditionalPages = await readPages(traditionalPdf);
    expect(nativePdf.numPages).toBe(3);
    expect(traditionalPdf.numPages).toBe(3);
    for (const pages of [nativePages, traditionalPages]) {
      expect(pages[0].text).toContain("COVER-TITLE");
      expect(pages[0].text).toContain("COVER-AUTHOR");
      expect(pages[0].text).not.toContain("HEADER-REPEATABLE");
      expect(pages[0].text).not.toContain("FOOTER-REPEATABLE");
      expect(pages[1].text).toContain("BODY-FIRST");
      expect(pages[1].text).toContain("HEADER-REPEATABLE");
      expect(pages[1].text).toContain("FOOTER-REPEATABLE");
      expect(pages[2].text).toContain("BODY-SECOND");
      expect(pages[2].text).toContain("HEADER-REPEATABLE");
      expect(pages[2].text).toContain("FOOTER-REPEATABLE");
      expect(pages[1].text).toContain("niño");
      expect(pages.flatMap(({ annotations }) => annotations)).toEqual([]);
    }
    const nativePage2 = nativePages[1];
    const headerItem = nativePage2.items.find((item) => item.str.includes("HEADER-REPEATABLE"));
    const footerItem = nativePage2.items.find((item) => item.str.includes("FOOTER-REPEATABLE"));
    expect(headerItem).toBeTruthy();
    expect(footerItem).toBeTruthy();
    const asymmetricContentCenter = (nativePage2.dimensions[2] + (10 - 30) * 72 / 25.4) / 2;
    expect(Math.abs(headerItem!.transform[4] + headerItem!.width / 2 - asymmetricContentCenter)).toBeLessThan(7);
    expect(Math.abs(footerItem!.transform[4] + footerItem!.width - (nativePage2.dimensions[2] - 30 * 72 / 25.4))).toBeLessThan(7);
    for (const [pdf, name] of [[nativePdf, `${theme}-native`], [traditionalPdf, `${theme}-traditional-print`]] as const) {
      for (const pageNumber of [1, pdf.numPages]) {
        execFileSync("pdftoppm", ["-f", String(pageNumber), "-l", String(pageNumber), "-png", "-singlefile", path.join(outputDirectory, `${name}.pdf`), path.join(outputDirectory, `${name}-page-${pageNumber}`)]);
      }
    }
    comparisons[theme] = {
      htmlCover,
      native: nativePages.map(({ text, dimensions, items }) => ({ text, dimensions, itemBounds: items.map((item) => ({ text: item.str, x: item.transform[4], y: item.transform[5], width: item.width, height: item.height })) })),
      traditional: traditionalPages.map(({ text, dimensions }) => ({ text, dimensions })),
      artifacts: [`${theme}-native.pdf`, `${theme}-traditional-print.pdf`, `${theme}-html-cover.png`, `${theme}-native-page-1.png`, `${theme}-traditional-print-page-1.png`],
    };
  }

  await markdownEditor(page).fill("");
  await expect(page.locator('.physical-page[data-page-kind="cover"]')).toHaveCount(1);
  await expect(page.locator(".physical-page")).toHaveCount(1);
  const coverOnlyNativePath = path.join(outputDirectory, "cover-only-native.pdf");
  const coverOnlyDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  await (await coverOnlyDownload).saveAs(coverOnlyNativePath);
  const coverOnlyPdf = await getDocument({ data: new Uint8Array(await readFile(coverOnlyNativePath)), useSystemFonts: true }).promise;
  const coverOnlyTraditionalPath = path.join(outputDirectory, "cover-only-traditional-print.pdf");
  const coverOnlyTraditionalBytes = await page.pdf({ path: coverOnlyTraditionalPath, printBackground: true, preferCSSPageSize: true });
  const coverOnlyTraditionalPdf = await getDocument({ data: new Uint8Array(coverOnlyTraditionalBytes), useSystemFonts: true }).promise;
  expect(coverOnlyPdf.numPages).toBe(1);
  expect(coverOnlyTraditionalPdf.numPages).toBe(1);
  const coverOnlyText = (await coverOnlyPdf.getPage(1).then((current) => current.getTextContent())).items.filter((item) => "str" in item).map((item) => item.str).join(" ");
  const coverOnlyTraditionalText = (await coverOnlyTraditionalPdf.getPage(1).then((current) => current.getTextContent())).items.filter((item) => "str" in item).map((item) => item.str).join(" ");
  expect(coverOnlyText).toContain("COVER-TITLE");
  expect(coverOnlyText).not.toContain("HEADER-REPEATABLE");
  expect(coverOnlyText).not.toContain("FOOTER-REPEATABLE");
  expect(coverOnlyTraditionalText).toContain("COVER-TITLE");
  expect(coverOnlyTraditionalText).not.toContain("HEADER-REPEATABLE");
  expect(coverOnlyTraditionalText).not.toContain("FOOTER-REPEATABLE");

  const longLines = Array.from({ length: 110 }, (_, index) => `Long technical paragraph ${String(index + 1).padStart(3, "0")}: ${"content keeps flowing after the separately composed cover. ".repeat(2)}`).join("\n\n");
  await markdownEditor(page).fill(`# LONG-BODY-FIRST\n\n${longLines}\n\nLONG-BODY-LAST`);
  await closeDocumentSettings(page);
  await expect(page.locator('.physical-page[data-page-kind="content"] h1').first()).toHaveText("LONG-BODY-FIRST");
  const longNativePath = path.join(outputDirectory, "long-native.pdf");
  const longNativeDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  await (await longNativeDownload).saveAs(longNativePath);
  const longTraditionalPath = path.join(outputDirectory, "long-traditional-print.pdf");
  const longTraditionalBytes = await page.pdf({ path: longTraditionalPath, printBackground: true, preferCSSPageSize: true });
  const longPdf = await getDocument({ data: new Uint8Array(await readFile(longNativePath)), useSystemFonts: true }).promise;
  const longTraditionalPdf = await getDocument({ data: new Uint8Array(longTraditionalBytes), useSystemFonts: true }).promise;
  const longPages = await Promise.all(Array.from({ length: longPdf.numPages }, async (_, index) => {
    const current = await longPdf.getPage(index + 1);
    return (await current.getTextContent()).items.filter((item) => "str" in item).map((item) => item.str).join(" ");
  }));
  const longTraditionalPages = await Promise.all(Array.from({ length: longTraditionalPdf.numPages }, async (_, index) => {
    const current = await longTraditionalPdf.getPage(index + 1);
    return (await current.getTextContent()).items.filter((item) => "str" in item).map((item) => item.str).join(" ");
  }));
  expect(longPdf.numPages).toBeGreaterThan(2);
  expect(longPages[0]).toContain("COVER-TITLE");
  expect(longPages.slice(1).join(" ")).toContain("LONG-BODY-FIRST");
  expect(longPages.at(-1)).toContain("LONG-BODY-LAST");
  expect(longPages.slice(1).every((text) => text.includes("HEADER-REPEATABLE") && text.includes("FOOTER-REPEATABLE"))).toBe(true);
  expect(longTraditionalPdf.numPages).toBeGreaterThan(2);
  expect(longTraditionalPages[0]).toContain("COVER-TITLE");
  expect(longTraditionalPages.slice(1).join(" ")).toContain("LONG-BODY-FIRST");
  expect(longTraditionalPages.at(-1)).toContain("LONG-BODY-LAST");
  expect(longTraditionalPages.slice(1).every((text) => text.includes("HEADER-REPEATABLE") && text.includes("FOOTER-REPEATABLE"))).toBe(true);
  for (const pageNumber of [1, longPdf.numPages]) {
    execFileSync("pdftoppm", ["-f", String(pageNumber), "-l", String(pageNumber), "-png", "-singlefile", longNativePath, path.join(outputDirectory, `long-native-page-${pageNumber}`)]);
  }
  for (const pageNumber of [1, longTraditionalPdf.numPages]) {
    execFileSync("pdftoppm", ["-f", String(pageNumber), "-l", String(pageNumber), "-png", "-singlefile", longTraditionalPath, path.join(outputDirectory, `long-traditional-page-${pageNumber}`)]);
  }
  expect(externalRequests).toEqual([]);
  const phaseCComparison = {
    settings: { pageSize: "a4", orientation: "portrait", marginsMm: { top: 20, right: 30, bottom: 20, left: 10 }, fontFamily: "Arial", fontSizePt: 11 },
    snapshot: { file: "settings-snapshot-native.pdf", pages: snapshotPdf.numPages, pageTexts: snapshotPages, staleSnapshotPreserved: true },
    themes: comparisons,
    coverOnly: { native: { pages: coverOnlyPdf.numPages, text: coverOnlyText }, traditional: { pages: coverOnlyTraditionalPdf.numPages, text: coverOnlyTraditionalText } },
    longDocument: { native: { pages: longPdf.numPages, pageTexts: longPages }, traditional: { pages: longTraditionalPdf.numPages, pageTexts: longTraditionalPages } },
    externalRequests,
  };
  await writeFile(path.join(outputDirectory, "phase-c-comparison.json"), JSON.stringify(phaseCComparison, null, 2));
  const visualReportPath = path.join("artifacts/m7.4", "visual-fidelity-report.json");
  let visualReport: Record<string, unknown> = {};
  try {
    visualReport = JSON.parse(await readFile(visualReportPath, "utf8")) as Record<string, unknown>;
  } catch {
    // Keep this focused test runnable without first running the earlier comparison tests.
  }
  visualReport.phaseC = phaseCComparison;
  await writeFile(visualReportPath, JSON.stringify(visualReport, null, 2));
});
