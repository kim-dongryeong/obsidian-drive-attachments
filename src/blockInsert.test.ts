import { describe, expect, it } from "vitest";
import { fitBlock } from "./blockInsert";

const BLOCK = "```drive-attachments-preview\nid\n```";

describe("fitBlock", () => {
  it("leaves links where they are", () => {
    expect(fitBlock("See ", " for more", "[a](b)")).toEqual({ text: "[a](b)", cursor: 6 });
  });

  it("puts a block dropped at the end of a sentence on its own line", () => {
    const { text, cursor } = fitBlock("Two nights.", "", BLOCK);
    expect(text).toBe(`\n${BLOCK}\n`);
    expect(cursor).toBe(text.length);
  });

  it("splits a line when dropped in the middle of it", () => {
    expect(fitBlock("Two ", "nights.", BLOCK).text).toBe(`\n${BLOCK}\n`);
  });

  it("adds nothing on an empty line, and sends the cursor to the next one", () => {
    const { text, cursor } = fitBlock("Text\n", "\nMore", BLOCK);
    expect(text).toBe(BLOCK);
    expect(cursor).toBe(BLOCK.length + 1);
  });
});
