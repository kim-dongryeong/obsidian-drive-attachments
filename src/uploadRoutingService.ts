import type { DriveFolderService } from "./driveFolderService";
import {
  getTemplateProperties,
  getUploadTemplateProblem,
  readTemplateInputs,
  resolveUploadFolderSegments,
  templateFollowsNote,
} from "./uploadFolderTemplate";

// One file this plugin uploaded through a template that depends on the note: what is needed to follow a
// later change to the note, and to recognise that someone moved the file by hand in the meantime.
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
  moveUploadsWithNote: boolean;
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
  // Files were added or moved from outside the Drive panel, so an open panel should show them.
  onDriveChanged: () => void;
}

// Wait until typing has settled, so "Anno" on the way to "Annotated" never becomes a Drive folder.
const NOTE_SETTLE_MS = 5000;
const FAILED_MOVE_RETRY_MS = 10 * 60 * 1000;

export class UploadRoutingService {
  // One shared timer, so moving a folder with many notes ends in one pass and one message.
  private readonly changedNotes = new Set<string>();
  private timer: number | null = null;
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
      if (!templateFollowsNote(template)) {
        return { folderId, record: null };
      }
      const { signature } = readTemplateInputs(template, notePath, frontmatter);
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
    this.deps.onDriveChanged();
    if (!route.record || usedRootFallback) {
      return;
    }
    try {
      await this.updateRecords({ [driveId]: route.record });
    } catch (error) {
      console.warn("[Drive Attachments] Could not save where the upload was sorted.", error);
    }
    // The note may have changed while the upload was running.
    this.noteChanged(route.record.notePath);
  }

  noteChanged(notePath: string): void {
    if (!this.deps.getSettings().moveUploadsWithNote || !this.hasPendingMove(notePath)) {
      return;
    }
    this.changedNotes.add(notePath);
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
    }
    this.timer = window.setTimeout(() => {
      this.timer = null;
      const paths = [...this.changedNotes];
      this.changedNotes.clear();
      this.queue = this.queue.then(() => this.syncNotes(paths)).catch((error) => {
        console.warn("[Drive Attachments] Moving uploads with their note failed.", error);
      });
    }, NOTE_SETTLE_MS);
  }

  // Notes edited or moved while Obsidian was closed (or synced from a phone) raise no change event here.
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
    new Set(Object.values(changes).map((record) => record.notePath)).forEach((path) => this.noteChanged(path));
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
    if (this.timer !== null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.changedNotes.clear();
  }

  private async syncNotes(notePaths: string[]): Promise<void> {
    if (!this.deps.getSettings().moveUploadsWithNote || !this.deps.isConnected()) {
      return;
    }
    const moved: Array<{ name: string; destination: string }> = [];
    const failed: string[] = [];
    for (const [id, record] of notePaths.flatMap((path) => this.pendingRecords(path))) {
      const frontmatter = this.deps.getFrontmatter(record.notePath);
      const { signature } = readTemplateInputs(record.template, record.notePath, frontmatter);
      try {
        const next = await this.moveRecord(id, record, frontmatter, signature, moved);
        // A rename or delete of the note while the move was running wins over the path read above.
        const live = this.deps.getSettings().routedUploads[id];
        await this.updateRecords({ [id]: next && live ? { ...next, notePath: live.notePath } : null });
        this.failures.delete(id);
      } catch (error) {
        this.failures.set(id, { signature, at: Date.now() });
        failed.push(`${record.fileName}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    const destinations = new Set(moved.map(({ destination }) => destination));
    if (moved.length > 0) {
      this.deps.onDriveChanged();
      const what = moved.length === 1 ? moved[0].name : `${moved.length} files`;
      const where = destinations.size === 1 ? `to “${moved[0].destination}”` : "to match their notes";
      this.deps.notify(`Moved ${what} ${where} in Drive.`);
    }
    if (failed.length > 0) {
      const more = failed.length > 1 ? ` (and ${failed.length - 1} more)` : "";
      this.deps.notify(`Couldn't move ${failed[0]}${more}`);
    }
  }

  // Returns the updated record, or null when this file should no longer be followed.
  private async moveRecord(
    id: string,
    record: RoutedUpload,
    frontmatter: Record<string, unknown> | null | undefined,
    signature: string,
    moved: Array<{ name: string; destination: string }>,
  ): Promise<RoutedUpload | null> {
    const location = await this.deps.folders.getLocation(id);
    // Not where we put it: moved by hand (or by another computer), so that placement wins from now on.
    if (!location || location.trashed || !location.parents.includes(record.folderId)) {
      return null;
    }
    const segments = resolveUploadFolderSegments(record.template, { ...record, frontmatter });
    const folderId = await this.deps.folders.ensurePath(record.baseFolderId, segments);
    if (folderId !== record.folderId) {
      await this.deps.moveFile(id, folderId, record.folderId);
      moved.push({ name: location.name || record.fileName, destination: segments.join("/") || "the upload folder" });
    }
    return { ...record, folderId, signature };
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
    if (frontmatter === undefined && getTemplateProperties(settings.uploadFolderTemplate).length > 0) {
      return []; // not indexed yet
    }
    return records.filter(([id, record]) => {
      const { signature, complete } = readTemplateInputs(record.template, notePath, frontmatter);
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
