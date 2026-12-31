import { requestUrl, type RequestUrlResponse } from "obsidian";
import type { DriveAuthService } from "./driveAuthService";
import { DRIVE_FOLDER_MIME_TYPE } from "./driveTypes";

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";

export interface DriveFolderHit {
  id: string;
  name: string;
}

export interface DriveItemLocation {
  id: string;
  name: string;
  parents: string[];
  trashed: boolean;
}

// The Drive calls folder routing needs, behind an interface so the logic can be tested without network.
export interface DriveFolderApi {
  findChildFolders(name: string, parentId: string): Promise<DriveFolderHit[]>;
  // null = the item is gone or not visible to this plugin; any other failure throws.
  getLocation(id: string): Promise<DriveItemLocation | null>;
  createFolder(name: string, parentId: string): Promise<string>;
}

export class DriveFolderApiClient implements DriveFolderApi {
  constructor(
    private readonly auth: DriveAuthService,
    private readonly create: (name: string, parentId: string) => Promise<string>,
  ) {}

  createFolder(name: string, parentId: string): Promise<string> {
    return this.create(name, parentId);
  }

  async findChildFolders(name: string, parentId: string): Promise<DriveFolderHit[]> {
    const url = new URL(DRIVE_FILES_URL);
    // Folders made on a Mac can carry decomposed (NFD) Korean/accented names; ask for both spellings.
    const names = Array.from(new Set([name.normalize("NFC"), name.normalize("NFD")]))
      .map((variant) => `name = '${escapeQuery(variant)}'`)
      .join(" or ");
    url.searchParams.set(
      "q",
      `'${escapeQuery(parentId)}' in parents and mimeType = '${DRIVE_FOLDER_MIME_TYPE}' and trashed = false and (${names})`,
    );
    url.searchParams.set("fields", "files(id,name)");
    url.searchParams.set("orderBy", "createdTime");
    url.searchParams.set("supportsAllDrives", "true");
    url.searchParams.set("includeItemsFromAllDrives", "true");
    const response = await this.get(url);
    assertOk(response);
    const files = (JSON.parse(response.text) as { files?: Array<Partial<DriveFolderHit>> }).files ?? [];
    return files.filter((file): file is DriveFolderHit => typeof file.id === "string" && typeof file.name === "string");
  }

  async getLocation(id: string): Promise<DriveItemLocation | null> {
    const url = new URL(`${DRIVE_FILES_URL}/${encodeURIComponent(id)}`);
    url.searchParams.set("fields", "id,name,parents,trashed");
    url.searchParams.set("supportsAllDrives", "true");
    const response = await this.get(url);
    if (response.status === 404) {
      return null;
    }
    assertOk(response);
    const parsed = JSON.parse(response.text) as Partial<DriveItemLocation>;
    return {
      id: parsed.id ?? id,
      name: parsed.name ?? "",
      parents: parsed.parents ?? [],
      trashed: parsed.trashed === true,
    };
  }

  private async get(url: URL): Promise<RequestUrlResponse> {
    const accessToken = await this.auth.getAccessToken();
    return requestUrl({
      url: url.toString(),
      headers: { Authorization: `Bearer ${accessToken}` },
      throw: false,
    });
  }
}

// Finds or creates nested folders. Calls run one at a time: two parallel uploads that both need a new
// "PDF" folder must not each create one (Drive allows same-named siblings).
export class DriveFolderService {
  private readonly known = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly api: DriveFolderApi) {}

  getLocation(id: string): Promise<DriveItemLocation | null> {
    return this.api.getLocation(id);
  }

  ensurePath(baseFolderId: string, segments: string[]): Promise<string> {
    const run = this.queue.then(() => this.ensurePathNow(baseFolderId, segments));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async ensurePathNow(baseFolderId: string, segments: string[]): Promise<string> {
    // "root" is an alias; files report the real id as their parent, so resolve it for later comparison.
    let parentId = baseFolderId === "root" ? (await this.api.getLocation("root"))?.id ?? "root" : baseFolderId;
    for (const name of segments) {
      parentId = await this.ensureChild(parentId, name);
    }
    return parentId;
  }

  private async ensureChild(parentId: string, name: string): Promise<string> {
    const key = `${parentId}/${name}`;
    const knownId = this.known.get(key);
    if (knownId) {
      // Drive's folder listing lags behind creation, so check a remembered folder directly by id. It
      // may since have been trashed, renamed or moved; then fall through to a fresh lookup.
      const folder = await this.api.getLocation(knownId);
      if (
        folder &&
        !folder.trashed &&
        folder.name.normalize("NFC") === name &&
        (parentId === "root" || folder.parents.includes(parentId))
      ) {
        return knownId;
      }
      this.known.delete(key);
    }
    // Drive's `name =` ignores case; "pdf" and "PDF" are different folders to the user.
    const existing = (await this.api.findChildFolders(name, parentId)).find(
      (folder) => folder.name.normalize("NFC") === name,
    );
    const id = existing?.id ?? (await this.api.createFolder(name, parentId));
    this.known.set(key, id);
    return id;
  }
}

function assertOk(response: RequestUrlResponse): void {
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`Google Drive folder lookup failed with HTTP ${response.status}.`);
  }
}

function escapeQuery(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}
