import { describe, expect, it, vi } from "vitest";
import { DriveAuthService } from "./driveAuthService";
import { DriveIndexService, type PersistedDriveIndexSnapshot } from "./driveIndexService";
import { DEFAULT_SETTINGS } from "./settings";

const SCOPE = "https://www.googleapis.com/auth/";
const authWith = (grantedScopes: string[], extra: Partial<typeof DEFAULT_SETTINGS> = {}) =>
  new DriveAuthService(() => ({ ...DEFAULT_SETTINGS, refreshToken: "t", grantedScopes, ...extra }), async () => undefined);
const requested = (auth: DriveAuthService) =>
  (auth as unknown as { getRequestedScopes(): string[] }).getRequestedScopes();

describe("access limited to plugin files (issue #2)", () => {
  it("allows search with drive.file only and reports the limit", () => {
    const auth = authWith([`${SCOPE}drive.file`]);
    expect(auth.hasDriveSearchScope).toBe(true);
    expect(auth.isLimitedToPluginFiles).toBe(true);
  });

  it("is not limited with read or full access, and allows no search without any grant", () => {
    expect(authWith([`${SCOPE}drive.file`, `${SCOPE}drive.readonly`]).isLimitedToPluginFiles).toBe(false);
    expect(authWith([`${SCOPE}drive.file`, `${SCOPE}drive`]).isLimitedToPluginFiles).toBe(false);
    expect(authWith([]).hasDriveSearchScope).toBe(false);
  });

  it("requests only drive.file when limited; the default is unchanged", () => {
    expect(requested(authWith([], { limitToPluginFiles: true }))).toEqual([`${SCOPE}drive.file`]);
    expect(requested(authWith([]))).toEqual([`${SCOPE}drive.file`, `${SCOPE}drive.readonly`]);
  });

  it("forgets the old index in memory and on disk when access changes", async () => {
    const file = { id: "secret", name: "secret.pdf", mimeType: "application/pdf", webViewLink: "https://drive.google.com/x" };
    let disk: PersistedDriveIndexSnapshot = {
      schemaVersion: 1, fetchedAt: "", startPageToken: "1", files: [file], folders: [],
    };
    const index = new DriveIndexService(authWith([]), () => 1, {
      load: async () => disk,
      save: async (snapshot) => { disk = snapshot; },
    });
    vi.spyOn(index, "syncChanges").mockImplementation(async () => index.getItems());
    expect(await index.ensureLoaded()).toHaveLength(1);
    await index.reset();
    expect(index.getItems()).toEqual([]);
    expect(disk.files).toEqual([]);
    expect(disk.startPageToken).toBeNull();
  });
});
