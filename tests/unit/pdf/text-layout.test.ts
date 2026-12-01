import { describe, expect, it } from "vitest";
import { applySafeAsciiTokenWrapping, assertUnicodeTokensFit } from "@/lib/pdf/text-layout";

describe("native PDF safe text wrapping", () => {
  it("marks only oversized printable ASCII tokens and preserves adjacent source text and whitespace", () => {
    const identifier = "long_identifier_".repeat(8);
    const runs = applySafeAsciiTokenWrapping([{ text: `Before ${identifier} after e\u0301` }], 90, 11) as {
      text: string;
      wordBreak?: string;
    }[];
    expect(runs.map(({ text }) => text).join("")).toBe(`Before ${identifier} after e\u0301`);
    expect(runs.filter(({ wordBreak }) => wordBreak === "break-all").map(({ text }) => text)).toEqual([identifier]);
    expect(runs.find(({ text }) => text === " after e\u0301")).not.toHaveProperty("wordBreak");
  });

  it("leaves hyphenated ASCII identifiers to pdfmake's legal hyphen break opportunities", () => {
    const identifier = "D4-COVER-ACADEMIC";
    expect(applySafeAsciiTokenWrapping([{ text: identifier, fontSize: 53 }], 300, 53))
      .toEqual([{ text: identifier, fontSize: 53 }]);
  });

  it("never applies break-all to decomposed Unicode graphemes", () => {
    const text = `id_${"x".repeat(60)} e\u0301 café`;
    const runs = applySafeAsciiTokenWrapping([{ text }], 100, 11) as { text: string; wordBreak?: string }[];
    expect(runs.map(({ text: value }) => value).join("")).toBe(text);
    expect(runs.filter(({ wordBreak }) => wordBreak === "break-all")).toEqual([
      expect.objectContaining({ text: `id_${"x".repeat(60)}` }),
    ]);
    expect(runs.some(({ text: value, wordBreak }) => value.includes("e\u0301") && wordBreak)).toBe(false);
  });

  it("accepts a Unicode grapheme token only when the conservative width fits", () => {
    expect(() => assertUnicodeTokensFit("e\u0301 café", 60, 11, "table cell")).not.toThrow();
    expect(() => assertUnicodeTokensFit("e\u0301".repeat(20), 60, 11, "table cell"))
      .toThrow(/unbreakable Unicode token wider/);
  });
});
