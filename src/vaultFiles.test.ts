import { describe, expect, it } from "vitest";
import { FileReference, fitPreview, NameIndex, previewLines, replaceReferences, restoreReferences } from "./vaultFiles";

const drive = { id: "ID", name: "photo.png", url: "https://drive.google.com/file/d/ID/view" };

function references(text: string): FileReference[] {
  return [...text.matchAll(/!?\[\[[^\]]*photo\.png[^\]]*\]\]/g)].map((match) => ({
    kind: match[0].startsWith("!") ? "embed" as const : "link" as const,
    original: match[0],
    label: /\|(.*)\]\]/.exec(match[0])?.[1] ?? null,
    start: match.index,
    end: match.index + match[0].length,
  }));
}
const move = (text: string) => replaceReferences(text, references(text), drive).text;
const block = (width = 480) => `\`\`\`gdab-preview\nID\nwidth: ${width}\n\`\`\``.replace("gdab-preview", previewLines("ID")[0].slice(3));

describe("replaceReferences", () => {
  it("puts a preview where the picture was, keeping its width", () => {
    expect(move("a\n![[photo.png]]\nb")).toBe(`a\n${block()}\nb`);
    expect(move("![[photo.png|300]]")).toBe(block(300));
    expect(move("![[photo.png|300x200]]")).toBe(block(300));
  });

  it("gives a picture inside a sentence its own lines", () => {
    expect(move("see ![[photo.png]] here")).toBe(`see \n${block()}\n here`);
  });

  it("keeps a preview inside its callout and list", () => {
    const inside = (prefix: string) => block().split("\n").join(`\n${prefix}`);
    expect(move("> [!note]\n> ![[photo.png]]\n> more")).toBe(`> [!note]\n> ${inside("> ")}\n> more`);
    expect(move("- ![[photo.png]]\n- b")).toBe(`- ${inside("  ")}\n- b`);
    expect(move("  - text ![[photo.png]]")).toBe(`  - text \n    ${inside("    ")}`);
    expect(move("> - ![[photo.png]]")).toBe(`> - ${inside(">   ")}`);
  });

  it("turns links into links to Drive", () => {
    expect(move("[[photo.png]] and [[photo.png|my [x]]")).toContain(`[photo.png](${drive.url}) and `);
    expect(move("[[photo.png|the map]]")).toBe(`[the map](${drive.url})`);
  });

  it("refuses to touch a note that changed", () => {
    const refs = references("![[photo.png]]");
    expect(() => replaceReferences("x ![[photo.png]]", refs, drive)).toThrow();
  });

  it("can be undone exactly", () => {
    for (const text of [
      "a ![[photo.png]] b ![[photo.png|200]] c [[photo.png]]\n![[photo.png]]",
      "> - ![[photo.png]]\n> - ![[photo.png]] ![[photo.png]]",
      "![[photo.png]]",
    ]) {
      const moved = replaceReferences(text, references(text), drive);
      expect(restoreReferences(moved.text, moved.changes)).toBe(text);
      expect(restoreReferences(`new line\n${moved.text}\nend`, moved.changes)).toBe(`new line\n${text}\nend`);
    }
    expect(restoreReferences("something else", [{ original: "a", replacement: "b" }])).toBeNull();
  });

  it("fits a preview at the very start and end of a text", () => {
    expect(fitPreview("x", 0, 1, ["1", "2"])).toBe("1\n2");
  });
});

describe("NameIndex", () => {
  const names = new NameIndex(["photo.png", "내 사진.JPG", "a (1).pdf"]);
  it("finds names in canvases, HTML and properties", () => {
    expect([...names.mentionedIn('{"file":"img/photo.png"}')]).toEqual(["photo.png"]);
    expect([...names.mentionedIn('<img src="PHOTO.png">')]).toEqual(["photo.png"]);
    expect([...names.mentionedIn("cover: a (1).pdf")]).toEqual(["a (1).pdf"]);
  });
  it("reads encoded and decomposed names", () => {
    expect(names.mentionedIn("![](%EB%82%B4%20%EC%82%AC%EC%A7%84.jpg)").size).toBe(1);
    expect(names.mentionedIn("내 사진.jpg".normalize("NFD")).size).toBe(1);
    expect(names.mentionedIn("100% photo.png").size).toBe(1);
  });
  it("ignores longer names and links that already go to Drive", () => {
    expect(names.mentionedIn("myphoto.png photo.pngx.").has("photo.png")).toBe(true);
    expect(names.mentionedIn("myphoto.png").size).toBe(0);
    expect(names.mentionedIn(`[photo.png](${drive.url})`).size).toBe(0);
    expect(names.mentionedIn("[photo.png](photo.png)").size).toBe(1);
  });
});
