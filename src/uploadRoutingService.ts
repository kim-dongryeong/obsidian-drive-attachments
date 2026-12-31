import type { DriveFolderService } from "./driveFolderService";
import {
  getTemplateProperties,
  getUploadTemplateProblem,
  readTemplateProperties,
  resolveUploadFolderSegments,
} from "./uploadFolderTemplate";

// One file this plugin uploaded through a property-based template: what is needed to follow a later
// property change, and to recognise that someone moved the file by hand in the meantime.
export interface RoutedUpload {
  notePath: string;
  fileName: string;
  mimeType: string;
  template: string;
  baseFolderId: string;
  folderId: string;
  signature: string;
}

export interface UploadRoute {
  folderId: string;
  record: RoutedUpload | null;
}

interface RoutingSettings {
  uploadFolderTemplate: string;
  moveUploadsOnPropertyChange: boolean;
  defaultUploadFolderId: string;
  routedUploads: Record<string, RoutedUpload>;
}

export interface UploadRoutingDeps {
  folders: Pick<DriveFolderService, "ensurePath" | "getLocation">;
  moveFile: (fileId: string, addParentId: string, removeParentId: string) => Promise<void>;
  getSettings: () => RoutingSettings;
  saveSettings: () => Promise<void>;
  // undefined = the note is missing or not indexed yet; null = indexed, but it has no properties.
  getFrontmatter: (notePath: string) => Record<string, unknown> | null | undefined;
  isConnected: () => boolean;
  notify: (message: string) => void;
}

// Wait until typing has settled, so "Anno" on the way to "Annotated" never becomes a Drive folder.
const PROPERTY_SETTLE_MS = 5000;
const FAILED_MOVE_RETRY_MS = 10 * 60 * 1000;

