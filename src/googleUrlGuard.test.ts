import { describe, expect, it } from "vitest";
import { isSafeHttpUrl, isTrustedGoogleMediaUrl } from "./googleUrlGuard";

describe("isSafeHttpUrl", () => {
  it("accepts web URLs", () => {
    expect(isSafeHttpUrl("https://drive.google.com/file/d/abc/view")).toBe(true);
    expect(isSafeHttpUrl("http://example.com")).toBe(true);
  });
  it("rejects non-web schemes and junk", () => {
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeHttpUrl("obsidian://open?vault=x")).toBe(false);
    expect(isSafeHttpUrl("")).toBe(false);
    expect(isSafeHttpUrl("not a url")).toBe(false);
  });
});

describe("isTrustedGoogleMediaUrl", () => {
  it("accepts Drive thumbnail hosts", () => {
    expect(isTrustedGoogleMediaUrl("https://lh3.googleusercontent.com/drive-storage/abc=s220")).toBe(true);
    expect(isTrustedGoogleMediaUrl("https://lh5.googleusercontent.com/x")).toBe(true);
    expect(isTrustedGoogleMediaUrl("https://www.googleapis.com/drive/v3/files/x?alt=media")).toBe(true);
    expect(isTrustedGoogleMediaUrl("https://content.googleapis.com/drive/v3/files/x")).toBe(true);
    expect(isTrustedGoogleMediaUrl("https://docs.google.com/a/example.com/thumbnail?id=x")).toBe(true);
    expect(isTrustedGoogleMediaUrl("https://drive.google.com/thumbnail?id=x")).toBe(true);
  });

  it("rejects non-Google hosts (the frontmatter token-exfiltration path)", () => {
    expect(isTrustedGoogleMediaUrl("https://evil.example/t.png")).toBe(false);
    expect(isTrustedGoogleMediaUrl("https://googleusercontent.com.evil.example/t.png")).toBe(false);
    expect(isTrustedGoogleMediaUrl("https://evilgoogleusercontent.com/t.png")).toBe(false);
    expect(isTrustedGoogleMediaUrl("https://googleapis.com.evil.example/x")).toBe(false);
  });

  it("rejects the bare parent domain and non-https schemes", () => {
    expect(isTrustedGoogleMediaUrl("https://googleusercontent.com/x")).toBe(false);
    expect(isTrustedGoogleMediaUrl("http://lh3.googleusercontent.com/x")).toBe(false);
    expect(isTrustedGoogleMediaUrl("file:///etc/passwd")).toBe(false);
    expect(isTrustedGoogleMediaUrl("javascript:alert(1)")).toBe(false);
    expect(isTrustedGoogleMediaUrl("not a url")).toBe(false);
  });
});
