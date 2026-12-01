import type { Block, Inline, SemanticDocument } from "@/lib/document-model";
import { DEFAULT_PDF_DOCUMENT_FAMILY, DEFAULT_PDF_MONOSPACE_FAMILY, PDF_FONT_REGISTRY } from "./fonts/registry";
import { resolvePdfFont } from "./fonts/resolve-font";
import { resolveTextToFontRuns } from "./fonts/resolve-text-runs";
import type { FontResolutionPlan, PdfFontAsset, PdfFontVariant } from "./fonts/types";
import type { PdfFontFamilyId } from "./fonts/registry";
import { resolveDocumentStyle } from "./styles/resolve-document-style";
import { composePdfPageChrome } from "./styles/compose-page-chrome";
import { cssPixelsToPoints, remToPoints } from "./styles/units";
import { NativePdfLayoutError } from "./export-errors";
import { applySafeAsciiTokenWrapping, assertUnicodeTokensFit } from "./text-layout";

export type ExportDiagnostic = {
  kind: "unsupported" | "unsafe" | "approximation" | "fidelity";
  message: string;
};

export type PdfDefinition = {
  pageSize: string;
  pageOrientation: "portrait" | "landscape";
  pageMargins: number[];
  defaultStyle: { font: string; fontSize: number; lineHeight: number; color: string };
  content: object[];
  header?: (pageNumber: number, pageCount: number, pageSize: { width: number; height: number }) => object | null;
  footer?: (pageNumber: number, pageCount: number, pageSize: { width: number; height: number }) => object | null;
};

type BlockStyleContext = { color?: string; italics?: boolean; alignment?: "left"; availableWidthPt: number };

const URL_CONTROL_OR_SPACE = /[\u0000-\u0020\u007f\\]/;

