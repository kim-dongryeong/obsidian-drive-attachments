import { App, ButtonComponent, Modal, Setting, TFile } from "obsidian";
import { formatBytes } from "./byteFormat";
import { renderFileCard } from "./fileCard";
import { getLocalAttachmentMimeType } from "./localMimeType";
import { deletesPermanently } from "./migrateNoteAttachments";
import { scanVaultFiles, VaultFile, VaultScan } from "./vaultFiles";
import type { MoveResult, VaultMove } from "./vaultMove";

const SIZES: Array<[label: string, bytes: number]> = [
  ["Any size", 0],
  ["Larger than 1 MB", 1e6],
  ["Larger than 5 MB", 5e6],
  ["Larger than 20 MB", 20e6],
];
const ROWS_SHOWN = 100;
const WHOLE_VAULT = "/";

interface MoveControl {
  running: () => VaultMove | null;
  start: (files: VaultFile[], removeCopies: boolean, scannedAt: number) => Promise<VaultMove | null>;
}

export class MoveVaultModal extends Modal {
  private minimumBytes = 1e6;
  private folder = WHOLE_VAULT;
  private removeCopies: boolean;
  private readonly excluded = new Set<string>();
  private move: VaultMove | null = null;
  private isClosed = false;

  constructor(app: App, private readonly control: MoveControl) {
    super(app);
    // The point is a smaller vault, but only while the copies can still be taken out of the trash.
    this.removeCopies = !deletesPermanently(app);
  }

  onOpen(): void {
    this.modalEl.addClass("gdab-move-files-modal", "gdab-move-vault-modal");
    const move = this.control.running();
    // A finished move is shown once more when it ended while this window was closed.
    if (move && (!move.finished || !move.seen)) {
      this.follow(move);
      return;
    }
    void this.choose();
  }

  onClose(): void {
    this.isClosed = true;
    if (this.move) {
      this.move.onChange = null;
    }
    this.contentEl.empty();
  }

