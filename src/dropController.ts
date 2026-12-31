import type { UploadRoutingService } from "./uploadRoutingService";
import { App, Editor, EditorPosition, MarkdownFileInfo, MarkdownView, Modal, Notice, setIcon, Setting } from "obsidian";
import { pictureUrlOf, renderFileCard } from "./fileCard";
import { askDriveDedupAction } from "./driveDedupModal";
import { computeMd5HexFromSource, DriveDedupHit, DriveDedupService } from "./driveDedupService";
import { DriveMetadataService } from "./driveMetadataService";
import { DriveUploadService, FileUploadSource } from "./driveUploadService";
import {
  DRIVE_PANEL_DRAG_MIME,
  DrivePickerItem,
  parseDrivePanelDragItems,
} from "./driveTypes";
import { InsertService } from "./insertService";
import { fitBlock } from "./blockInsert";
import { formatBytes } from "./byteFormat";
import { makeUploadPlaceholder, removePlaceholder, replacePlaceholder, setUploadProgress } from "./uploadPlaceholder";
import { PanelDragModifierState, PanelDragModifierTracker } from "./panelDragModifierTracker";
import { GoogleDriveAttachmentBridgeSettings, PanelDragOutMode, PastedImageDestination } from "./settings";

/**
 * Intercepts local-file drops in the editor so the plugin can offer to upload them to Google Drive
 * instead of writing them into the Git-tracked vault (the project's core idea).
 *
 * **D3 — the load-bearing rule.** Obsidian's `editor-drop` event is synchronous: Obsidian performs
 * its default attachment insert the instant this handler returns. You therefore CANNOT await a modal
 * and then prevent — by then the default has already fired. The correct shape is:
 *   1. detect a local-file drop and capture `Array.from(dataTransfer.files)` **synchronously**;
 *   2. call `evt.preventDefault()` **synchronously**, before any `await`, to stop the vault insert.
 */
export class DropController {
  constructor(
    private readonly app: App,
    private readonly upload: DriveUploadService,
    private readonly insert: InsertService,
    private readonly dedup: DriveDedupService,
    private readonly metadata: DriveMetadataService,
    private readonly getSettings: () => GoogleDriveAttachmentBridgeSettings,
    private readonly panelDragModifiers: PanelDragModifierTracker,
    // First upload forces the folder choice: resolves the default upload folder, opening a picker
    // modal on the very first upload if none is set yet. Resolves null if that picker is cancelled.
    // Injected from main.ts (wraps plugin.ensureDefaultUploadFolder) so this controller stays free of
    // Plugin/settings persistence concerns.
    private readonly ensureDefaultUploadFolder: () => Promise<string | null>,
    // Returns true when connected; otherwise opens the Connect modal and returns false, so a drop or
    // paste while signed out prompts sign-in instead of jumping to the upload-folder picker.
    private readonly promptConnectIfNeeded: () => boolean,
    private readonly routing: UploadRoutingService,
    private readonly saveSettings: () => Promise<void>,
  ) {}

  /**
   * Handle one `editor-drop`. Returns `true` when this was a panel or local-file drop we claimed
   * (default prevented), `false` when we left the event untouched for Obsidian to handle.
   */
  handleEditorDrop(evt: DragEvent, editor: Editor, info: MarkdownFileInfo): boolean {
    if (evt.defaultPrevented) {
      return false;
    }

    // Panel drag-OUT: read the modifier NOW (on drop) and insert in the chosen format. Shared with the
    // document-level ⌘ fallback (handlePanelDropFallback).
    if (this.dispatchPanelDrop(evt, editor, info.file)) {
      return true;
    }

    const files = extractLocalFiles(evt.dataTransfer);
    if (files.length === 0) {
      // Not a local-file drop — dragged text, an Obsidian internal link, or a URL (those carry no
      // `dataTransfer.files`). Leave Obsidian's default drop behavior completely alone: do NOT
      // preventDefault, or we would break normal text/link drops.
      return false;
    }

    if (this.getSettings().droppedFileDestination === "vault") {
      // Obsidian's own drop does exactly this.
      return false;
    }

    // Local files present. Stop Obsidian's default vault insert NOW, synchronously, before any
    // async work — this is the D3 rule. `files` is already captured above so the refs cannot go
    // stale once the event finishes dispatching.
    evt.preventDefault();
    const dropPosition = { ...editor.getCursor() };
    const sourceFile = info.file;
    const sourcePath = info.file?.path ?? "";

    this.placeFiles(this.getSettings().droppedFileDestination, "dropped", files, editor, dropPosition, sourcePath, sourceFile);
    return true;
  }