export class UploadRoutingService {
  private readonly timers = new Map<string, number>();
  private readonly failures = new Map<string, { signature: string; at: number }>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly deps: UploadRoutingDeps) {}

  // Never throws: sorting is a convenience, so a routing problem falls back to the upload folder.
  async route(baseFolderId: string, notePath: string | null, fileName: string, mimeType: string): Promise<UploadRoute> {
    const template = this.deps.getSettings().uploadFolderTemplate.trim();
    if (!template || !notePath) {
      return { folderId: baseFolderId, record: null };
    }
    const problem = getUploadTemplateProblem(template);
    if (problem) {
      this.deps.notify(`${problem} ${fileName} goes to the default upload folder — fix “Organize uploads” in settings.`);
      return { folderId: baseFolderId, record: null };
    }
    const frontmatter = this.deps.getFrontmatter(notePath);
    const segments = resolveUploadFolderSegments(template, { notePath, fileName, mimeType, frontmatter });
    try {
      const folderId = await this.deps.folders.ensurePath(baseFolderId, segments);
      if (getTemplateProperties(template).length === 0) {
        return { folderId, record: null };
      }
      const { signature } = readTemplateProperties(template, frontmatter);
      return { folderId, record: { notePath, fileName, mimeType, template, baseFolderId, folderId, signature } };
    } catch (error) {
      console.warn("[Drive Attachments] Could not prepare the upload subfolder.", error);
      this.deps.notify(`Couldn't open or create “${segments.join("/")}” in Drive — ${fileName} goes to the default upload folder.`);
      return { folderId: baseFolderId, record: null };
    }
  }

  // Call after a successful upload. Never throws: the file is already in Drive, so failing to save this
  // bookkeeping must not look like a failed upload. A root-fallback upload is not where the route says, so skip it.
  async remember(driveId: string, route: UploadRoute, usedRootFallback: boolean): Promise<void> {
    if (!route.record || usedRootFallback) {
      return;
    }
    try {
      await this.updateRecords({ [driveId]: route.record });
    } catch (error) {
      console.warn("[Drive Attachments] Could not save where the upload was sorted.", error);
    }
    // The property may have changed while the upload was running.
    this.noteChanged(route.record.notePath);
  }

  noteChanged(notePath: string): void {
    if (!this.deps.getSettings().moveUploadsOnPropertyChange || !this.hasPendingMove(notePath)) {
      return;
    }
    window.clearTimeout(this.timers.get(notePath));
    this.timers.set(
      notePath,
      window.setTimeout(() => {
        this.timers.delete(notePath);
        this.queue = this.queue.then(() => this.syncNote(notePath)).catch((error) => {
          console.warn("[Drive Attachments] Property-based move failed.", error);
        });
      }, PROPERTY_SETTLE_MS),
    );
  }

  // Properties edited while Obsidian was closed (or synced from a phone) raise no change event here.
  checkAllNotes(): void {
    new Set(Object.values(this.deps.getSettings().routedUploads).map((record) => record.notePath)).forEach((path) =>
      this.noteChanged(path),
    );
  }

  // Works for a renamed note and for a renamed folder above it.
  async noteRenamed(oldPath: string, newPath: string): Promise<void> {
    const changes: Record<string, RoutedUpload> = {};
    for (const [id, record] of Object.entries(this.deps.getSettings().routedUploads)) {
      if (record.notePath === oldPath || record.notePath.startsWith(`${oldPath}/`)) {
        changes[id] = { ...record, notePath: newPath + record.notePath.slice(oldPath.length) };
      }
    }
    await this.updateRecords(changes);
  }

  async noteDeleted(path: string): Promise<void> {
    const changes: Record<string, null> = {};
    for (const [id, record] of Object.entries(this.deps.getSettings().routedUploads)) {
      if (record.notePath === path || record.notePath.startsWith(`${path}/`)) {
        changes[id] = null;
      }
    }
    await this.updateRecords(changes);
  }

  dispose(): void {
    this.timers.forEach((timer) => window.clearTimeout(timer));
    this.timers.clear();
  }

  // Exposed for tests; normal callers go through noteChanged().
  async syncNote(notePath: string): Promise<void> {
    const settings = this.deps.getSettings();
    if (!settings.moveUploadsOnPropertyChange || !this.deps.isConnected()) {
      return;
    }
    const changes: Record<string, RoutedUpload | null> = {};
    const moved: string[] = [];
    let destination = "";
    let failure: string | null = null;

    for (const [id, record] of this.pendingRecords(notePath)) {
      const frontmatter = this.deps.getFrontmatter(notePath);
      const { signature } = readTemplateProperties(record.template, frontmatter);
      try {
        const location = await this.deps.folders.getLocation(id);
        if (!location || location.trashed) {
          changes[id] = null;
          continue;
        }
        if (!location.parents.includes(record.folderId)) {
          // Moved by hand (or by another computer): the user's placement wins from now on.
          changes[id] = null;
          continue;
        }
        const segments = resolveUploadFolderSegments(record.template, { ...record, frontmatter });
        const folderId = await this.deps.folders.ensurePath(record.baseFolderId, segments);
        if (folderId !== record.folderId) {
          await this.deps.moveFile(id, folderId, record.folderId);
          moved.push(location.name || record.fileName);
          destination = segments.join("/");
        }
        changes[id] = { ...record, folderId, signature };
        this.failures.delete(id);
      } catch (error) {
        this.failures.set(id, { signature, at: Date.now() });
        failure = `Couldn't move ${record.fileName} in Drive: ${error instanceof Error ? error.message : String(error)}`;
      }
    }

    // A rename (or delete) of the note while the move was running wins over the path captured above.
    for (const [id, record] of Object.entries(changes)) {
      const live = this.deps.getSettings().routedUploads[id];
      changes[id] = record && live ? { ...record, notePath: live.notePath } : null;
    }
    await this.updateRecords(changes);
    if (moved.length > 0) {
      const what = moved.length === 1 ? moved[0] : `${moved.length} files`;
      this.deps.notify(`Moved ${what} to “${destination}” in Drive.`);
    }
    if (failure) {
      this.deps.notify(failure);
    }
  }

  private hasPendingMove(notePath: string): boolean {
    return this.pendingRecords(notePath).length > 0;
  }

  private pendingRecords(notePath: string): Array<[string, RoutedUpload]> {
    const settings = this.deps.getSettings();
    const records = Object.entries(settings.routedUploads).filter(
      // Files sorted under an earlier template or upload folder stay put: changing a setting must
      // never reshuffle what is already in Drive.
      ([, record]) =>
        record.notePath === notePath &&
        record.template === settings.uploadFolderTemplate.trim() &&
        record.baseFolderId === settings.defaultUploadFolderId,
    );
    if (records.length === 0) {
      return [];
    }
    const frontmatter = this.deps.getFrontmatter(notePath);
    if (!frontmatter) {
      return [];
    }
    return records.filter(([id, record]) => {
      const { signature, complete } = readTemplateProperties(record.template, frontmatter);
      const failed = this.failures.get(id);
      const recentlyFailed = failed?.signature === signature && Date.now() - failed.at < FAILED_MOVE_RETRY_MS;
      return complete && signature !== record.signature && !recentlyFailed;
    });
  }

  // null removes a record. Merges into the latest settings, since they may change during an await.
  private async updateRecords(changes: Record<string, RoutedUpload | null>): Promise<void> {
    if (Object.keys(changes).length === 0) {
      return;
    }
    const settings = this.deps.getSettings();
    const next = { ...settings.routedUploads };
    for (const [id, record] of Object.entries(changes)) {
      if (record) {
        next[id] = record;
      } else {
        delete next[id];
      }
    }
    settings.routedUploads = next;
    await this.deps.saveSettings();
  }
}
