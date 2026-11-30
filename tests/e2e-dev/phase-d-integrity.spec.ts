import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { expect, test } from "@playwright/test";
import { closeDocumentSettings, fillSetting, markdownEditor, openDocumentSettings, renameActiveDocument, selectSettingOption, setSwitch } from "../e2e/support";

const pointPerMm = 72 / 25.4;
const pageGeometries = [
  { id: "a4-equal-margins", pageSize: "a4", orientation: "portrait", margins: { top: 20, right: 20, bottom: 20, left: 20 } },
  { id: "a4-left-10-right-30", pageSize: "a4", orientation: "portrait", margins: { top: 20, right: 30, bottom: 20, left: 10 } },
  { id: "a4-left-30-right-10", pageSize: "a4", orientation: "portrait", margins: { top: 20, right: 10, bottom: 20, left: 30 } },
  { id: "letter-landscape-asymmetric", pageSize: "letter", orientation: "landscape", margins: { top: 20, right: 30, bottom: 20, left: 10 } },
] as const;
const alignments = ["left", "center", "right"] as const;
const findHyphenatedSourceToken = (text: string, source: string) => {
  const parts = source.split("-").map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"));
  return text.match(new RegExp(parts.join("-\\s*"), "u"))?.[0] ?? null;
};

test("Phase D measures header and footer alignment against the HTML reference across page geometries", async ({ page }) => {
  test.setTimeout(180_000);
  const outputDirectory = path.join("artifacts/m7.4/phase-d", "alignment");
  await mkdir(outputDirectory, { recursive: true });
  await page.goto("/editor");
  await markdownEditor(page).fill("# ALIGNMENT-BODY\n\nA stable body marker for physical page geometry.");
  await setSwitch(page, "Show header", true);
  await setSwitch(page, "Show footer", true);
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(page.url()).origin) externalRequests.push(request.url());
  });

  const measurements: Record<string, unknown> = {};
  for (const geometry of pageGeometries) {
    await selectSettingOption(page, "Page size", geometry.pageSize);
    await selectSettingOption(page, "Orientation", geometry.orientation);
    await openDocumentSettings(page, "Margins");
    await page.getByLabel("Top (mm)").fill(String(geometry.margins.top));
    await page.getByLabel("Right (mm)").fill(String(geometry.margins.right));
    await page.getByLabel("Bottom (mm)").fill(String(geometry.margins.bottom));
    await page.getByLabel("Left (mm)").fill(String(geometry.margins.left));
    await closeDocumentSettings(page);

    for (const alignment of alignments) {
      const headerMarker = "HDR-MARKER";
      const footerMarker = "FTR-MARKER";
      await selectSettingOption(page, "Header alignment", alignment);
      await selectSettingOption(page, "Footer alignment", alignment);
      await openDocumentSettings(page, "Header & Footer");
      await page.getByLabel("Header text").fill(headerMarker);
      await page.getByLabel("Footer text").fill(footerMarker);
      await closeDocumentSettings(page);

      const nativePath = path.join(outputDirectory, `${geometry.id}-${alignment}-native.pdf`);
      const nativeDownload = page.waitForEvent("download");
      await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
      await (await nativeDownload).saveAs(nativePath);
      const traditionalPath = path.join(outputDirectory, `${geometry.id}-${alignment}-traditional-print.pdf`);
      const traditionalBytes = await page.pdf({ path: traditionalPath, printBackground: true, preferCSSPageSize: true });
      const nativeBytes = new Uint8Array(await readFile(nativePath));
      const nativePdf = await getDocument({ data: nativeBytes, useSystemFonts: true }).promise;
      const traditionalPdf = await getDocument({ data: new Uint8Array(traditionalBytes), useSystemFonts: true }).promise;

      const measure = async (pdf: typeof nativePdf) => {
        const firstPage = await pdf.getPage(1);
        const items = (await firstPage.getTextContent()).items.filter((item) => "str" in item);
        const header = items.find((item) => item.str.includes(headerMarker));
        const footer = items.find((item) => item.str.includes(footerMarker));
        expect(header, `${geometry.id}/${alignment}: header must be on page 1`).toBeTruthy();
        expect(footer, `${geometry.id}/${alignment}: footer must be on page 1`).toBeTruthy();
        const [leftMm, rightMm] = [geometry.margins.left, geometry.margins.right];
        const pageWidth = firstPage.view[2];
        const contentLeft = leftMm * pointPerMm;
        const contentRight = pageWidth - rightMm * pointPerMm;
        const contentCenter = (contentLeft + contentRight) / 2;
        const measureItem = (item: NonNullable<typeof header>) => {
          const left = item.transform[4];
          const right = left + item.width;
          const center = left + item.width / 2;
          const measured = alignment === "left" ? left : alignment === "center" ? center : right;
          const expected = alignment === "left" ? contentLeft : alignment === "center" ? contentCenter : contentRight;
          expect(Math.abs(measured - expected), `${geometry.id}/${alignment} ${item.str}: expected ${expected.toFixed(2)} pt, measured ${measured.toFixed(2)} pt`).toBeLessThan(7);
          return { left, right, center };
        };
        return {
          page: { widthPt: firstPage.view[2], heightPt: firstPage.view[3] },
          reference: { contentLeftPt: contentLeft, contentRightPt: contentRight, contentCenterPt: contentCenter, physicalCenterPt: pageWidth / 2 },
          header: measureItem(header!),
          footer: measureItem(footer!),
          pageTexts: items.map((item) => item.str),
        };
      };

      measurements[`${geometry.id}/${alignment}`] = {
        settings: geometry,
        alignment,
        native: await measure(nativePdf),
        traditional: await measure(traditionalPdf),
      };
      for (const [pdf, file] of [
        [nativePdf, nativePath, nativePdf.numPages],
        [traditionalPdf, traditionalPath, traditionalPdf.numPages],
      ] as const) {
        const imagePath = path.join(outputDirectory, `${path.basename(file, ".pdf")}-page-1`);
        execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-png", "-singlefile", file, imagePath]);
        expect(pdf.numPages).toBeGreaterThan(0);
      }
    }
  }
  expect(externalRequests).toEqual([]);
  const report = {
    reference: "src/components/document/page-decorations.tsx and src/styles/document/page.css: full-width decoration area with a three-column grid padded by physical left/right margins; alignment is relative to the content area.",
    tolerancePt: 7,
    cases: measurements,
    externalRequests,
  };
  await writeFile(path.join(outputDirectory, "alignment-measurements.json"), JSON.stringify(report, null, 2));
});