  private async choose(): Promise<void> {
    this.titleEl.setText("Move files to Drive");
    this.contentEl.empty();
    this.contentEl.createEl("p", { cls: "gdab-move-files-explain", text: "Looking through your vault…" });
    const scannedAt = Date.now();
    const scan = await scanVaultFiles(this.app);
    if (this.isClosed) {
      return;
    }
    const movable = scan.files.filter((entry) => entry.blocker === null);
    this.contentEl.empty();
    if (movable.length === 0) {
      this.contentEl.createEl("p", { cls: "gdab-move-files-explain", text: "No note shows a file that could move to Drive." });
      this.renderStaying(this.contentEl, scan);
      this.closeButton("Close");
      return;
    }
    if (!movable.some((entry) => entry.file.stat.size >= this.minimumBytes)) {
      this.minimumBytes = 0;
    }

    const summary = this.contentEl.createDiv({ cls: "gdab-move-vault-summary" });
    const filters = this.contentEl.createDiv({ cls: "gdab-move-vault-filters" });
    const size = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "Size" } });
    for (const [label, bytes] of SIZES) {
      size.createEl("option", { text: label, value: String(bytes) });
    }
    size.value = String(this.minimumBytes);
    const folder = filters.createEl("select", { cls: "dropdown", attr: { "aria-label": "Folder" } });
    folder.createEl("option", { text: "Files in the whole vault", value: WHOLE_VAULT });
    for (const name of foldersOf(movable)) {
      folder.createEl("option", { text: `Files in “${name}”`, value: name });
    }
    const list = this.contentEl.createDiv({ cls: ["gdab-file-cards", "gdab-move-files-list"] });
    this.renderStaying(this.contentEl, scan);

    const permanent = deletesPermanently(this.app);
    new Setting(this.contentEl)
      .setClass("gdab-always-choice")
      .setName(permanent ? "Then delete the copies in my vault for good" : "Then move the copies in my vault to the trash")
      .setDesc(
        "Each copy goes only after Drive confirms the upload and your notes are updated." +
          (permanent ? " Your Obsidian setting “Deleted files” is set to delete permanently, so this can't be undone from the trash." : ""),
      )
      .addToggle((toggle) => toggle.setValue(this.removeCopies).onChange((value) => {
        this.removeCopies = value;
      }));

    const buttons = this.contentEl.createDiv({ cls: "gdab-migrate-preview-buttons" });
    new ButtonComponent(buttons).setButtonText("Cancel").onClick(() => this.close());
    const start = new ButtonComponent(buttons).setCta().onClick(() => {
      start.setDisabled(true);
      void this.control.start(chosen(), this.removeCopies, scannedAt).then((move) => {
        if (this.isClosed) {
          return;
        }
        if (move) {
          this.follow(move);
        } else {
          start.setDisabled(false);
        }
      });
    });

    const shown = (): VaultFile[] => movable.filter(({ file }) =>
      file.stat.size >= this.minimumBytes && (this.folder === WHOLE_VAULT || topFolder(file) === this.folder));
    const chosen = (): VaultFile[] => shown().filter(({ file }) => !this.excluded.has(file.path));
    const updateTotal = (): void => {
      const files = chosen();
      summary.empty();
      summary.createDiv({ cls: "gdab-move-vault-total", text: sizeOf(files) });
      summary.createDiv({
        cls: "gdab-move-vault-total-of",
        text: `in ${countOf(files.length)}, out of ${sizeOf(scan.files)} that your notes use`,
      });
      start.setButtonText(files.length === 0 ? "Move to Drive" : `Move ${countOf(files.length)} to Drive`).setDisabled(files.length === 0);
    };
    const update = (): void => {
      list.empty();
      const files = shown();
      for (const { file, notes } of files.slice(0, ROWS_SHOWN)) {
        const row = list.createEl("label", { cls: "gdab-move-vault-row" });
        const box = row.createEl("input", { type: "checkbox" });
        box.checked = !this.excluded.has(file.path);
        box.addEventListener("change", () => {
          if (box.checked) {
            this.excluded.delete(file.path);
          } else {
            this.excluded.add(file.path);
          }
          updateTotal();
        });
        const where = notes.length === 1 ? `in “${notes[0].basename}”` : `in ${notes.length} notes`;
        renderCard(this.app, row, file, `${bytesOf(file)}, ${where}`);
      }
      if (files.length > ROWS_SHOWN) {
        list.createDiv({ cls: "gdab-file-cards-more", text: `and ${files.length - ROWS_SHOWN} smaller files` });
      }
      updateTotal();
    };
    size.addEventListener("change", () => {
      this.minimumBytes = Number(size.value);
      update();
    });
    folder.addEventListener("change", () => {
      this.folder = folder.value;
      update();
    });
    update();
  }

  // What stays, and why: a file left out in silence looks like a bug.
  private renderStaying(parent: HTMLElement, scan: VaultScan): void {
    const staying = scan.files.filter((entry) => entry.blocker !== null);
    if (staying.length > 0) {
      const details = parent.createEl("details", { cls: "gdab-move-vault-staying" });
      details.createEl("summary", { text: `${countOf(staying.length)} will stay in your vault (${sizeOf(staying)})` });
      const list = details.createDiv({ cls: ["gdab-file-cards", "gdab-move-files-list"] });
      for (const { file, blocker } of staying.slice(0, ROWS_SHOWN)) {
        renderCard(this.app, list, file, `${bytesOf(file)}. ${blocker ?? ""}.`);
      }
      if (staying.length > ROWS_SHOWN) {
        list.createDiv({ cls: "gdab-file-cards-more", text: `and ${staying.length - ROWS_SHOWN} more` });
      }
    }
    if (scan.unused.length > 0) {
      const details = parent.createEl("details", { cls: "gdab-move-vault-staying" });
      details.createEl("summary", {
        text: `No note uses ${countOf(scan.unused.length)} (${formatBytes(String(scan.unused.reduce((sum, file) => sum + file.stat.size, 0)))})`,
      });
      const list = details.createDiv({ cls: ["gdab-file-cards", "gdab-move-files-list"] });
      const largest = [...scan.unused].sort((a, b) => b.stat.size - a.stat.size);
      list.createDiv({ cls: "gdab-file-cards-more", text: "They are not touched. You may want to look at them yourself." });
      for (const file of largest.slice(0, ROWS_SHOWN)) {
        renderCard(this.app, list, file, `${bytesOf(file)}, ${file.path}`);
      }
      if (largest.length > ROWS_SHOWN) {
        list.createDiv({ cls: "gdab-file-cards-more", text: `and ${largest.length - ROWS_SHOWN} more` });
      }
    }
  }

  private follow(move: VaultMove): void {
    this.move = move;
    this.contentEl.empty();
    this.titleEl.setText("Moving to Drive");
    const progress = this.contentEl.createDiv({ cls: "gdab-move-vault-progress" });
    const count = progress.createDiv({ cls: "gdab-move-vault-total" });
    const bar = progress.createEl("progress", { attr: { "aria-label": "Progress of the move" } });
    bar.max = Math.max(1, move.totalBytes);
    const name = progress.createDiv({ cls: "gdab-move-vault-total-of" });
    this.contentEl.createEl("p", {
      cls: "gdab-move-files-explain",
      text: "You can close this window and keep working. Files are moved one at a time, so you can stop whenever you like.",
    });
    const buttons = this.contentEl.createDiv({ cls: "gdab-migrate-preview-buttons" });
    const stop = new ButtonComponent(buttons).setButtonText("Stop").onClick(() => move.stop());
    new ButtonComponent(buttons).setButtonText("Continue in the background").setCta().onClick(() => this.close());

    move.onChange = () => {
      if (move.finished) {
        this.summarize(move);
        return;
      }
      count.setText(`${move.results.length} of ${countOf(move.files.length)}`);
      bar.value = move.doneBytes + (move.current ? move.current.fraction * move.current.file.stat.size : 0);
      name.setText(move.stopping ? "Stopping after this file…" : move.current?.file.name ?? "");
      stop.setDisabled(move.stopping);
    };
    move.onChange();
  }

  private summarize(move: VaultMove): void {
    move.seen = true;
    move.onChange = null;
    this.contentEl.empty();
    const failed = move.results.filter((result) => result.state === "failed");
    const kept = move.results.filter((result) => result.state === "kept");
    const untouched = move.files.length - move.results.length;
    const inDrive = move.results.length - failed.length;
    this.titleEl.setText(inDrive === 0 ? "Nothing was moved" : failed.length + untouched === 0 ? "Moved to Drive" : "Partly moved to Drive");
    const summary = this.contentEl.createDiv({ cls: "gdab-move-vault-summary" });
    summary.createDiv({
      cls: "gdab-move-vault-total",
      text: move.freedBytes > 0 ? `${formatBytes(String(move.freedBytes))} lighter` : `${countOf(inDrive)} in Drive`,
    });
    const lines = [move.freedBytes > 0 ? `${countOf(inDrive)} now in Drive.` : "", move.stoppedBecause
      ? `Stopped after ${failed.length === 1 ? "an error" : "several errors"}: ${move.stoppedBecause}.`
      : "", untouched > 0 ? `${countOf(untouched)} not moved yet. Run the command again to go on.` : ""];
    summary.createDiv({ cls: "gdab-move-vault-total-of", text: lines.filter(Boolean).join(" ") });

    const notable: MoveResult[] = [...failed, ...kept];
    if (notable.length > 0) {
      const list = this.contentEl.createDiv({ cls: ["gdab-file-cards", "gdab-move-files-list"] });
      for (const { file, detail, state } of notable.slice(0, ROWS_SHOWN)) {
        renderCard(this.app, list, file, state === "failed" ? `Still in your vault: ${detail}.` : `${detail}.`);
      }
      if (notable.length > ROWS_SHOWN) {
        list.createDiv({ cls: "gdab-file-cards-more", text: `and ${notable.length - ROWS_SHOWN} more` });
      }
    }
    if (inDrive > 0) {
      this.contentEl.createEl("p", {
        cls: "gdab-move-files-explain",
        text: "Changed your mind? The command “Bring the last moved files back to the vault” undoes this.",
      });
    }
    this.closeButton("Done");
  }

  private closeButton(text: string): void {
    const buttons = this.contentEl.createDiv({ cls: "gdab-migrate-preview-buttons" });
    new ButtonComponent(buttons).setButtonText(text).setCta().onClick(() => this.close());
  }
}

function renderCard(app: App, parent: HTMLElement, file: TFile, detail: string): void {
  const mimeType = getLocalAttachmentMimeType(file.extension);
  // Very large pictures would make the list slow to scroll.
  const pictureUrl = mimeType.startsWith("image/") && file.stat.size < 20e6 ? app.vault.getResourcePath(file) : null;
  renderFileCard(parent, { name: file.name, mimeType, pictureUrl }, detail);
}

function bytesOf(file: TFile): string {
  return formatBytes(String(file.stat.size));
}

function sizeOf(files: VaultFile[]): string {
  return formatBytes(String(files.reduce((sum, { file }) => sum + file.stat.size, 0)));
}

function countOf(count: number): string {
  return count === 1 ? "1 file" : `${count.toLocaleString()} files`;
}

function topFolder(file: TFile): string {
  return file.path.includes("/") ? file.path.slice(0, file.path.indexOf("/")) : "";
}

function foldersOf(files: VaultFile[]): string[] {
  return [...new Set(files.map(({ file }) => topFolder(file)))].filter(Boolean).sort((a, b) => a.localeCompare(b));
}
