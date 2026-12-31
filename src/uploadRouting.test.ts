import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriveFolderService, type DriveFolderApi } from "./driveFolderService";
import { getUploadTemplateProblem, readTemplateInputs, resolveUploadFolderSegments } from "./uploadFolderTemplate";
import { UploadRoutingService, type RoutedUpload } from "./uploadRoutingService";

const NOTE = "Video Ads/E-Com/Golli Ads.md";
const resolve = (template: string, extra: Partial<Parameters<typeof resolveUploadFolderSegments>[1]> = {}) =>
  resolveUploadFolderSegments(template, { notePath: NOTE, fileName: "ad from golli.png", ...extra });

describe("upload folder template", () => {
  it("resolves the examples from issue #1", () => {
    expect(resolve("{{folderpath}}")).toEqual(["Video Ads", "E-Com"]);
    expect(resolve("{{rootfolder}}")).toEqual(["Video Ads"]);
    expect(resolve("{{filetype}}")).toEqual(["PNG"]);
    expect(resolve("Obsidian/{{ FolderPath }}/{{notename}}")).toEqual(["Obsidian", "Video Ads", "E-Com", "Golli Ads"]);
  });

  it("drops empty and dot segments", () => {
    expect(resolve("{{folderpath}}/{{filetype}}", { notePath: "Root note.md" })).toEqual(["PNG"]);
    expect(resolve("../{{property:status}}/./x")).toEqual(["x"]);
    expect(resolve("{{property:status}}", { frontmatter: { status: ".." } })).toEqual([]);
  });

  it("falls back to the mime type, then Other, when there is no extension", () => {
    expect(resolve("{{filetype}}", { fileName: "scan", mimeType: "application/pdf" })).toEqual(["PDF"]);
    expect(resolve("{{filetype}}", { fileName: "scan", mimeType: "application/octet-stream" })).toEqual(["Other"]);
  });

  it("reads properties: any case, lists, wikilinks, slashes, NFD Korean", () => {
    const status = (value: unknown) => resolve("{{property:status}}", { frontmatter: { Status: value } });
    expect(status("Studying")).toEqual(["Studying"]);
    expect(status(["", "A", "B"])).toEqual(["A"]);
    expect(status("[[Areas/Work]]")).toEqual(["Work"]);
    expect(status("[[Areas/Work|Job]]")).toEqual(["Job"]);
    expect(status("R/D")).toEqual(["R-D"]);
    expect(status("한글".normalize("NFD"))).toEqual(["한글".normalize("NFC")]);
    expect(status(null)).toEqual([]);
  });

  it("reports unknown placeholders and broken braces", () => {
    expect(getUploadTemplateProblem("{{folderpath}}/{{property:my key}}")).toBeNull();
    expect(getUploadTemplateProblem("{{folder}}")).toContain("{{folder}}");
    expect(getUploadTemplateProblem("{{property:}}")).toContain("Unknown");
    expect(getUploadTemplateProblem("{{filetype}")).toContain("braces");
  });

  it("marks a half-filled property set incomplete", () => {
    expect(readTemplateInputs("{{property:a}}/{{property:b}}", NOTE, { a: "x" }).complete).toBe(false);
    expect(readTemplateInputs("{{property:a}}", NOTE, { a: 0 }).complete).toBe(true);
  });
});

// In-memory Drive. `listed` lags behind creation, like Drive's real folder listing.
class FakeDrive implements DriveFolderApi {
  items = new Map<string, { id: string; name: string; parents: string[]; trashed: boolean }>();
  listed = new Set<string>();
  created: string[] = [];
  private next = 1;

  constructor() {
    this.add("root-id", "My Drive", []);
    this.add("base", "Uploads", ["root-id"]);
  }
  add(id: string, name: string, parents: string[]) {
    this.items.set(id, { id, name, parents, trashed: false });
    this.listed.add(id);
  }
  async findChildFolders(name: string, parentId: string) {
    return [...this.items.values()].filter(
      (item) => this.listed.has(item.id) && !item.trashed && item.parents.includes(parentId) &&
        item.name.normalize("NFC").toLowerCase() === name.toLowerCase(),
    );
  }
  async getLocation(id: string) {
    return this.items.get(id === "root" ? "root-id" : id) ?? null;
  }
  async createFolder(name: string, parentId: string) {
    const id = `new-${this.next++}`;
    this.items.set(id, { id, name, parents: [parentId], trashed: false });
    this.created.push(name);
    return id;
  }
}

