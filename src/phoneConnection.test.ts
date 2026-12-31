import { describe, expect, it } from "vitest";
import { DRIVE_FILE_SCOPE, DRIVE_READONLY_SCOPE } from "./driveScopes";
import { decodeConnection, encodeConnection } from "./phoneConnection";

const connection = {
  clientId: "1-abc.apps.googleusercontent.com", clientSecret: "secret", refreshToken: "1//token-_x",
  scopes: [DRIVE_FILE_SCOPE, DRIVE_READONLY_SCOPE], email: "한글@example.com",
};

describe("phone connection", () => {
  it("survives the trip as a link or as its code alone", () => {
    const link = encodeConnection(connection);
    expect(decodeConnection(link)).toEqual(connection);
    expect(decodeConnection(` ${link}\n`)).toEqual(connection);
    expect(decodeConnection(link.split("connect=")[1])).toEqual(connection);
  });

  it("rejects anything else", () => {
    const link = encodeConnection(connection);
    for (const text of ["", "hello", "https://example.com/?connect=abc", link.slice(0, -20), "x".repeat(80)]) {
      expect(decodeConnection(text)).toBeNull();
    }
  });
});