  // The panel drag-OUT insert, shared by `editor-drop` and the document-level ⌘ fallback. Reads the
  // modifier held AT DROP (tracker ORed with the event), picks note/link/embed, inserts at the cursor.
  // Returns true when it claimed the drop (preventDefault'd + inserted). "off" or a non-panel drop → false.
  private dispatchPanelDrop(evt: DragEvent, editor: Editor, file: MarkdownFileInfo["file"]): boolean {
    const panelItems = parseDrivePanelDragItems(readPanelDragPayload(evt.dataTransfer));
    if (panelItems.length === 0) {
      return false;
    }
    const mode = resolvePanelDragOutMode(this.panelDragModifiers.current(evt), this.getSettings().panelDragOut);
    if (mode === "off") {
      return false;
    }
    evt.preventDefault();
    const dropPosition = { ...editor.getCursor() };
    if (mode === "note") {
      this.insertDriveLinkNotesAtDrop(panelItems, editor, dropPosition, file).catch((error) => {
        new Notice(`Drive-link note drop failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    } else {
      this.insertFormattedDriveItemsAtDrop(panelItems, mode, editor, dropPosition);
    }
    return true;
  }

  // Fallback for the ⌘ drag-OUT only macOS can explain: holding ⌘ forces the drag operation to "move"
  // (the dropEffect we set is IGNORED — kdr saw a plain "move" pointer, no copy/link badge), and the
  // editor never fires `editor-drop` for a "move" drop, so ⌘ silently did nothing. This catches the raw
  // DOM `drop` at document level (registered bubble-phase in main.ts, so a copy/link drop already claimed
  // by `editor-drop` is skipped via defaultPrevented). Resolve the active Markdown editor and insert.
  handlePanelDropFallback(evt: DragEvent): void {
    if (evt.defaultPrevented) {
      return;
    }
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (!view) {
      return;
    }
    this.dispatchPanelDrop(evt, view.editor, view.file);
  }

  private insertFormattedDriveItemsAtDrop(
    items: DrivePickerItem[],
    mode: "link" | "embed",
    editor: Editor,
    dropPosition: EditorPosition,
  ): void {
    const markdown = items.map((item) => {
      // Folders embed too now (the drive-preview block renders a folder card), so ⌥-dragging a folder
      // into a note no longer falls back to an inline link.
      if (mode === "embed") {
        return this.insert.formatDriveEmbedBlock(item.id);
      }
      return this.insert.formatInlineDriveLink(item.name, item.webViewLink);
    });
    // Single newline between items (kdr's pick) — consistent with the note drop above; embeds stack
    // back-to-back without a blank line.
    const value = editor.getValue();
    const offset = editor.posToOffset(dropPosition);
    const block = fitBlock(value.slice(0, offset), value.slice(offset), markdown.join("\n"));
    editor.replaceRange(block.text, dropPosition);
  }

  // Async branch of a "note"-mode drag-OUT (default already prevented in handleEditorDrop). For each
  // dragged Drive item, ensure its asset note exists (reusing the row action's path) and collect the
  // wikilink, then insert them at the captured drop position. Each item is independent — one failure
  // shows its own Notice and the rest still land. Nothing is inserted if every item failed.
  private async insertDriveLinkNotesAtDrop(
    items: DrivePickerItem[],
    editor: Editor,
    dropPosition: EditorPosition,
    sourceFile: MarkdownFileInfo["file"],
  ): Promise<void> {
    const wikilinks: string[] = [];
    for (const item of items) {
      try {
        const { wikilink } = await this.insert.ensureDriveLinkNoteForItem(item, sourceFile, "linked");
        wikilinks.push(wikilink);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        new Notice(`Could not create a Drive-link note for "${item.name}": ${detail}`);
      }
    }
    if (wikilinks.length === 0) {
      return;
    }
    // Single newline (no blank line) between items, consistent with the link/embed drop
    // (insertFormattedDriveItemsAtDrop). kdr's pick — and embeds (fenced drive-preview blocks) render
    // fine back-to-back, so no blank line is needed.
    editor.replaceRange(wikilinks.join("\n"), dropPosition);
    new Notice(
      wikilinks.length === 1
        ? "Inserted a Drive-link note."
        : `Inserted ${wikilinks.length} Drive-link notes.`,
    );
  }

  /**
   * Handle one `editor-paste`. Routes pasted images (e.g. screenshots) per the `pastedImageDestination`
   * setting: "vault" leaves Obsidian's default alone, "drive" uploads straight away, "ask" shows the
   * same Save/Upload modal as a drop. Returns true when we claimed the paste (default prevented).
   *
   * Same D3 rule as drops: `editor-paste` is synchronous, so we capture the files and call
   * `evt.preventDefault()` BEFORE any await, or Obsidian's default attachment save already fired.
   */
  handleEditorPaste(evt: ClipboardEvent, editor: Editor, info: MarkdownFileInfo): boolean {
    const destination = this.getSettings().pastedImageDestination;
    if (destination === "vault" || evt.defaultPrevented) {
      return false;
    }

    const files = extractPastedImageFiles(evt.clipboardData);
    if (files.length === 0) {
      // Not an image paste (plain text, markdown, an internal link, an HTML snippet). Leave
      // Obsidian's default paste completely untouched.
      return false;
    }

    evt.preventDefault();
    const pastePosition = { ...editor.getCursor() };
    const sourceFile = info.file;
    const sourcePath = info.file?.path ?? "";

    this.placeFiles(destination, "pasted", files, editor, pastePosition, sourcePath, sourceFile);
    return true;
  }

  // Send claimed files where the setting says, or ask. The answer can become the setting.
  private placeFiles(
    destination: PastedImageDestination,
    kind: "dropped" | "pasted",
    files: File[],
    editor: Editor,
    position: EditorPosition,
    sourcePath: string,
    sourceFile: MarkdownFileInfo["file"],
  ): void {
    const place = (where: "vault" | "drive"): void => {
      if (where === "drive") {
        void this.uploadFilesToDrive(files, editor, position, sourcePath, sourceFile);
        return;
      }
      this.saveFilesLocally(files, editor, position, sourcePath).catch((error: unknown) => {
        new Notice(`Could not save to the vault: ${error instanceof Error ? error.message : String(error)}`);
      });
    };
    if (destination !== "ask") {
      place(destination);
      return;
    }
    new AddFilesModal(this.app, files, kind, (where, always) => {
      if (always) {
        const settings = this.getSettings();
        settings[kind === "pasted" ? "pastedImageDestination" : "droppedFileDestination"] = where;
        void this.saveSettings();
      }
      place(where);
    }).open();
  }

  private async saveFilesLocally(
    files: File[],
    editor: Editor,
    dropPosition: ReturnType<Editor["getCursor"]>,
    sourcePath: string,
  ): Promise<void> {
    const links: string[] = [];

    for (const file of files) {
      links.push(await this.saveFileLocally(file, sourcePath));
    }

    editor.replaceRange(links.join("\n"), dropPosition);
    new Notice(files.length === 1 ? `Saved ${files[0].name} to the vault.` : `Saved ${files.length} files to the vault.`);
  }

  private async saveFileLocally(file: File, sourcePath: string): Promise<string> {
    const path = await this.app.fileManager.getAvailablePathForAttachment(file.name, sourcePath);
    const createdFile = await this.app.vault.createBinary(path, await file.arrayBuffer());
    const link = this.app.fileManager.generateMarkdownLink(createdFile, sourcePath);
    // generateMarkdownLink only embeds (`!`-prefixes) recognized media extensions; force it for
    // everything else too, so a locally saved drop still previews like the Drive-embed default.
    return link.startsWith("!") ? link : `!${link}`;
  }

  // Upload-to-Drive branch (D3: default already prevented, so we own the insert). Insert one unique
  // text placeholder per file at the drop cursor SYNCHRONOUSLY, then upload each file and swap its
  // placeholder for the Drive link via InsertService. Each file is independent — one failure marks
  // only its own placeholder and shows an actionable Notice, never a silent loss.
  private async uploadFilesToDrive(
    files: File[],
    editor: Editor,
    dropPosition: EditorPosition,
    sourcePath: string,
    sourceFile: MarkdownFileInfo["file"],
  ): Promise<void> {
    // Not signed in yet: prompt to connect (same modal as the panel/commands) rather than inserting a
    // placeholder and opening the upload-folder picker on an account that can't upload.
    if (!this.promptConnectIfNeeded()) {
      return;
    }
    const placeholders = files.map((file) => makeUploadPlaceholder(file.name));
    const placeholderText = placeholders.join("\n");
    editor.replaceRange(placeholderText, dropPosition);
    // The cursor waits on the last placeholder; replacePlaceholder then moves it below the preview.
    editor.setCursor(editor.offsetToPos(editor.posToOffset(dropPosition) + placeholderText.length));

    const parentFolderId = await this.ensureDefaultUploadFolder();
    if (parentFolderId === null) {
      // Cancelled the folder picker — abort the whole drop cleanly, removing every placeholder it
      // inserted (same cleanup as an individual upload failure below, just for the full batch).
      for (const placeholder of placeholders) {
        removePlaceholder(editor, placeholder);
      }
      new Notice("Upload cancelled — no upload folder chosen.");
      return;
    }

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      const placeholder = placeholders[index];
      try {
        // Chunk-readable source: the dedup hash and the upload both stream 5-8 MiB windows, so a
        // large drop never loads the whole file into memory.
        const source = new FileUploadSource(file);
        const md5 = await computeMd5HexFromSource(source);
        const duplicate = await this.findUploadDuplicate(md5, file.name);

        if (duplicate) {
          const action = await askDriveDedupAction(this.app, duplicate, this.metadata, file);
          if (action === null) {
            removePlaceholder(editor, placeholder);
            continue;
          }
          if (action === "use-existing") {
            const markdown = await this.formatUploadedItem(duplicate.item, sourceFile);
            this.seedDedupFromInsertedAssetNote(md5, duplicate.item.id);
            if (!replacePlaceholder(editor, placeholder, markdown)) {
              new Notice(`Linked existing Drive file ${duplicate.item.name}, but its placeholder was gone — link: ${markdown}`);
            } else {
              new Notice(`Linked existing Drive file: ${duplicate.item.name}`);
            }
            continue;
          }
          // "upload-anyway" falls through to the unchanged upload path, reusing the same source.
        }

        const mimeType = file.type || "application/octet-stream";
        const route = await this.routing.route(parentFolderId, sourceFile?.path ?? null, file.name, mimeType);
        const result = await this.upload.uploadFile({
          name: file.name,
          mimeType,
          source,
          parentFolderId: route.folderId,
          onProgress: (fraction) => setUploadProgress(placeholder, fraction),
        });
        await this.routing.remember(result.item.id, route, result.usedRootFallback);
        if (result.md5Checksum && result.md5Checksum.toLowerCase() !== md5.toLowerCase()) {
          // The local file stays in place on a drop, so this is a warning, not a rollback — but the
          // user should know the Drive copy does not hold the bytes they dropped.
          new Notice(
            `⚠️ Drive reported a different checksum for ${result.item.name} than the dropped file — the Drive copy may be corrupt. Keep your original and re-try the upload.`,
            10000,
          );
        }
        const markdown = await this.formatUploadedItem(result.item, sourceFile);
        this.seedDedupFromInsertedAssetNote(md5, result.item.id);

        if (!replacePlaceholder(editor, placeholder, markdown)) {
          // The placeholder was edited/removed while the upload was in flight — surface the link in a
          // Notice so the successful upload is never silently lost.
          new Notice(`Uploaded ${result.item.name}, but its placeholder was gone — link: ${markdown}`);
        } else if (result.usedRootFallback) {
          new Notice(
            `Uploaded ${result.item.name} to Google Drive root because the upload folder was not writable. Needs live Drive verification.`,
          );
        } else {
          new Notice(`Uploaded to Google Drive: ${result.item.name}`);
        }
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        try {
          const localMarkdown = await this.saveFileLocally(file, sourcePath);
          const fallbackMessage = `${localMarkdown}\n\n**⚠️ Drive upload failed; saved locally instead: ${file.name}**`;
          if (!replacePlaceholder(editor, placeholder, fallbackMessage)) {
            new Notice(`Upload failed for ${file.name}; saved locally instead. Link: ${localMarkdown}`);
          } else {
            new Notice(`Upload failed for ${file.name}; saved locally instead. Drive error: ${detail}`);
          }
        } catch (localError) {
          const localDetail = localError instanceof Error ? localError.message : String(localError);
          replacePlaceholder(editor, placeholder, `**⚠️ Drive upload failed: ${file.name}**`);
          new Notice(`Upload to Drive failed (${file.name}): ${detail}. Local fallback also failed: ${localDetail}`);
        }
      }
    }
  }

  // Dedup must never block an upload: any local/cache/API/modal lookup failure means "no match" and
  // this drop item proceeds through the pre-existing upload path.
  private async findUploadDuplicate(md5: string, fileName: string): Promise<DriveDedupHit | null> {
    try {
      return await this.dedup.findDuplicate({
        md5,
        fileName,
      });
    } catch (error) {
      console.warn("[Drive Attachments] Upload dedup check failed; proceeding with upload.", error);
      return null;
    }
  }

  // Uploads (drop or paste) insert in the configured link format — a `drive-preview` embed by
  // default, which creates NO Drive-link note (the user can create one from the embed's note icon).
  private formatUploadedItem(item: DrivePickerItem, sourceFile: MarkdownFileInfo["file"]): Promise<string> {
    return this.insert.formatDriveItemMarkdown(item, sourceFile, "uploaded");
  }

  private seedDedupFromInsertedAssetNote(md5: string, driveId: string): void {
    const path = this.insert.getAssetNotePathForDriveId(driveId);
    if (path) {
      this.dedup.rememberVaultAssetNote(md5, path);
    }
  }
}

// Asks where dropped or pasted files should live. Two answers, each with what it means for the note.
class AddFilesModal extends Modal {
  private readonly objectUrls: string[] = [];
  private always = false;

  constructor(
    app: App,
    private readonly files: File[],
    private readonly kind: "dropped" | "pasted",
    private readonly onChoose: (where: "vault" | "drive", always: boolean) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("gdab-add-files-modal");
    this.titleEl.setText(this.files.length === 1 ? "Where should this file go?" : `Where should these ${this.files.length} files go?`);

    const list = contentEl.createDiv({ cls: "gdab-file-cards" });
    for (const file of this.files.slice(0, 3)) {
      const url = pictureUrlOf(file);
      renderFileCard(list, { name: file.name, mimeType: file.type, pictureUrl: url }, formatBytes(String(file.size)));
      if (url) {
        this.objectUrls.push(url);
      }
    }
    if (this.files.length > 3) {
      list.createDiv({ cls: "gdab-file-cards-more", text: `and ${this.files.length - 3} more` });
    }

    const choices = contentEl.createDiv({ cls: "gdab-choices" });
    const drive = this.addChoice(choices, "cloud-upload", "Upload to Drive", "Shown in the note, stored in your Google Drive.", "drive");
    drive.addClass("is-primary");
    this.addChoice(choices, "folder-down", "Save to vault", "Copied into your vault, as Obsidian does by itself.", "vault");

    new Setting(contentEl)
      .setClass("gdab-always-choice")
      .setName(this.kind === "pasted" ? "Always do this with pasted images" : "Always do this with dropped files")
      .setDesc("You can change it in the plugin settings.")
      .addToggle((toggle) => toggle.setValue(false).onChange((value) => {
        this.always = value;
      }));
    drive.focus();
  }

  onClose(): void {
    this.objectUrls.forEach((url) => URL.revokeObjectURL(url));
    this.contentEl.empty();
  }

  private addChoice(parent: HTMLElement, icon: string, name: string, detail: string, where: "vault" | "drive"): HTMLButtonElement {
    const button = parent.createEl("button", { cls: "gdab-choice" });
    setIcon(button.createSpan({ cls: "gdab-choice-icon", attr: { "aria-hidden": "true" } }), icon);
    button.createSpan({ cls: "gdab-choice-name", text: name });
    button.createSpan({ cls: "gdab-choice-detail", text: detail });
    button.addEventListener("click", () => {
      this.close();
      this.onChoose(where, this.always);
    });
    return button;
  }
}

/**
 * Synchronously pull the local files out of a drop's `DataTransfer`. Returns `[]` for non-file drops
 * (text, an Obsidian link, a URL) so the caller can leave Obsidian's default behavior untouched.
 */
function extractLocalFiles(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) {
    return [];
  }
  // A dropped DIRECTORY also appears in `files`, as a zero-size unreadable File — uploading it makes
  // a bogus 0-byte Drive file whose empty-content md5 can even dedup-match a real empty file. Filter
  // directories out via the items API (synchronous, must happen in this same drop tick); when the
  // items API is unavailable, keep the files as they are.
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const files = Array.from(dataTransfer.files);
  if (items.length !== files.length || items.some((item) => typeof item.webkitGetAsEntry !== "function")) {
    return files;
  }
  return files.filter((_file, i) => items[i].webkitGetAsEntry()?.isDirectory !== true);
}

// Read the panel drag payload off a drop's DataTransfer. getData is readable on drop (the
// cross-origin restriction only applies during dragover/dragenter), so other drops return "".
function readPanelDragPayload(dataTransfer: DataTransfer | null): string {
  if (!dataTransfer) {
    return "";
  }
  return dataTransfer.getData(DRIVE_PANEL_DRAG_MIME);
}

function resolvePanelDragOutMode(modifiers: PanelDragModifierState, fallback: PanelDragOutMode): PanelDragOutMode {
  if (fallback === "off") {
    return "off";
  }
  if (modifiers.metaKey || modifiers.ctrlKey) {
    return "note";
  }
  if (modifiers.altKey) {
    return "embed";
  }
  if (modifiers.shiftKey) {
    return "link";
  }
  return fallback;
}

// Pull pasted IMAGE files (screenshots, copied images) out of a paste's clipboard. Non-image file
// data and plain text/markdown/HTML pastes yield `[]`, so the caller leaves Obsidian's default paste
// alone. Clipboard screenshots arrive as the generic name "image.png"; give those a stable, sortable
// "Pasted image <timestamp>" name (like Obsidian's own) so each upload is a distinct, findable file.
function extractPastedImageFiles(clipboardData: DataTransfer | null): File[] {
  if (!clipboardData) {
    return [];
  }
  const images = Array.from(clipboardData.files).filter((file) => file.type.startsWith("image/"));
  return images.map((file, index) => renameGenericPastedImage(file, index));
}

function renameGenericPastedImage(file: File, index: number): File {
  const base = file.name.replace(/\.[^.]+$/, "");
  if (base && base.toLowerCase() !== "image") {
    return file;
  }
  const suffix = index > 0 ? `-${index + 1}` : "";
  // A new File over the same bytes — File.name is read-only, so we can't rename in place.
  return new File([file], `Pasted image ${pasteTimestamp()}${suffix}.${imageExtension(file)}`, {
    type: file.type,
  });
}

function imageExtension(file: File): string {
  const fromName = file.name.match(/\.([A-Za-z0-9]+)$/);
  if (fromName) {
    return fromName[1].toLowerCase();
  }
  const fromMime = file.type.split("/")[1];
  return fromMime ? fromMime.toLowerCase() : "png";
}

function pasteTimestamp(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, "0");
  return (
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}