describe("DriveFolderService", () => {
  it("creates each folder once for parallel uploads, despite listing lag", async () => {
    const drive = new FakeDrive();
    const folders = new DriveFolderService(drive);
    const ids = await Promise.all([folders.ensurePath("base", ["A", "PDF"]), folders.ensurePath("base", ["A", "PDF"])]);
    expect(ids[0]).toBe(ids[1]);
    expect(drive.created).toEqual(["A", "PDF"]);
  });

  it("reuses an existing folder, matching NFD names but not different case", async () => {
    const drive = new FakeDrive();
    drive.add("ko", "광고".normalize("NFD"), ["base"]);
    drive.add("lower", "pdf", ["base"]);
    const folders = new DriveFolderService(drive);
    expect(await folders.ensurePath("base", ["광고".normalize("NFC")])).toBe("ko");
    expect(await folders.ensurePath("base", ["PDF"])).not.toBe("lower");
  });

  it("does not reuse a remembered folder that was trashed", async () => {
    const drive = new FakeDrive();
    const folders = new DriveFolderService(drive);
    const first = await folders.ensurePath("base", ["A"]);
    drive.items.get(first)!.trashed = true;
    expect(await folders.ensurePath("base", ["A"])).not.toBe(first);
  });

  it("resolves the My Drive alias to its real id", async () => {
    expect(await new DriveFolderService(new FakeDrive()).ensurePath("root", [])).toBe("root-id");
  });

  it("keeps working after one failed call", async () => {
    const drive = new FakeDrive();
    const folders = new DriveFolderService(drive);
    vi.spyOn(drive, "findChildFolders").mockRejectedValueOnce(new Error("offline"));
    await expect(folders.ensurePath("base", ["A"])).rejects.toThrow("offline");
    await expect(folders.ensurePath("base", ["A"])).resolves.toBeTruthy();
  });
});

