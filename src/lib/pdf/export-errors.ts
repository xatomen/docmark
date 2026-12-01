export type NativePdfExportFailureCategory = "geometry" | "cover" | "decoration" | "font" | "layout" | "renderer";

const USER_MESSAGES: Record<NativePdfExportFailureCategory, string> = {
  geometry: "The selected page size and margins leave too little printable area. Adjust them and try again.",
  cover: "The cover text cannot fit safely on one page. Shorten its fields or choose a larger page layout.",
  decoration: "The header or footer text does not fit its safe area. Shorten it or increase the corresponding margin.",
  font: "A required local PDF font could not be loaded or verified. Check the local font files and retry.",
  layout: "Some document content cannot fit safely in the selected page layout. Adjust the margins or shorten unbreakable text and try again.",
  renderer: "The PDF could not be generated. Your document was not downloaded. Try again or use Export PDF.",
};

export class NativePdfLayoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NativePdfLayoutError";
  }
}

/** Public, actionable error while keeping the underlying failure available as `cause`. */
export class NativePdfExportError extends Error {
  readonly category: NativePdfExportFailureCategory;

  constructor(category: NativePdfExportFailureCategory, cause: unknown) {
    super(USER_MESSAGES[category], { cause });
    this.name = "NativePdfExportError";
    this.category = category;
  }
}

export function classifyNativePdfLayoutError(error: unknown): NativePdfExportError {
  const detail = error instanceof Error ? error.message : "";
  const category: NativePdfExportFailureCategory = error instanceof NativePdfLayoutError
    ? "layout"
    : /header|footer|unbreakable Unicode token (?:exceeds|wider than).*?(?:header|footer)|The (?:header|footer) contains an unbreakable/iu.test(detail)
    ? "decoration"
    : /cover content is too long|cover contains an unbreakable Unicode token/iu.test(detail)
      ? "cover"
      : /table cell|code block|no safe text width|unbreakable Unicode token wider than its safe text area/iu.test(detail)
        ? "layout"
      : /Invalid native PDF (?:content geometry|page size)|margin|printable width|usable page area/iu.test(detail)
        ? "geometry"
        : /font|sha-?256|true.?type/iu.test(detail)
          ? "font"
          : "renderer";
  return new NativePdfExportError(category, error);
}

export function getNativePdfUserFacingMessage(error: unknown): string {
  return error instanceof NativePdfExportError
    ? error.message
    : USER_MESSAGES.renderer;
}
