import { App, ButtonComponent, Modal } from "obsidian";
import { DriveDedupHit } from "./driveDedupService";
import { DriveMetadataService } from "./driveMetadataService";
import { formatBytes } from "./byteFormat";
import { renderFileCard } from "./fileCard";

export type DriveDedupAction = "use-existing" | "upload-anyway";

export function askDriveDedupAction(
  app: App,
  hit: DriveDedupHit,
  metadata: DriveMetadataService,
  file: File,
): Promise<DriveDedupAction | null> {
  return new Promise((resolve) => {
    new DriveDedupModal(app, hit, metadata, file, resolve).open();
  });
}

class DriveDedupModal extends Modal {
  private resolved = false;
  private objectUrl: string | null = null;

  constructor(
    app: App,
    private readonly hit: DriveDedupHit,
    private readonly metadata: DriveMetadataService,
    private readonly file: File,
    private readonly resolve: (action: DriveDedupAction | null) => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    this.modalEl.addClass("gdab-dedup-modal");
    this.titleEl.setText("This file is already in your Drive");
    contentEl.empty();

    // A hit means the contents are identical, so the picture of the local file is also the picture of
    // the one in Drive. The card names the Drive copy, because that is what the note would show.
    const cards = contentEl.createDiv({ cls: "gdab-file-cards" });
    this.objectUrl = renderFileCard(cards, this.file, "", this.hit.item.name);
    const detail = cards.querySelector<HTMLElement>(".gdab-file-card-detail");
    if (detail) {
      this.renderLocation(detail);
    }
    contentEl.createEl("p", {
      cls: "gdab-dedup-explain",
      text: namesDiffer(this.hit.uploadingFileName, this.hit.item.name)
        ? `Its contents are the same as ${this.hit.uploadingFileName}, only the name is different.`
        : "The name and the contents are the same.",
    });

    const buttonRow = contentEl.createDiv({ cls: "gdab-dedup-buttons" });

    const useExistingButton = new ButtonComponent(buttonRow)
      .setButtonText("Use this file")
      .setCta()
      .onClick(() => {
        this.choose("use-existing");
      });

    new ButtonComponent(buttonRow)
      .setButtonText("Upload another copy")
      .onClick(() => {
        this.choose("upload-anyway");
      });

    new ButtonComponent(buttonRow)
      .setButtonText("Cancel")
      .onClick(() => {
        this.close();
      });

    this.scope.register([], "Enter", (evt) => {
      // Obsidian scopes see keydown before the focused element does, and returning false
      // preventDefaults it — so without this guard, Enter on a tabbed-to "Upload another copy"/"Cancel"
      // button would insert the existing link instead. Only act as the modal-wide default.
      if (evt.target instanceof HTMLButtonElement && evt.target !== useExistingButton.buttonEl) {
        return;
      }
      this.choose("use-existing");
      return false;
    });
    useExistingButton.buttonEl.focus();
  }

  onClose(): void {
    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
    }
    this.contentEl.empty();
    this.resolveOnce(null);
  }

  private choose(action: DriveDedupAction): void {
    this.resolveOnce(action);
    this.close();
  }

  private resolveOnce(action: DriveDedupAction | null): void {
    if (this.resolved) {
      return;
    }
    this.resolved = true;
    this.resolve(action);
  }

  private renderLocation(el: HTMLElement): void {
    const show = (path?: string | null): void => {
      el.setText([path?.split("/").join(" / "), this.hit.size ? formatBytes(this.hit.size) : null].filter(Boolean).join(", "));
    };
    show(this.hit.drivePath);
    if (!this.hit.drivePath && this.hit.parents?.length) {
      void this.metadata.resolveDrivePathByParents(this.hit.parents).then(show, () => undefined);
    }
  }
}

function namesDiffer(left: string, right: string): boolean {
  return left.trim().normalize("NFC") !== right.trim().normalize("NFC");
}