describe("UploadRoutingService", () => {
  beforeEach(() => {
    vi.stubGlobal("window", globalThis);
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function setUp(template = "{{property:status}}") {
    const drive = new FakeDrive();
    const settings = {
      uploadFolderTemplate: template,
      moveUploadsWithNote: true,
      defaultUploadFolderId: "base",
      routedUploads: {} as Record<string, RoutedUpload>,
    };
    const notes: Record<string, Record<string, unknown> | null> = { [NOTE]: { status: "Studying" } };
    const messages: string[] = [];
    const moveFile = vi.fn(async (id: string, add: string, _remove: string) => {
      drive.items.get(id)!.parents = [add];
    });
    const onDriveChanged = vi.fn();
    const service = new UploadRoutingService({
      folders: new DriveFolderService(drive),
      moveFile,
      getSettings: () => settings,
      saveSettings: async () => undefined,
      getFrontmatter: (path) => notes[path],
      isConnected: () => true,
      notify: (message) => messages.push(message),
      onDriveChanged,
    });
    const upload = async (id = "file") => {
      const route = await service.route("base", NOTE, "ad.png", "image/png");
      drive.add(id, "ad.png", [route.folderId]);
      await service.remember(id, route, false);
      return route;
    };
    const folderOf = (id = "file") => drive.items.get(drive.items.get(id)!.parents[0])!.name;
    const settle = () => vi.advanceTimersByTimeAsync(6000);
    return { onDriveChanged, drive, settings, notes, messages, moveFile, service, upload, folderOf, settle };
  }

  it("tells an open Drive panel about an upload and about a move", async () => {
    const { service, notes, upload, settle, onDriveChanged } = setUp();
    await upload();
    expect(onDriveChanged).toHaveBeenCalledTimes(1);
    notes[NOTE] = { status: "Done" };
    service.noteChanged(NOTE);
    await settle();
    expect(onDriveChanged).toHaveBeenCalledTimes(2);
  });

  it("moves the file when the property changes (issue #3)", async () => {
    const t = setUp();
    await t.upload();
    expect(t.folderOf()).toBe("Studying");
    t.notes[NOTE] = { status: "Annotated" };
    t.service.noteChanged(NOTE);
    await t.settle();
    expect(t.folderOf()).toBe("Annotated");
    expect(t.messages).toEqual(["Moved ad.png to “Annotated” in Drive."]);
  });

  it("creates no folder for half-typed values", async () => {
    const t = setUp();
    await t.upload();
    for (const status of ["An", "Anno", "Annotated"]) {
      t.notes[NOTE] = { status };
      t.service.noteChanged(NOTE);
      await vi.advanceTimersByTimeAsync(1000);
    }
    await t.settle();
    expect(t.drive.created).toEqual(["Studying", "Annotated"]);
  });

  it("does nothing when off, when the property is empty, or when nothing relevant changed", async () => {
    const t = setUp();
    await t.upload();
    t.notes[NOTE] = { status: "Studying", other: 1 };
    t.service.noteChanged(NOTE);
    await t.settle();
    t.notes[NOTE] = { status: "" };
    t.service.noteChanged(NOTE);
    await t.settle();
    t.settings.moveUploadsWithNote = false;
    t.notes[NOTE] = { status: "Annotated" };
    t.service.noteChanged(NOTE);
    await t.settle();
    expect(t.moveFile).not.toHaveBeenCalled();
  });

  it("leaves a hand-moved file alone from then on", async () => {
    const t = setUp();
    await t.upload();
    t.drive.items.get("file")!.parents = ["root-id"];
    t.notes[NOTE] = { status: "Annotated" };
    t.service.noteChanged(NOTE);
    await t.settle();
    expect(t.moveFile).not.toHaveBeenCalled();
    expect(t.settings.routedUploads).toEqual({});
  });

  it("does not reshuffle files after the template changes", async () => {
    const t = setUp();
    await t.upload();
    t.settings.uploadFolderTemplate = "{{property:status}}/{{filetype}}";
    t.notes[NOTE] = { status: "Annotated" };
    t.service.noteChanged(NOTE);
    await t.settle();
    expect(t.moveFile).not.toHaveBeenCalled();
  });

  it("follows note and folder renames, including one during a move", async () => {
    const t = setUp();
    await t.upload();
    await t.service.noteRenamed("Video Ads", "Ads");
    const renamed = "Ads/E-Com/Golli Ads.md";
    expect(t.settings.routedUploads.file.notePath).toBe(renamed);
    t.notes[renamed] = { status: "Annotated" };
    t.moveFile.mockImplementationOnce(async (id, add) => {
      t.drive.items.get(id)!.parents = [add];
      await t.service.noteRenamed(renamed, "Moved.md");
    });
    t.service.noteChanged(renamed);
    await t.settle();
    expect(t.folderOf()).toBe("Annotated");
    expect(t.settings.routedUploads.file.notePath).toBe("Moved.md");
  });

  it("reports a failed move once, then retries later", async () => {
    const t = setUp();
    await t.upload();
    t.moveFile.mockRejectedValueOnce(new Error("offline"));
    t.notes[NOTE] = { status: "Annotated" };
    t.service.noteChanged(NOTE);
    await t.settle();
    t.service.noteChanged(NOTE);
    await t.settle();
    expect(t.messages).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
    t.service.noteChanged(NOTE);
    await t.settle();
    expect(t.folderOf()).toBe("Annotated");
  });

  it("uploads to the default folder when routing fails or the template is broken", async () => {
    const t = setUp();
    vi.spyOn(t.drive, "createFolder").mockRejectedValueOnce(new Error("403"));
    expect(await t.service.route("base", NOTE, "a.png", "image/png")).toEqual({ folderId: "base", record: null });
    t.settings.uploadFolderTemplate = "{{nope}}";
    expect(await t.service.route("base", NOTE, "a.png", "image/png")).toEqual({ folderId: "base", record: null });
    expect(t.messages).toHaveLength(2);
  });

  it("follows the note to another folder, with no property involved", async () => {
    const t = setUp("{{folderpath}}");
    t.notes[NOTE] = null;
    await t.upload();
    expect(t.folderOf()).toBe("E-Com");
    await t.service.noteRenamed(NOTE, "Archive/Golli Ads.md");
    await t.settle();
    expect(t.folderOf()).toBe("Archive");
    await t.service.noteRenamed("Archive/Golli Ads.md", "Golli Ads.md");
    await t.settle();
    expect(t.folderOf()).toBe("Uploads");
  });

  it("does not move for a rename that leaves the destination alone", async () => {
    const t = setUp("{{rootfolder}}");
    await t.upload();
    await t.service.noteRenamed(NOTE, "Video Ads/Other/New name.md");
    await t.settle();
    expect(t.moveFile).not.toHaveBeenCalled();
  });

  it("moves every note's files in one pass when a whole folder is renamed", async () => {
    const t = setUp("{{folderpath}}");
    await t.upload("one");
    await t.upload("two");
    t.settings.routedUploads = {
      ...t.settings.routedUploads,
      two: { ...t.settings.routedUploads.two, notePath: "Video Ads/E-Com/Second.md" },
    };
    await t.service.noteRenamed("Video Ads", "Ads");
    await t.settle();
    expect(t.moveFile).toHaveBeenCalledTimes(2);
    expect(t.messages).toEqual(["Moved 2 files to “Ads/E-Com” in Drive."]);
  });

  it("changes nothing when the feature is off, and keeps no records for file-type-only patterns", async () => {
    const off = setUp("");
    expect(await off.service.route("base", NOTE, "a.png", "image/png")).toEqual({ folderId: "base", record: null });
    const byType = setUp("{{filetype}}");
    await byType.upload();
    expect(byType.folderOf()).toBe("PNG");
    expect(byType.settings.routedUploads).toEqual({});
  });
});
