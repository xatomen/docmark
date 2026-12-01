import { describe, expect, it } from "vitest";
import { classifyNativePdfLayoutError, getNativePdfUserFacingMessage, NativePdfExportError } from "@/lib/pdf/export-errors";

describe("native PDF export errors", () => {
  it.each([
    ["Invalid native PDF content geometry: printable width must be 20 mm", "geometry"],
    ["Invalid native PDF page size or orientation.", "geometry"],
    ["Cover content is too long to fit safely within the selected page size", "cover"],
    ["The cover contains an unbreakable Unicode token wider than its safe text area.", "cover"],
    ["The header cannot be placed safely with a margin below 10 mm", "decoration"],
    ["The footer text needs about 40 pt but its safe area is too small.", "decoration"],
    ["The footer contains an unbreakable Unicode token wider than its safe text area.", "decoration"],
    ["The table cell contains an unbreakable Unicode token wider than its safe text area.", "layout"],
    ["The code block contains an unbreakable Unicode token wider than its safe text area.", "layout"],
    ["PDF font integrity check failed: LiberationSans-Regular.ttf", "font"],
    ["Unexpected pdfmake renderer state", "renderer"],
  ] as const)("classifies %s without exposing implementation detail", (internalMessage, expectedCategory) => {
    const internalFailure = new Error(internalMessage);
    const classified = classifyNativePdfLayoutError(internalFailure);

    expect(classified).toBeInstanceOf(NativePdfExportError);
    expect(classified.category).toBe(expectedCategory);
    expect(classified.cause).toBe(internalFailure);
    expect(classified.message).not.toContain(internalMessage);
    expect(getNativePdfUserFacingMessage(classified)).toBe(classified.message);
  });

  it("hides unknown internal exceptions behind a safe retry instruction", () => {
    expect(getNativePdfUserFacingMessage(new Error("internal stack with document-sensitive details")))
      .toBe("The PDF could not be generated. Your document was not downloaded. Try again or use Export PDF.");
  });
});