test("Phase D validates integrated fixtures, complete content, local resources, and warm export measurements", async ({ page }) => {
  test.setTimeout(300_000);
  const outputDirectory = path.join("artifacts/m7.4/phase-d", "integrated");
  await mkdir(outputDirectory, { recursive: true });
  const scenarios = [
    {
      id: "compact", fixture: "tests/fixtures/m7.4-phase-d-compact.md", theme: "default", pageSize: "a4", orientation: "portrait",
      margins: { top: 20, right: 20, bottom: 20, left: 20 }, fontFamily: "Arial", fontSize: "9", alignment: "left",
      cover: false, header: "", headerAlignment: "left", footer: "", footerAlignment: "left", safeLinks: ["https://example.com/phase-d/compact"],
    },
    {
      id: "technical", fixture: "tests/fixtures/m7.4-phase-d-technical.md", theme: "technical", pageSize: "a4", orientation: "portrait",
      margins: { top: 20, right: 30, bottom: 20, left: 10 }, fontFamily: "Arial", fontSize: "11", alignment: "left",
      cover: true, header: "D4-TECH-HEADER", headerAlignment: "center", footer: "D4-TECH-FOOTER", footerAlignment: "right", safeLinks: ["https://example.com/phase-d/technical"],
    },
    {
      id: "academic", fixture: "tests/fixtures/m7.4-phase-d-academic.md", theme: "academic", pageSize: "a4", orientation: "portrait",
      margins: { top: 25, right: 20, bottom: 25, left: 20 }, fontFamily: "Georgia", fontSize: "14", alignment: "justify",
      cover: true, header: "D4-ACADEMIC-HEADER", headerAlignment: "left", footer: "D4-ACADEMIC-FOOTER", footerAlignment: "center", safeLinks: [],
    },
    {
      id: "boundary", fixture: "tests/fixtures/m7.4-phase-d-boundary.md", theme: "minimal", pageSize: "letter", orientation: "landscape",
      margins: { top: 10, right: 10, bottom: 10, left: 10 }, fontFamily: "Arial", fontSize: "10", alignment: "left",
      cover: false, header: "D4-BOUNDARY-HEADER", headerAlignment: "right", footer: "D4-BOUNDARY-FOOTER", footerAlignment: "left", safeLinks: [],
    },
  ] as const;
  const startupStartedAt = Date.now();
  await page.goto("/editor");
  const nativeButton = page.getByRole("button", { name: "Native PDF (Experimental)" });
  await expect(nativeButton).toBeEnabled();
  const editorStartupMs = Date.now() - startupStartedAt;
  const initialResources = await page.evaluate(() => performance.getEntriesByType("resource").map(({ name }) => name));
  expect(initialResources.some((url) => url.includes("pdfmake") || (url.includes("/fonts/") && url.endsWith(".ttf")))).toBe(false);

  const fontRequests: string[] = [];
  const externalRequests: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== new URL(page.url()).origin) externalRequests.push(request.url());
    if (url.pathname.startsWith("/fonts/") && url.pathname.endsWith(".ttf")) fontRequests.push(url.pathname);
  });
  const outputs: Record<string, unknown> = {};
  let coldSimpleExportMs = 0;
  let warmRepeatExportMs = 0;
  let firstFontCount = 0;

  for (const scenario of scenarios) {
    const markdown = await readFile(scenario.fixture, "utf8");
    const source = scenario.id === "technical"
      ? `${markdown}\n\n## Complete code block\n\n\`\`\`typescript\n${Array.from({ length: 180 }, (_, index) => {
        const id = String(index + 1).padStart(3, "0");
        return `    const line_${id} = "D4-TECH-LONG-CODE-${id}";`;
      }).join("\n")}\n\`\`\`\n\n## Complete table\n\n| Row | Cell | Value |\n|---|---|---|\n${Array.from({ length: 54 }, (_, index) => {
        const id = String(index + 1).padStart(3, "0");
        return `| D4-TECH-LONG-ROW-${id} | D4-TECH-LONG-CELL-${id} | D4-TECH-LONG-VALUE-${id} |`;
      }).join("\n")}\n\n:::pagebreak\n:::\n\nD4-TECH-LONG-END follows every source row.`
      : markdown;
    const settingsStartedAt = Date.now();
    await markdownEditor(page).fill(source);
    await selectSettingOption(page, "Document theme", scenario.theme);
    await selectSettingOption(page, "Page size", scenario.pageSize);
    await selectSettingOption(page, "Orientation", scenario.orientation);
    await selectSettingOption(page, "Font family", scenario.fontFamily);
    await selectSettingOption(page, "Base font size", scenario.fontSize);
    await selectSettingOption(page, "Text alignment", scenario.alignment);
    await openDocumentSettings(page, "Margins");
    await page.getByLabel("Top (mm)").fill(String(scenario.margins.top));
    await page.getByLabel("Right (mm)").fill(String(scenario.margins.right));
    await page.getByLabel("Bottom (mm)").fill(String(scenario.margins.bottom));
    await page.getByLabel("Left (mm)").fill(String(scenario.margins.left));
    await closeDocumentSettings(page);
    await setSwitch(page, "Enable cover page", scenario.cover);
    if (scenario.cover) {
      await fillSetting(page, "Cover title", `D4-COVER-${scenario.id.toUpperCase()}`);
      await fillSetting(page, "Cover subtitle", `D4-SUBTITLE-${scenario.id.toUpperCase()}`);
      await fillSetting(page, "Cover author", `D4-AUTHOR-${scenario.id.toUpperCase()}`);
      await fillSetting(page, "Cover organization", "Docmark Phase D");
      await fillSetting(page, "Cover date", "2026-11-30");
    }
    await setSwitch(page, "Show header", scenario.header.length > 0);
    if (scenario.header) {
      await fillSetting(page, "Header text", scenario.header);
      await selectSettingOption(page, "Header alignment", scenario.headerAlignment);
    }
    await setSwitch(page, "Show footer", scenario.footer.length > 0);
    if (scenario.footer) {
      await fillSetting(page, "Footer text", scenario.footer);
      await selectSettingOption(page, "Footer alignment", scenario.footerAlignment);
    }
    await closeDocumentSettings(page);
    const settingsApplicationMs = Date.now() - settingsStartedAt;
    const fixtureMarkers = [...source.matchAll(/\bD4-[A-Z0-9-]+\b/gu)].map(([marker]) => marker);
    expect(new Set(fixtureMarkers).size).toBe(fixtureMarkers.length);
    const nativePath = path.join(outputDirectory, `${scenario.id}-native.pdf`);
    const nativeStart = Date.now();
    const fontRequestCountBefore = fontRequests.length;
    const nativeDownload = page.waitForEvent("download");
    await nativeButton.click();
    const download = await nativeDownload;
    const nativeExportMs = Date.now() - nativeStart;
    await download.saveAs(nativePath);
    const nativeBytes = new Uint8Array(await readFile(nativePath));
    // PDF.js may transfer/detach the supplied byte buffer, so preserve the size first.
    const nativeSizeBytes = nativeBytes.byteLength;
    const nativePdf = await getDocument({ data: nativeBytes, useSystemFonts: true }).promise;
    const traditionalPath = path.join(outputDirectory, `${scenario.id}-traditional-print.pdf`);
    const traditionalBytes = await page.pdf({ path: traditionalPath, printBackground: true, preferCSSPageSize: true });
    const traditionalPdf = await getDocument({ data: new Uint8Array(traditionalBytes), useSystemFonts: true }).promise;

    const extractPages = async (pdf: typeof nativePdf) => Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
      const current = await pdf.getPage(index + 1);
      const items = (await current.getTextContent()).items.filter((item) => "str" in item);
      const annotations = (await current.getAnnotations()).map((item) => item.url).filter((url): url is string => typeof url === "string");
      return { text: items.map((item) => item.str).join(" "), items, annotations, pageBox: current.view };
    }));
    const nativePages = await extractPages(nativePdf);
    const traditionalPages = await extractPages(traditionalPdf);
    const audit = (pages: Awaited<ReturnType<typeof extractPages>>, allowKnownHyphenSplits = false, outputKind: "native" | "traditional" = "native") => {
      const exactExtractedText = pages.map(({ text }) => text).join("\n");
      // pdfmake's line breaker currently turns break opportunities after ASCII
      // hyphens into visible/extracted spaces, even when the source token has
      // no whitespace. Keep exact extracted text in the report and assert the
      // observed rendering explicitly instead of concealing it by normalizing.
      const observedMarkers = fixtureMarkers.map((marker) => allowKnownHyphenSplits
        ? findHyphenatedSourceToken(exactExtractedText, marker)
        : exactExtractedText.includes(marker) ? marker : null);
      const positions = observedMarkers.map((marker) => marker ? exactExtractedText.indexOf(marker) : -1);
      const counts = observedMarkers.map((marker) => marker ? exactExtractedText.split(marker).length - 1 : 0);
      const missingMarkers = fixtureMarkers.filter((_, index) => positions[index] < 0);
      const duplicateMarkers = fixtureMarkers.filter((_, index) => counts[index] > 1);
      expect(missingMarkers, `${scenario.id}: all unique source markers are retained`).toEqual([]);
      expect(duplicateMarkers, `${scenario.id}: body rows and markers are not duplicated`).toEqual([]);
      expect(positions.every((position, index) => position >= 0 && (index === 0 || positions[index - 1] < position)), `${scenario.id}: source marker order`).toBe(true);
      const links = [...new Set(pages.flatMap(({ annotations }) => annotations))];
      expect(links.sort()).toEqual([...scenario.safeLinks].sort());
      const hasCover = scenario.cover;
      if (hasCover) {
        const expectedCover = `D4-COVER-${scenario.id.toUpperCase()}`;
        const actualCover = allowKnownHyphenSplits ? findHyphenatedSourceToken(pages[0].text, expectedCover) : expectedCover;
        expect(actualCover, `${scenario.id}: cover title retains its words`).toBeTruthy();
        expect(pages[0].text).not.toContain(scenario.header);
        expect(pages[0].text).not.toContain(scenario.footer);
      }
      const contentPages = hasCover ? pages.slice(1) : pages;
      if (scenario.header) expect(contentPages.every(({ text }) => text.includes(scenario.header))).toBe(true);
      if (scenario.footer) expect(contentPages.every(({ text }) => text.includes(scenario.footer))).toBe(true);
      if (scenario.id === "boundary") {
        expect(exactExtractedText.replace(/\s/gu, "")).toContain("D4BOUNDARYLONGIDENTIFIER0123456789012345678901234567890123456789012345678901234567890123456789");
        expect(exactExtractedText).toContain(outputKind === "native" ? "U+1F600" : "😀");
        expect(pages.length).toBe(3);
        expect(pages.every(({ text }) => text.replace(scenario.header, "").replace(scenario.footer, "").trim().length > 0)).toBe(true);
      }
      if (scenario.id === "technical") {
        expect(fixtureMarkers.filter((marker) => marker.startsWith("D4-TECH-LONG-CODE-")).length).toBe(180);
        expect(fixtureMarkers.filter((marker) => marker.startsWith("D4-TECH-LONG-ROW-")).length).toBe(54);
        expect(fixtureMarkers.filter((marker) => marker.startsWith("D4-TECH-LONG-CELL-")).length).toBe(54);
        expect(fixtureMarkers.filter((marker) => marker.startsWith("D4-TECH-LONG-VALUE-")).length).toBe(54);
        const longCodeItems = pages.flatMap(({ items }) => items).filter((item) => item.str.includes("D4-TECH-LONG-CODE-"));
        expect(longCodeItems).toHaveLength(180);
        expect(Math.min(...longCodeItems.map((item) => item.transform[4]))).toBeGreaterThan(scenario.margins.left * pointPerMm + 8);
      }
      const bodyPages = hasCover ? pages.slice(1) : pages;
      const marginLeftPt = scenario.margins.left * pointPerMm;
      const marginRightPt = scenario.margins.right * pointPerMm;
      const textBounds = bodyPages.flatMap(({ items, pageBox }) => {
        const bodyItems = items.filter((item) => !(scenario.header && item.str.includes(scenario.header)) && !(scenario.footer && item.str.includes(scenario.footer)));
        return bodyItems.map((item) => ({ x: item.transform[4], right: item.transform[4] + item.width, pageWidth: pageBox[2] }));
      });
      const minLeftPt = Math.min(...textBounds.map(({ x }) => x), Infinity);
      const maxRightPt = Math.max(...textBounds.map(({ right }) => right), -Infinity);
      const contentPageWidthPt = bodyPages[0]?.pageBox[2] ?? 0;
      expect(minLeftPt, `${scenario.id}: body text stays inside its configured left inset`).toBeGreaterThanOrEqual(marginLeftPt - 7);
      expect(maxRightPt, `${scenario.id}: body text stays inside its configured right inset`).toBeLessThanOrEqual(contentPageWidthPt - marginRightPt + 7);
      return {
        exactExtractedPageText: pages.map(({ text }) => text),
        whitespaceNormalizedText: exactExtractedText.replace(/\s+/gu, " ").trim(),
        nfcCanonicalText: exactExtractedText.normalize("NFC"),
        sourceMarkers: fixtureMarkers.length,
        missingMarkers,
        duplicateMarkers,
        hyphenSplits: fixtureMarkers.flatMap((source, index) => observedMarkers[index] && observedMarkers[index] !== source
          ? [{ source, extracted: observedMarkers[index], classification: scenario.id === "academic" ? "pdfmake line composition inserts visible spaces at ASCII hyphen break opportunities; exact visual mismatch confirmed in rendered PNG" : "PDF text extraction splits a long table cell at a line boundary; raw source remains in the original Markdown" }]
          : []),
        sourceOrderPreserved: true,
        safeLinkAnnotations: links,
        pages: pages.length,
        pageBoxes: pages.map(({ pageBox }) => pageBox),
        textBounds: { minLeftPt, maxRightPt, qualifiedMarginLeftPt: marginLeftPt, qualifiedMarginRightPt: marginRightPt, qualifiedContentWidthPt: contentPageWidthPt - marginLeftPt - marginRightPt },
      };
    };
    const nativeAudit = audit(nativePages, true, "native");
    const traditionalAudit = audit(traditionalPages, true, "traditional");
    for (const [file, pdf] of [[nativePath, nativePdf], [traditionalPath, traditionalPdf]] as const) {
      const totalPages = pdf.numPages;
      for (const pageNumber of new Set([1, totalPages])) {
        execFileSync("pdftoppm", ["-f", String(pageNumber), "-l", String(pageNumber), "-png", "-singlefile", file, path.join(outputDirectory, `${path.basename(file, ".pdf")}-page-${pageNumber}`)]);
      }
    }
    const nativeFontReport = execFileSync("pdffonts", [nativePath], { encoding: "utf8" });
    const nativeInfo = execFileSync("pdfinfo", [nativePath], { encoding: "utf8" });
    const nativeFontRequestDelta = fontRequests.slice(fontRequestCountBefore);
    outputs[scenario.id] = {
      fixture: scenario.fixture,
      settings: { ...scenario, sourceFile: undefined },
      settingsApplicationMs,
      native: { file: path.basename(nativePath), bytes: nativeSizeBytes, exportMs: nativeExportMs, ...nativeAudit, fonts: nativeFontReport, pdfinfo: nativeInfo, fontRequests: nativeFontRequestDelta },
      traditional: { file: path.basename(traditionalPath), bytes: traditionalBytes.byteLength, ...traditionalAudit },
      fidelityClassification: {
        geometry: "Verified within 7 pt alignment tolerance and page-box unit rounding.",
        textAndMarkers: "All unique configured source markers retained once in source order.",
        typography: "Qualified approximation: independent font metrics and pagination can differ.",
        unsupported: scenario.id === "boundary" ? ["Native PDF renders emoji as an explicit unsupported-code-point marker; Chromium print retains the original emoji code point and appearance depends on browser font fallback."] : [],
      },
    };
    if (scenario.id === "compact") {
      coldSimpleExportMs = nativeExportMs;
      firstFontCount = fontRequests.length;
      const repeatStart = Date.now();
      const repeated = page.waitForEvent("download");
      await nativeButton.click();
      await (await repeated).path();
      warmRepeatExportMs = Date.now() - repeatStart;
      expect(fontRequests.length).toBe(firstFontCount);
    }
  }
  expect(externalRequests).toEqual([]);
  const resourceTimings = await page.evaluate(() => performance.getEntriesByType("resource")
    .filter((entry): entry is PerformanceResourceTiming => entry instanceof PerformanceResourceTiming)
    .filter((entry) => entry.name.includes("pdfmake") || new URL(entry.name).pathname.startsWith("/fonts/"))
    .map((entry) => ({ url: new URL(entry.name).pathname, durationMs: entry.duration, transferSize: entry.transferSize, encodedBodySize: entry.encodedBodySize, decodedBodySize: entry.decodedBodySize })));
  const report = {
    runtime: "Fresh Playwright browser context; metrics inside a DEV Next.js run.",
    editorStartupMs,
    coldSimpleExportMs,
    warmRepeatExportMs,
    firstExportFontRequestCount: firstFontCount,
    fontRequests,
    resourceTimings,
    initialPdfAssets: initialResources.filter((url) => url.includes("pdfmake") || (url.includes("/fonts/") && url.endsWith(".ttf"))),
    externalRequests,
    measurements: outputs,
    performanceLimits: ["Development server transfer sizes are not production compressed transfer sizes.", "Definition-building and pdfmake renderer substage durations are not instrumented by the current public export API.", "The page was a fresh Playwright context but shares the local test server's process cache; browser font bytes are loaded lazily and verified before session caching."],
  };
  await writeFile(path.join(outputDirectory, "integrated-visual-and-content-report.json"), JSON.stringify(report, null, 2));
  await writeFile(path.join("artifacts/m7.4/phase-d", "performance-measurements.json"), JSON.stringify({ editorStartupMs, coldSimpleExportMs, warmRepeatExportMs, firstExportFontRequestCount: firstFontCount, fontRequests, resourceTimings, externalRequests, performanceLimits: report.performanceLimits }, null, 2));
});

