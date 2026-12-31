import { App, normalizePath, Notice, TFile } from "obsidian";
import { computeMd5Hex, computeMd5HexFromSource, DriveDedupService } from "./driveDedupService";
import type { DriveFileOpsService } from "./driveFileOpsService";
import { DriveUploadService } from "./driveUploadService";
import { getLocalAttachmentMimeType } from "./localMimeType";
import type { UploadRoutingService } from "./uploadRoutingService";
import {
  currentReferences,
  isStillUsed,
  openVaultFile,
  replaceReferences,
  restoreReferences,
  TextChange,
  VaultFile,
} from "./vaultFiles";

const FAILURES_BEFORE_STOP = 3;

interface MovedFile {
  path: string;
  driveId: string;
  md5: string;
  notes: Array<{ path: string; changes: TextChange[] }>;
}

export interface MoveRun {
  date: string;
  files: MovedFile[];
}

export interface MoveResult {
  file: TFile;
  state: "moved" | "kept" | "failed";
  detail: string;
}

export interface MoveServices {
  app: App;
  dedup: DriveDedupService;
  upload: DriveUploadService;
  routing: UploadRoutingService;
  fileOps: DriveFileOpsService;
  // Where the record for undoing lives: next to the plugin, because it lists private file names.
  logPath: string;
}

// Moves many files, one after the other. Each file is finished (uploaded, checked, notes updated, copy
// removed) before the next begins, so stopping or losing the connection never leaves one half done.
export class VaultMove {
  readonly results: MoveResult[] = [];
  readonly totalBytes: number;
  doneBytes = 0;
  freedBytes = 0;
  current: { file: TFile; fraction: number } | null = null;
  finished = false;
  // The result has been shown.
  seen = false;
  stoppedBecause: string | null = null;
  onChange: (() => void) | null = null;
  private stopRequested = false;
  private readonly scannedAt: number;

  constructor(
    private readonly services: MoveServices,
    readonly files: VaultFile[],
    private readonly uploadFolderId: string,
    private readonly removeCopies: boolean,
    scannedAt: number,
  ) {
    this.scannedAt = scannedAt;
    this.totalBytes = files.reduce((sum, { file }) => sum + file.stat.size, 0);
  }

  get stopping(): boolean {
    return this.stopRequested && !this.finished;
  }

  stop(): void {
    this.stopRequested = true;
    this.onChange?.();
  }

  async run(): Promise<void> {
    const run: MoveRun = { date: new Date().toISOString(), files: [] };
    let failures = 0;
    for (const entry of this.files) {
      if (this.stopRequested) {
        break;
      }
      this.current = { file: entry.file, fraction: 0 };
      this.onChange?.();
      const size = entry.file.stat.size;
      try {
        const result = await this.moveOne(entry, run);
        this.results.push(result);
        if (result.state === "moved") {
          this.freedBytes += size;
        }
        failures = 0;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        this.results.push({ file: entry.file, state: "failed", detail });
        failures += 1;
        if (failures === FAILURES_BEFORE_STOP) {
          this.stoppedBecause = detail;
          this.stopRequested = true;
        }
      }
      this.doneBytes += size;
    }
    this.current = null;
    this.finished = true;
    this.onChange?.();
  }

  private async moveOne({ file, notes }: VaultFile, run: MoveRun): Promise<MoveResult> {
    const { app, dedup, upload, routing } = this.services;
    const source = await openVaultFile(app, file);
    const md5 = await computeMd5HexFromSource(source);
    const duplicate = await dedup.findDuplicate({ md5, fileName: file.name });
    let item = duplicate && (await dedup.isDriveItemLive(duplicate.item.id)) ? duplicate.item : null;
    let confirmed = item !== null;
    if (!item) {
      const mimeType = getLocalAttachmentMimeType(file.extension);
      const route = await routing.route(this.uploadFolderId, notes[0]?.path ?? null, file.name, mimeType);
      const uploaded = await upload.uploadFile({
        name: file.name,
        mimeType,
        source,
        parentFolderId: route.folderId,
        onProgress: (fraction) => {
          this.current = { file, fraction };
          this.onChange?.();
        },
      });
      if (uploaded.md5Checksum && uploaded.md5Checksum.toLowerCase() !== md5.toLowerCase()) {
        throw new Error("Drive stored something else than the file. Delete the bad upload in Drive and try again");
      }
      await routing.remember(uploaded.item.id, route, uploaded.usedRootFallback);
      confirmed = uploaded.md5Checksum !== null;
      item = uploaded.item;
    }

    const drive = {
      id: item.id,
      name: file.name,
      url: item.webViewLink || `https://drive.google.com/file/d/${item.id}/view`,
    };
    const moved: MovedFile = { path: file.path, driveId: item.id, md5, notes: [] };
    run.files.push(moved);
    for (const note of notes) {
      const references = await currentReferences(app, note, file);
      if (references.length === 0) {
        continue;
      }
      let changes: TextChange[] = [];
      await app.vault.process(note, (text) => {
        const replaced = replaceReferences(text, references, drive);
        changes = replaced.changes;
        return replaced.text;
      });
      moved.notes.push({ path: note.path, changes });
      await this.saveRun(run);
    }

    if (!this.removeCopies) {
      return { file, state: "kept", detail: "In Drive. The copy in your vault stays" };
    }
    if (!confirmed) {
      return { file, state: "kept", detail: "In Drive. The copy stays, because Drive did not confirm the upload" };
    }
    // The links of the notes just written are read from their text, not from Obsidian's slightly older list.
    for (const note of notes) {
      if ((await currentReferences(app, note, file)).length > 0) {
        return { file, state: "kept", detail: `In Drive. The copy stays, because “${note.basename}” still uses it` };
      }
    }
    if (await isStillUsed(app, file, notes, this.scannedAt)) {
      return { file, state: "kept", detail: "In Drive. The copy stays, because something still uses it" };
    }
    await app.fileManager.trashFile(file);
    return { file, state: "moved", detail: duplicate && item === duplicate.item ? "Was already in Drive" : "Moved" };
  }

