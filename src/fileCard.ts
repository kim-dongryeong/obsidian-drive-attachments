import { setIcon } from "obsidian";
import { getDriveResultIcon, getDriveResultTypeClass } from "./driveSearchModal";

// One file as people recognize it: a small picture (or its type icon), the name, and a line of detail.
// Returns the detail line, for text that arrives later.
export function renderFileCard(
  parent: HTMLElement,
  file: { name: string; mimeType: string; pictureUrl?: string | null },
  detail: string,
): HTMLElement {
  const card = parent.createDiv({ cls: "gdab-file-card" });
  const picture = card.createDiv({ cls: "gdab-file-card-picture", attr: { "aria-hidden": "true" } });
  if (file.pictureUrl) {
    picture.createEl("img", { attr: { src: file.pictureUrl, alt: "", loading: "lazy" } });
  } else {
    picture.addClass(getDriveResultTypeClass(file));
    setIcon(picture, getDriveResultIcon(file));
  }
  const text = card.createDiv({ cls: "gdab-file-card-text" });
  text.createDiv({ cls: "gdab-file-card-name", text: file.name });
  return text.createDiv({ cls: "gdab-file-card-detail", text: detail });
}

// The caller revokes the URL when its dialog closes.
export function pictureUrlOf(file: File): string | null {
  return file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
}
