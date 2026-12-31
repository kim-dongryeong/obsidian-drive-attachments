import { setIcon } from "obsidian";
import { getDriveResultIcon, getDriveResultTypeClass } from "./driveSearchModal";

// One file as people recognize it: a small picture (or its type icon), the name, and a line of detail.
// Returns the object URL behind the picture, for the caller to revoke when the dialog closes.
export function renderFileCard(parent: HTMLElement, file: File, detail: string, name = file.name): string | null {
  const card = parent.createDiv({ cls: "gdab-file-card" });
  const picture = card.createDiv({ cls: "gdab-file-card-picture", attr: { "aria-hidden": "true" } });
  let url: string | null = null;
  if (file.type.startsWith("image/")) {
    url = URL.createObjectURL(file);
    picture.createEl("img", { attr: { src: url, alt: "" } });
  } else {
    const value = { mimeType: file.type, name: file.name };
    picture.addClass(getDriveResultTypeClass(value));
    setIcon(picture, getDriveResultIcon(value));
  }
  const text = card.createDiv({ cls: "gdab-file-card-text" });
  text.createDiv({ cls: "gdab-file-card-name", text: name });
  text.createDiv({ cls: "gdab-file-card-detail", text: detail });
  return url;
}