  private async saveRun(run: MoveRun): Promise<void> {
    const runs = (await readRuns(this.services)).filter((saved) => saved.date !== run.date);
    await writeRuns(this.services, [...runs, run]);
  }
}

export async function readRuns({ app, logPath }: Pick<MoveServices, "app" | "logPath">): Promise<MoveRun[]> {
  if (!(await app.vault.adapter.exists(logPath))) {
    return [];
  }
  return JSON.parse(await app.vault.adapter.read(logPath)) as MoveRun[];
}

async function writeRuns({ app, logPath }: Pick<MoveServices, "app" | "logPath">, runs: MoveRun[]): Promise<void> {
  await app.vault.adapter.write(logPath, JSON.stringify(runs));
}

// Brings the files of the latest move back and makes the notes show them from the vault again. The files
// in Drive stay. Whatever can't be restored stays in the record, so running it again picks up the rest.
export async function undoLastMove(services: MoveServices, onProgress: (done: number, total: number) => void): Promise<void> {
  const { app, fileOps } = services;
  const runs = await readRuns(services);
  const run = runs.pop();
  if (!run) {
    return;
  }
  const total = run.files.length;
  const left: MovedFile[] = [];
  const problems: string[] = [];
  for (const [index, moved] of [...run.files].reverse().entries()) {
    onProgress(index, total);
    try {
      const path = normalizePath(moved.path);
      if (!app.vault.getAbstractFileByPath(path)) {
        const data = await fileOps.downloadFile(moved.driveId);
        if (computeMd5Hex(data).toLowerCase() !== moved.md5.toLowerCase()) {
          throw new Error("the file in Drive has changed since the move");
        }
        await makeFolders(app, path);
        await app.vault.createBinary(path, data);
      }
      const pending: MovedFile["notes"] = [];
      for (const { path: notePath, changes } of moved.notes) {
        const note = app.vault.getAbstractFileByPath(notePath);
        let restored = false;
        if (note instanceof TFile) {
          await app.vault.process(note, (text) => {
            const result = restoreReferences(text, changes);
            restored = result !== null;
            return result ?? text;
          });
        }
        if (!restored) {
          pending.push({ path: notePath, changes });
          problems.push(`${notePath}: edited, renamed or deleted since the move, so it still shows the Drive file`);
        }
      }
      if (pending.length > 0) {
        left.unshift({ ...moved, notes: pending });
      }
    } catch (error) {
      left.unshift(moved);
      problems.push(`${moved.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await writeRuns(services, left.length > 0 ? [...runs, { ...run, files: left }] : runs);
  if (problems.length > 0) {
    console.warn("[Drive Attachments] Not everything could be brought back.", problems);
  }
  new Notice(
    problems.length === 0
      ? `${total === 1 ? "1 file is" : `${total} files are`} back in your vault. The files in Drive are still there.`
      : `Brought back what was possible. Not restored:\n${problems.slice(0, 5).join("\n")}${problems.length > 5 ? `\nand ${problems.length - 5} more` : ""}`,
    problems.length === 0 ? 8000 : 0,
  );
}

async function makeFolders(app: App, path: string): Promise<void> {
  const folder = path.slice(0, path.lastIndexOf("/"));
  if (path.includes("/") && !(await app.vault.adapter.exists(folder))) {
    await app.vault.createFolder(folder);
  }
}