/** Accept only explicit absolute HTTP(S) URLs and return pdfmake's normalized target. */
export function normalizePdfLinkDestination(value: string): string | null {
  if (URL_CONTROL_OR_SPACE.test(value) || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (!(["http:", "https:"].includes(url.protocol) && url.hostname && url.origin !== "null")) return null;
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Build a document definition without executing a renderer or fetching assets. */
export function buildPdfDefinition(document: SemanticDocument): {
  definition: PdfDefinition;
  diagnostics: ExportDiagnostic[];
  fontPlan: FontResolutionPlan;
} {
  const diagnostics: ExportDiagnostic[] = [];
  const documentStyle = resolveDocumentStyle(document.settings);
  const tokens = documentStyle.tokens;
  const selectedFamily = document.settings.typography.fontFamily || DEFAULT_PDF_DOCUMENT_FAMILY;
  const primaryFamily = resolvePdfFont(selectedFamily);
  const fontUsage = new Map<string, Set<PdfFontVariant>>();
  const maxDiagnostics = 20;
  const maxDiagnosticLength = 240;
  const candidateLimit = 64;
  const candidates = new Map<string, { diagnostic: ExportDiagnostic; priority: number; sequence: number }>();
  const omittedByKind: Record<ExportDiagnostic["kind"], number> = {
    unsupported: 0,
    unsafe: 0,
    approximation: 0,
    fidelity: 0,
  };
  let sequence = 0;
  const reportedHeadingWeights = new Set<number>();
  const diagnosticPriority = (kind: ExportDiagnostic["kind"], message: string) => {
    if (kind === "unsafe") return 0;
    if (kind === "unsupported" && /U\+[0-9A-F]+|replaced|unresolved|unsupported text|Qualified shaping|Private-use/i.test(message)) return 0;
    if (kind === "fidelity") return 1;
    if (kind === "unsupported") return 2;
    return 3;
  };
  const warn = (message: string, kind: ExportDiagnostic["kind"] = "unsupported") => {
    const boundedMessage = message.length > maxDiagnosticLength
      ? `${message.slice(0, maxDiagnosticLength - 1)}…`
      : message;
    if (candidates.has(boundedMessage)) return;
    const priority = diagnosticPriority(kind, boundedMessage);
    if (candidates.size >= candidateLimit) {
      const worst = [...candidates.entries()].sort((left, right) => right[1].priority - left[1].priority || right[1].sequence - left[1].sequence)[0];
      if (!worst || priority >= worst[1].priority) {
        omittedByKind[kind] += 1;
        return;
      }
      candidates.delete(worst[0]);
      omittedByKind[worst[1].diagnostic.kind] += 1;
    }
    candidates.set(boundedMessage, { diagnostic: { kind, message: boundedMessage }, priority, sequence: sequence++ });
  };
  const finishDiagnostics = () => {
    const ordered = [...candidates.values()].sort((left, right) => left.priority - right.priority || left.sequence - right.sequence);
    const omittedCount = Object.values(omittedByKind).reduce((sum, count) => sum + count, 0);
    // Reserve one slot whenever either earlier collection or this final slice
    // will omit entries, so the summary is included in the hard maximum.
    const slots = omittedCount > 0 || ordered.length > maxDiagnostics
      ? maxDiagnostics - 1
      : maxDiagnostics;
    diagnostics.push(...ordered.slice(0, slots).map(({ diagnostic }) => diagnostic));
    const unshown = ordered.slice(slots);
    for (const { diagnostic } of unshown) omittedByKind[diagnostic.kind] += 1;
    const finalOmittedCount = Object.values(omittedByKind).reduce((sum, count) => sum + count, 0);
    if (finalOmittedCount > 0) {
      const summary = Object.entries(omittedByKind).filter(([, count]) => count > 0).map(([kind, count]) => `${kind}: ${count}`).join(", ");
      diagnostics.push({
        kind: "unsupported",
        message: `Additional export diagnostics were omitted to keep the warning list bounded (maximum ${maxDiagnostics}; ${summary}).`,
      });
    }
  };
  for (const diagnostic of document.diagnostics) {
    warn(diagnostic.message, diagnostic.type === "link" ? "unsafe" : "unsupported");
  }
  const settings = document.settings;
  const addFontUse = (familyId: string, variant: PdfFontVariant) => {
    const variants = fontUsage.get(familyId) ?? new Set<PdfFontVariant>();
    variants.add(variant);
    fontUsage.set(familyId, variants);
  };
  const appendRuns = (target: object[], runs: object[]) => {
    for (const run of runs) {
      const current = run as Record<string, unknown>;
      const previous = target.at(-1) as Record<string, unknown> | undefined;
      if (previous && typeof previous.text === "string" && typeof current.text === "string") {
        const previousKeys = Object.keys(previous).filter((key) => key !== "text").sort();
        const currentKeys = Object.keys(current).filter((key) => key !== "text").sort();
        if (previousKeys.length === currentKeys.length
          && previousKeys.every((key, index) => key === currentKeys[index] && previous[key] === current[key])) {
          previous.text += current.text;
          continue;
        }
      }
      target.push(run);
    }
  };
  const inlineText = (items: Inline[]): string => items.map((item) => {
    if (item.type === "text" || item.type === "code") return item.value;
    if (item.type === "break") return " ";
    if (item.type === "image") return item.alt;
    if ("children" in item) return inlineText(item.children);
    return "";
  }).join("");
  const textRuns = (
    value: string,
    inherited: { bold?: boolean; italics?: boolean; decoration?: string | string[]; link?: string; fontSize?: number; color?: string; background?: string } = {},
    code = false,
  ): object[] => {
    if (!value) return [];
    const requestedVariant: PdfFontVariant = inherited.bold && inherited.italics ? "boldItalic"
      : inherited.bold ? "bold" : inherited.italics ? "italic" : "regular";
    const resolved = resolveTextToFontRuns(value, code
      ? { familyId: DEFAULT_PDF_MONOSPACE_FAMILY, variant: requestedVariant }
      : { documentFamily: selectedFamily, variant: requestedVariant });
    if (!code && primaryFamily.diagnostic) warn(primaryFamily.diagnostic, "approximation");
    if (value.normalize("NFC") !== value) {
      warn(
        "Decomposed Unicode (including code) may be composed by pdfmake/fontkit; extracted text may be canonically equivalent but not code-point-identical. Use source Markdown for exact code retrieval (M7.8 attachments); source is unchanged.",
        "fidelity",
      );
    }
    const result: object[] = [];
    for (const run of resolved.runs) {
      const style: PdfFontVariant = run.variant;
      addFontUse(run.familyId, style);
      for (const message of resolved.diagnostics) {
        const kind = message.startsWith("Qualified shaping is unsupported")
          || message.startsWith("Private-use fallback from unrelated font families is disabled")
          || message.includes("Bidirectional ordering is not supported")
          || message.startsWith("No currently qualified")
          || message.startsWith("No configured native PDF font")
          || message.startsWith("Font coverage metadata")
          ? "unsupported"
          : "approximation";
        warn(message, kind);
      }
      appendRuns(result, [{
        text: run.displayText ?? run.text,
        ...inherited,
        font: run.familyId,
        bold: style === "bold" || style === "boldItalic",
        italics: style === "italic" || style === "boldItalic",
      }]);
    }
    return result;
  };
  const inline = (
    items: Inline[],
    inherited: { bold?: boolean; italics?: boolean; decoration?: string | string[]; link?: string; fontSize?: number; color?: string; background?: string } = {},
    availableWidthPt = documentStyle.page.contentWidthPt,
  ): object[] => {
    const result: object[] = [];
    for (const item of items) {
      if (item.type === "text") appendRuns(result, textRuns(item.value, inherited));
      else if (item.type === "code") appendRuns(result, textRuns(item.value, {
        ...inherited,
        fontSize: documentStyle.inlineCode.fontSizePt,
        background: documentStyle.inlineCode.background,
      }, true));
      else if (item.type === "break") appendRuns(result, textRuns("\n", inherited));
      else if (item.type === "image") {
        warn("Image replaced with alternative text");
        appendRuns(result, textRuns(`[Image: ${item.alt}]`, inherited));
      } else if (item.type === "link") {
        const target = normalizePdfLinkDestination(item.url);
        if (!target) {
          warn(
            `Link destination omitted (${item.destination === "external" ? "unsafe or unsupported URL" : "non-absolute URL"})`,
            item.destination === "external" ? "unsafe" : "unsupported",
          );
        }
        // Each resolved face remains a separate text run but shares the validated destination.
        appendRuns(result, inline(item.children, target ? {
          ...inherited,
          link: target,
          color: tokens.linkColor,
          decoration: inherited.decoration
            ? [...(Array.isArray(inherited.decoration) ? inherited.decoration : [inherited.decoration]), "underline"]
            : "underline",
        } : inherited, availableWidthPt));
      } else if ("children" in item) {
        appendRuns(result, inline(item.children, {
          ...inherited,
          ...(item.type === "strong" ? { bold: true } : {}),
          ...(item.type === "emphasis" ? { italics: true } : {}),
          ...(item.type === "delete" ? { decoration: "lineThrough" } : {}),
        }, availableWidthPt));
      }
    }
    return applySafeAsciiTokenWrapping(result, availableWidthPt, inherited.fontSize ?? documentStyle.typography.baseFontSizePt);
  };

  const blockquoteLayout = {
    hLineWidth: () => 0,
    vLineWidth: (index: number) => index === 0 ? cssPixelsToPoints(tokens.blockquoteBorderWidthPx) : 0,
    vLineColor: () => tokens.blockquoteBorderColor,
    paddingLeft: () => remToPoints(tokens.blockquotePaddingInlineRem),
    paddingRight: () => 0,
    paddingTop: () => remToPoints(tokens.blockquotePaddingBlockRem[0]),
    paddingBottom: () => remToPoints(tokens.blockquotePaddingBlockRem[1]),
    fillColor: () => tokens.blockquoteBackground === "transparent" ? null : tokens.blockquoteBackground,
  };
  const codeLayout = {
    hLineWidth: () => cssPixelsToPoints(tokens.codeBorderWidthPx),
    vLineWidth: () => cssPixelsToPoints(tokens.codeBorderWidthPx),
    hLineColor: () => tokens.codeBorderColor,
    vLineColor: () => tokens.codeBorderColor,
    paddingLeft: () => documentStyle.code.paddingPt,
    paddingRight: () => documentStyle.code.paddingPt,
    paddingTop: () => documentStyle.code.paddingPt,
    paddingBottom: () => documentStyle.code.paddingPt,
    fillColor: () => tokens.codeBackground,
  };
  const tableLayout = {
    hLineWidth: () => cssPixelsToPoints(tokens.tableBorderWidthPx),
    vLineWidth: () => cssPixelsToPoints(tokens.tableBorderWidthPx),
    hLineColor: () => tokens.tableBorderColor,
    vLineColor: () => tokens.tableBorderColor,
    paddingLeft: () => documentStyle.table.cellPaddingPt[1],
    paddingRight: () => documentStyle.table.cellPaddingPt[1],
    paddingTop: () => documentStyle.table.cellPaddingPt[0],
    paddingBottom: () => documentStyle.table.cellPaddingPt[0],
  };
  const ruleWidthPt = cssPixelsToPoints(tokens.ruleBorderWidthPx);

  const convert = (block: Block, context: BlockStyleContext = { availableWidthPt: documentStyle.page.contentWidthPt }): object => {
    switch (block.type) {
      case "paragraph":
        return {
          text: inline(block.children, { color: context.color, italics: context.italics }, context.availableWidthPt),
          alignment: context.alignment ?? documentStyle.typography.alignment,
          color: context.color ?? tokens.bodyColor,
          ...(context.italics ? { italics: true } : {}),
          margin: [0, 0, 0, documentStyle.typography.paragraphSpacingPt],
        };
      case "heading": {
        const heading = documentStyle.headings[block.depth - 1] ?? documentStyle.headings[5];
        if (heading.weightApproximation && !reportedHeadingWeights.has(heading.cssWeight)) {
          reportedHeadingWeights.add(heading.cssWeight);
          warn(`HTML heading weight ${heading.cssWeight} is approximated by the PDF ${heading.variant} face.`, "approximation");
        }
        const shapedText = inline(block.children, {
          bold: heading.variant === "bold",
          color: heading.color,
          fontSize: heading.fontSizePt,
        }, context.availableWidthPt);
        const headingBlock = {
          text: shapedText,
          fontSize: heading.fontSizePt,
          lineHeight: heading.lineHeight,
          color: heading.color,
          alignment: heading.alignment,
          characterSpacing: heading.characterSpacingPt,
          ...(heading.variant === "bold" ? { bold: true } : {}),
          margin: [0, heading.marginBeforePt, 0, block.depth === 2 ? 0 : heading.marginAfterPt],
        };
        if (block.depth !== 2) return headingBlock;

        const lineHeight = ruleWidthPt;
        const borderWidthPt = context.availableWidthPt;
        const borderLines = tokens.academicDoubleH2Border
          ? [
            { type: "line", x1: 0, y1: ruleWidthPt / 2, x2: borderWidthPt, y2: ruleWidthPt / 2, lineWidth: ruleWidthPt / 2, lineColor: tokens.headingBorderColor },
            { type: "line", x1: 0, y1: lineHeight + ruleWidthPt / 2, x2: borderWidthPt, y2: lineHeight + ruleWidthPt / 2, lineWidth: ruleWidthPt / 2, lineColor: tokens.headingBorderColor },
          ]
          : tokens.minimalH2BorderTransparent
            ? [{ type: "rect", x: 0, y: 0, w: borderWidthPt, h: lineHeight, lineWidth: 0 }]
            : [{ type: "line", x1: 0, y1: lineHeight, x2: borderWidthPt, y2: lineHeight, lineWidth: ruleWidthPt, lineColor: tokens.headingBorderColor }];
        return {
          stack: [
            headingBlock,
            {
              canvas: borderLines,
              margin: [0, remToPoints(0.4), 0, heading.marginAfterPt],
            },
          ],
        };
      }
      case "blockquote": {
        const quoteContentWidthPt = Math.max(0, context.availableWidthPt
          - remToPoints(tokens.blockquotePaddingInlineRem)
          - cssPixelsToPoints(tokens.blockquoteBorderWidthPx));
        const quoteContext: BlockStyleContext = {
          color: tokens.blockquoteColor,
          italics: context.italics || tokens.blockquoteItalic,
          alignment: "left",
          availableWidthPt: quoteContentWidthPt,
        };
        const children = block.children.map((child) => convert(child, quoteContext));
        const lastChild = children.at(-1) as { margin?: number[] } | undefined;
        if (lastChild?.margin) lastChild.margin[3] = 0;
        return {
          table: { widths: ["*"], body: [[{ stack: children, color: quoteContext.color, italics: quoteContext.italics }]] },
          layout: blockquoteLayout,
          color: tokens.blockquoteColor,
          margin: [0, 0, 0, documentStyle.typography.paragraphSpacingPt],
        };
      }
      case "list": {
        // pdfmake renders list markers using the document's default font.
        // Text-only blocks already register their resolved runs explicitly;
        // code-only documents should not fetch a sans face just for defaultStyle.
        addFontUse(primaryFamily.family.id, "regular");
        const listContext = {
          ...context,
          alignment: "left" as const,
          // Leave room for pdfmake's marker and nested list indentation.
          availableWidthPt: Math.max(0, context.availableWidthPt - documentStyle.typography.baseFontSizePt * 2.5),
        };
        return {
          [block.ordered ? "ol" : "ul"]: block.items.map((item, index) => {
            const children = item.children.map((child) => convert(child, listContext));
            if (item.checked !== null) {
              const marker = textRuns(item.checked ? "[x] " : "[ ] ", { color: context.color, italics: context.italics });
              const first = children[0] as { text?: object[] } | undefined;
              if (first && Array.isArray(first.text)) first.text = [...marker, ...first.text];
              else children.unshift({ text: marker, alignment: "left" });
            }
            return {
              stack: children,
              ...(item.checked === null ? {} : { listType: "none" }),
              margin: [0, index === 0 ? 0 : remToPoints(tokens.listItemSpacingRem), 0, 0],
            };
          }),
          ...(block.ordered && block.start !== null ? { start: block.start } : {}),
          alignment: "left",
          margin: [0, 0, 0, remToPoints(tokens.listSpacingRem)],
        };
      }
      case "table": {
        const columnCount = Math.max(1, block.align.length);
        const tableBorderPt = cssPixelsToPoints(tokens.tableBorderWidthPx);
        const cellHorizontalPaddingPt = documentStyle.table.cellPaddingPt[1] * 2;
        const horizontalChromePt = columnCount * cellHorizontalPaddingPt + (columnCount + 1) * tableBorderPt;
        const cellContentWidthPt = (context.availableWidthPt - horizontalChromePt) / columnCount;
        if (cellContentWidthPt <= 0) {
          throw new NativePdfLayoutError(`A ${columnCount}-column table has no safe text width after its padding and borders are applied.`);
        }
        for (const row of [block.header, ...block.rows]) {
          for (const cell of row) {
            assertUnicodeTokensFit(inlineText(cell), cellContentWidthPt, documentStyle.table.fontSizePt, "table cell");
          }
        }
        const percentage = Math.floor((100 / columnCount) * 1_000_000) / 1_000_000;
        const widths = Array.from({ length: columnCount }, (_, index) =>
          `${index === columnCount - 1 ? Number((100 - percentage * (columnCount - 1)).toFixed(6)) : percentage}%`,
        );
        return {
          fontSize: documentStyle.table.fontSizePt,
          color: context.color ?? tokens.bodyColor,
          ...(context.italics ? { italics: true } : {}),
          table: {
            headerRows: 1,
            keepWithHeaderRows: 1,
            dontBreakRows: false,
            widths,
            body: [block.header, ...block.rows].map((row, rowIndex) => row.map((cell, index) => ({
              text: inline(cell, {
                ...(context.color ? { color: context.color } : {}),
                ...(context.italics ? { italics: true } : {}),
                ...(rowIndex === 0 ? { bold: true } : {}),
              }, cellContentWidthPt),
              alignment: block.align[index] ?? "left",
              verticalAlignment: "top",
              ...(rowIndex === 0 ? { fillColor: tokens.tableHeaderBackground } : {}),
            }))),
          },
          layout: tableLayout,
          margin: [0, 0, 0, documentStyle.typography.paragraphSpacingPt],
        };
      }
      case "code": {
        if (!block.value) addFontUse(DEFAULT_PDF_MONOSPACE_FAMILY, "regular");
        const codeText = block.value.replace(/\t/g, "    ");
        const codeContentWidthPt = context.availableWidthPt
          - documentStyle.code.paddingPt * 2
          - cssPixelsToPoints(tokens.codeBorderWidthPx) * 2;
        assertUnicodeTokensFit(codeText, codeContentWidthPt, documentStyle.code.fontSizePt, "code block");
        return {
          table: {
            widths: ["*"],
            dontBreakRows: false,
            body: [[{
              text: applySafeAsciiTokenWrapping(textRuns(codeText, { fontSize: documentStyle.code.fontSizePt, color: context.color, italics: context.italics }, true), codeContentWidthPt, documentStyle.code.fontSizePt),
              font: DEFAULT_PDF_MONOSPACE_FAMILY,
              fontSize: documentStyle.code.fontSizePt,
              lineHeight: documentStyle.code.lineHeight,
              alignment: "left",
              preserveLeadingSpaces: true,
              preserveTrailingSpaces: true,
            }]],
          },
          layout: codeLayout,
          margin: [0, 0, 0, documentStyle.typography.paragraphSpacingPt],
        };
      }
      case "mermaid":
        warn("Mermaid shown as source text");
        return { text: textRuns(`Mermaid diagram (source):\n${block.value}`), margin: [8, 4, 8, 4] };
      case "toc":
        warn("Table of contents is not generated");
        return { text: textRuns("[Table of contents unavailable]") };
      case "pageBreak":
        return { text: "", pageBreak: "after" };
      case "thematicBreak":
        return {
          canvas: [{
            type: "line",
            x1: 0,
            y1: ruleWidthPt,
            x2: context.availableWidthPt,
            y2: ruleWidthPt,
            lineWidth: ruleWidthPt,
            lineColor: tokens.ruleColor,
          }],
          margin: [0, documentStyle.rule.spacingPt, 0, documentStyle.rule.spacingPt],
        };
    }
  };

  if (settings.pageNumbers.enabled) warn("Page numbering is not generated by this export");
  const content = document.blocks.map((block) => convert(block, { availableWidthPt: documentStyle.page.contentWidthPt }));
  const hasMarkdownBlocks = document.blocks.length > 0;
  const hasContentPages = !settings.cover.enabled || hasMarkdownBlocks;
  const pageChrome = composePdfPageChrome(settings, documentStyle, textRuns, primaryFamily.family.id, hasContentPages);
  if (settings.cover.enabled) {
    if (hasMarkdownBlocks) {
      const lastCoverItem = pageChrome.coverContent.at(-1) as { pageBreak?: string } | undefined;
      if (lastCoverItem) lastCoverItem.pageBreak = "after";
    }
    content.unshift(...pageChrome.coverContent);
  }
  if (fontUsage.has(DEFAULT_PDF_MONOSPACE_FAMILY) && primaryFamily.family.id !== DEFAULT_PDF_MONOSPACE_FAMILY) {
    warn("Code uses the local Liberation Mono typeface; HTML preview and print keep their Cascadia Code/Consolas stack.", "approximation");
  }
  finishDiagnostics();

  const fontDescriptors: Record<string, { normal: string; bold: string; italics: string; bolditalics: string }> = {};
  const assetsByPath = new Map<string, PdfFontAsset>();
  for (const [familyId, variants] of fontUsage) {
    const family = PDF_FONT_REGISTRY[familyId as PdfFontFamilyId];
    if (!family) throw new Error(`Resolved unknown native PDF family: ${familyId}`);
    const used = [...variants];
    const defaultAsset = family.variants.regular && variants.has("regular")
      ? family.variants.regular
      : family.variants[used[0]];
    const descriptor = {
      normal: defaultAsset.fileName,
      bold: defaultAsset.fileName,
      italics: defaultAsset.fileName,
      bolditalics: defaultAsset.fileName,
    };
    const keys: Record<PdfFontVariant, keyof typeof descriptor> = {
      regular: "normal", bold: "bold", italic: "italics", boldItalic: "bolditalics",
    };
    for (const variant of variants) {
      const asset = family.variants[variant];
      descriptor[keys[variant]] = asset.fileName;
      assetsByPath.set(asset.path, asset);
    }
    fontDescriptors[family.id] = descriptor;
  }

  return {
    definition: {
      pageSize: documentStyle.page.pageSize,
      pageOrientation: documentStyle.page.orientation,
      pageMargins: documentStyle.page.marginsPt,
      defaultStyle: {
        font: primaryFamily.family.id,
        fontSize: settings.typography.fontSize,
        lineHeight: settings.typography.lineHeight,
        color: tokens.bodyColor,
      },
      content,
      ...(pageChrome.header ? { header: pageChrome.header } : {}),
      ...(pageChrome.footer ? { footer: pageChrome.footer } : {}),
    },
    diagnostics,
    fontPlan: {
      assets: [...assetsByPath.values()],
      fonts: fontDescriptors,
    },
  };
}
