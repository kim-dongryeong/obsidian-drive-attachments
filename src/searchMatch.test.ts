import { describe, expect, it } from "vitest";
import { matchesAllSearchTokens, normalizePathSearchText, tokenizePathSearchQuery } from "./searchMatch";

describe("tokenizePathSearchQuery", () => {
  it("splits on whitespace and strips separators", () => {
    expect(tokenizePathSearchQuery(".jpg mount")).toEqual(["jpg", "mount"]);
  });

  it("drops tokens that are pure separators", () => {
    expect(tokenizePathSearchQuery(". - _")).toEqual([]);
  });
});

describe("matchesAllSearchTokens", () => {
  it("matches tokens order-independently across separators", () => {
    const tokens = tokenizePathSearchQuery(".jpg mount");
    expect(matchesAllSearchTokens(tokens, "mount-fuji-shot.JPG")).toBe(true);
  });

  it("requires every token to match", () => {
    const tokens = tokenizePathSearchQuery(".jpg mount");
    expect(matchesAllSearchTokens(tokens, "mount-fuji-shot.png")).toBe(false);
  });

  it("normalizes NFC/NFD so decomposed Hangul still matches", () => {
    expect(matchesAllSearchTokens(tokenizePathSearchQuery("굿모닝"), "굿모닝".normalize("NFD"))).toBe(true);
  });
});

describe("normalizePathSearchText", () => {
  it("lowercases and removes non-alphanumerics", () => {
    expect(normalizePathSearchText("Mount-Fuji_Shot.JPG")).toBe("mountfujishotjpg");
  });
});

describe("prepared haystacks", () => {
  it("buildSearchHaystack folds name and path with the same recipe as live matching", async () => {
    const { buildSearchHaystack, matchesAllSearchTokensPrepared, tokenizePathSearchQuery, matchesAllSearchTokens } = await import("./searchMatch");
    const name = "monthly-lease-contract-Kevin.pdf";
    const path = "My Drive/KCH/받았음".normalize("NFD");
    const haystack = buildSearchHaystack(name, path);
    const tokens = tokenizePathSearchQuery("받았음 lease pdf");
    expect(matchesAllSearchTokensPrepared(tokens, haystack)).toBe(true);
    // Same verdict as the unprepared matcher on the same text.
    expect(matchesAllSearchTokens(tokens, `${name} ${path}`)).toBe(true);
    expect(matchesAllSearchTokensPrepared(tokenizePathSearchQuery("없는토큰"), haystack)).toBe(false);
  });

  it("buildSearchHaystack without a path matches name-only", async () => {
    const { buildSearchHaystack, matchesAllSearchTokensPrepared, tokenizePathSearchQuery } = await import("./searchMatch");
    const haystack = buildSearchHaystack("Mount-Fuji_Shot.JPG");
    expect(matchesAllSearchTokensPrepared(tokenizePathSearchQuery(".jpg mount"), haystack)).toBe(true);
  });
});