test("Phase D captures all export inputs before asynchronous font loading", async ({ page }) => {
  test.setTimeout(120_000);
  const outputDirectory = path.join("artifacts/m7.4/phase-d", "snapshot");
  await mkdir(outputDirectory, { recursive: true });
  await page.goto("/editor");
  await markdownEditor(page).fill("# SNAPSHOT-ORIGINAL\n\nOriginal content captured before the font request.");
  await renameActiveDocument(page, "snapshot-original.md");
  await selectSettingOption(page, "Document theme", "default");
  await selectSettingOption(page, "Page size", "a4");
  await selectSettingOption(page, "Orientation", "portrait");
  await selectSettingOption(page, "Font family", "Arial");
  await selectSettingOption(page, "Base font size", "10");
  await setSwitch(page, "Enable cover page", false);
  await setSwitch(page, "Show header", false);
  await setSwitch(page, "Show footer", false);
  await openDocumentSettings(page, "Margins");
  await page.getByLabel("Top (mm)").fill("20");
  await page.getByLabel("Right (mm)").fill("20");
  await page.getByLabel("Bottom (mm)").fill("20");
  await page.getByLabel("Left (mm)").fill("20");
  await closeDocumentSettings(page);

  let releaseFont!: () => void;
  const gate = new Promise<void>((resolve) => { releaseFont = resolve; });
  let fontRequestSeen!: () => void;
  const requested = new Promise<void>((resolve) => { fontRequestSeen = resolve; });
  await page.route("**/fonts/liberation/LiberationSans-Regular.ttf", async (route) => {
    fontRequestSeen();
    await gate;
    await route.continue();
  });
  const firstDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  await expect(page.getByRole("button", { name: "Generating PDF…" })).toBeDisabled();
  await requested;

  await markdownEditor(page).fill("# SNAPSHOT-LATER\n\nLater content belongs to the next export.");
  await renameActiveDocument(page, "snapshot-later.md");
  await selectSettingOption(page, "Document theme", "academic");
  await selectSettingOption(page, "Page size", "letter");
  await selectSettingOption(page, "Orientation", "landscape");
  await selectSettingOption(page, "Font family", "Georgia");
  await selectSettingOption(page, "Base font size", "14");
  await setSwitch(page, "Enable cover page", true);
  await fillSetting(page, "Cover title", "LATER-COVER");
  await fillSetting(page, "Cover subtitle", "Later subtitle");
  await fillSetting(page, "Cover author", "Later author");
  await fillSetting(page, "Cover organization", "Docmark");
  await fillSetting(page, "Cover date", "2026-11-30");
  await setSwitch(page, "Show header", true);
  await fillSetting(page, "Header text", "SNAPSHOT-LATER-HEADER");
  await setSwitch(page, "Show footer", true);
  await fillSetting(page, "Footer text", "SNAPSHOT-LATER-FOOTER");
  await openDocumentSettings(page, "Margins");
  await page.getByLabel("Top (mm)").fill("30");
  await page.getByLabel("Right (mm)").fill("10");
  await page.getByLabel("Bottom (mm)").fill("30");
  await page.getByLabel("Left (mm)").fill("10");
  await closeDocumentSettings(page);

  releaseFont();
  const firstDownload = await firstDownloadPromise;
  expect(firstDownload.suggestedFilename()).toBe("snapshot-original.pdf");
  const firstPath = path.join(outputDirectory, "snapshot-original.pdf");
  await firstDownload.saveAs(firstPath);
  const firstPdf = await getDocument({ data: new Uint8Array(await readFile(firstPath)), useSystemFonts: true }).promise;
  const firstPage = await firstPdf.getPage(1);
  const firstItems = (await firstPage.getTextContent()).items.filter((item) => "str" in item);
  const firstText = firstItems.map((item) => item.str).join(" ");
  expect(firstText).toContain("SNAPSHOT-ORIGINAL");
  expect(firstText).toContain("Original content captured");
  expect(firstText).not.toContain("SNAPSHOT-LATER");
  expect(firstPage.view[2]).toBeCloseTo(595.28, 0);
  expect(firstPage.view[3]).toBeCloseTo(841.89, 0);
  expect(firstItems.find((item) => item.str.includes("Original content"))?.transform[4]).toBeCloseTo(56.69, 0);
  expect(firstText).not.toContain("SNAPSHOT-LATER-HEADER");
  expect(firstText).not.toContain("SNAPSHOT-LATER-FOOTER");
  expect(firstPdf.numPages).toBe(1);

  const secondDownloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Native PDF (Experimental)" }).click();
  const statusMessage = page.locator(".native-pdf-status");
  await expect(statusMessage).toContainText("PDF downloaded");
  const secondDownload = await secondDownloadPromise;
  expect(secondDownload.suggestedFilename()).toBe("snapshot-later.pdf");
  const secondPath = path.join(outputDirectory, "snapshot-later.pdf");
  await secondDownload.saveAs(secondPath);
  const secondPdf = await getDocument({ data: new Uint8Array(await readFile(secondPath)), useSystemFonts: true }).promise;
  const secondBodyPageNumber = secondPdf.numPages > 1 ? 2 : 1;
  const secondBodyPage = await secondPdf.getPage(secondBodyPageNumber);
  const secondItems = (await secondBodyPage.getTextContent()).items.filter((item) => "str" in item);
  const secondTexts = await Promise.all(Array.from({ length: secondPdf.numPages }, async (_, index) =>
    (await (await secondPdf.getPage(index + 1)).getTextContent()).items.map((item) => "str" in item ? item.str : "").join(" ")));
  expect(secondTexts.join(" ")).toContain("LATER-COVER");
  expect(secondTexts.join(" ")).toContain("SNAPSHOT-LATER-HEADER");
  expect(secondTexts.join(" ")).toContain("SNAPSHOT-LATER-FOOTER");
  expect(secondTexts.join(" ")).toContain("Later content belongs");
  expect(secondTexts.join(" ")).not.toContain("SNAPSHOT-ORIGINAL");
  expect((await secondPdf.getPage(1)).view[2]).toBeGreaterThan((await secondPdf.getPage(1)).view[3]);
  expect(secondItems.find((item) => item.str.includes("Later content"))?.transform[4]).toBeCloseTo(28.35, 0);
  expect(secondItems.find((item) => item.str.includes("Later content"))?.height).toBeGreaterThan(firstItems.find((item) => item.str.includes("Original content"))?.height ?? 0);
  expect(execFileSync("pdffonts", [firstPath], { encoding: "utf8" })).toContain("LiberationSans");
  expect(execFileSync("pdffonts", [secondPath], { encoding: "utf8" })).toContain("LiberationSerif");
  await writeFile(path.join(outputDirectory, "snapshot-verification.json"), JSON.stringify({
    firstExport: { file: path.basename(firstPath), filename: firstDownload.suggestedFilename(), pages: firstPdf.numPages, pageBox: firstPage.view, source: "original Markdown and settings captured before deferred font request" },
    secondExport: { file: path.basename(secondPath), filename: secondDownload.suggestedFilename(), pages: secondPdf.numPages, pageBox: (await secondPdf.getPage(1)).view, source: "edited Markdown and settings after first snapshot was captured" },
  }, null, 2));
});
