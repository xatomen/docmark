/** PDF uses 72 points per inch; CSS reference pixels use 96 per inch. */
export const PDF_POINTS_PER_INCH = 72;
export const CSS_PIXELS_PER_INCH = 96;
export const MILLIMETERS_PER_INCH = 25.4;

/** The preview root uses the browser's default computed 16px size. rem is root-relative, not document-font-relative. */
export const CSS_ROOT_FONT_SIZE_PX = 16;

export function mmToPoints(mm: number): number {
  return mm * PDF_POINTS_PER_INCH / MILLIMETERS_PER_INCH;
}

export function cssPixelsToPoints(px: number): number {
  return px * PDF_POINTS_PER_INCH / CSS_PIXELS_PER_INCH;
}

export function emToPoints(em: number, fontSizePt: number): number {
  return em * fontSizePt;
}

export function remToPoints(rem: number, rootFontSizePx = CSS_ROOT_FONT_SIZE_PX): number {
  return cssPixelsToPoints(rem * rootFontSizePx);
}
