import type { SemanticDocument } from "@/lib/document-model";
import { buildPdfDefinition, type ExportDiagnostic } from "./adapter";
import { classifyNativePdfLayoutError, NativePdfExportError } from "./export-errors";
import { fontBytesToBase64, loadPdfFontAssets } from "./fonts/load-fonts";

export type NativePdfResult = { blob: Blob; diagnostics: ExportDiagnostic[] };

/** Generate a PDF on demand in the user's browser. */
export async function generateNativePdf(document: SemanticDocument): Promise<NativePdfResult> {
  if (typeof window === "undefined") throw new NativePdfExportError("renderer", new Error("Native PDF generation requires a browser"));
  let built: ReturnType<typeof buildPdfDefinition>;
  try {
    built = buildPdfDefinition(document);
  } catch (error) {
    throw classifyNativePdfLayoutError(error);
  }

  let pdfMake: typeof import("pdfmake/build/pdfmake").default;
  try {
    ({ default: pdfMake } = await import("pdfmake/build/pdfmake"));
  } catch (error) {
    throw new NativePdfExportError("renderer", error);
  }

  let fontAssets: Map<string, Uint8Array>;
  try {
    fontAssets = await loadPdfFontAssets(built.fontPlan.assets);
  } catch (error) {
    throw new NativePdfExportError("font", error);
  }

  try {
    const vfs: Record<string, string> = {};
    for (const asset of built.fontPlan.assets) {
      const bytes = fontAssets.get(asset.path);
      if (!bytes) throw new NativePdfExportError("font", new Error(`Font loader did not return ${asset.fileName}`));
      vfs[asset.fileName] = fontBytesToBase64(bytes);
    }
    pdfMake.addVirtualFileSystem(vfs);
    pdfMake.addFonts(built.fontPlan.fonts);
    const blob = await pdfMake.createPdf(built.definition).getBlob();
    if (blob.type !== "application/pdf") throw new Error("Unexpected PDF MIME type");
    return { blob, diagnostics: built.diagnostics };
  } catch (error) {
    if (error instanceof NativePdfExportError) throw error;
    throw new NativePdfExportError("renderer", error);
  }
}
