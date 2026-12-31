import { type Extension } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView, MatchDecorator, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import { Editor, setIcon } from "obsidian";
import { fitBlock } from "./blockInsert";

// While a file uploads, the note holds one line of plain text where the link will go. The text is what
// makes the swap safe: it moves with the document and survives edits around it. The editor extension
// below draws that line as a small progress label, so the bookkeeping text is never seen.

// Monotonic per-session counter, so every placeholder string is unique and can be found again with
// indexOf even after the document shifts around it.
let sequence = 0;
// Uploads running in this session: number → fraction sent (null while the size of the step is unknown).
// A line left behind by a crash is not in here and stays readable text.
const progress = new Map<number, number | null>();
const labels = new Map<number, Set<HTMLElement>>();
const PATTERN = /⏳ Uploading "(.+)" to Google Drive… \[gdab-upload:(\d+)\]/g;

export function makeUploadPlaceholder(name: string): string {
  sequence += 1;
  progress.set(sequence, null);
  return `⏳ Uploading "${name}" to Google Drive… [gdab-upload:${sequence}]`;
}

function placeholderNumber(placeholder: string): number {
  return Number(placeholder.slice(placeholder.lastIndexOf(":") + 1, -1));
}

export function setUploadProgress(placeholder: string, fraction: number): void {
  const id = placeholderNumber(placeholder);
  if (!progress.has(id)) {
    return;
  }
  progress.set(id, fraction);
  labels.get(id)?.forEach((el) => paintProgress(el, fraction));
}

function finish(placeholder: string): void {
  const id = placeholderNumber(placeholder);
  progress.delete(id);
  labels.delete(id);
}

// Swap the placeholder for `replacement`. Returns false if it is no longer in the document (edited or
// removed mid-upload), so the caller can avoid losing the result. When the cursor was waiting on the
// placeholder and a preview block takes its place, the cursor goes to the line below: inside the block
// the editor would show its source instead of the picture.
export function replacePlaceholder(editor: Editor, placeholder: string, replacement: string): boolean {
  finish(placeholder);
  const value = editor.getValue();
  const start = value.indexOf(placeholder);
  if (start === -1) {
    return false;
  }
  const end = start + placeholder.length;
  const cursor = editor.posToOffset(editor.getCursor());
  const block = fitBlock(value.slice(0, start), value.slice(end), replacement);
  editor.replaceRange(block.text, editor.offsetToPos(start), editor.offsetToPos(end));
  if (cursor >= start && cursor <= end) {
    editor.setCursor(editor.offsetToPos(start + block.cursor));
  }
  return true;
}

export function removePlaceholder(editor: Editor, placeholder: string): boolean {
  finish(placeholder);
  const value = editor.getValue();
  const offset = value.indexOf(placeholder);
  if (offset === -1) {
    return false;
  }

  let start = offset;
  let end = offset + placeholder.length;
  if (value.charAt(end) === "\n") {
    end += 1;
  } else if (value.charAt(start - 1) === "\n") {
    start -= 1;
  }

  editor.replaceRange("", editor.offsetToPos(start), editor.offsetToPos(end));
  return true;
}

function paintProgress(el: HTMLElement, fraction: number | null): void {
  el.toggleClass("is-measured", fraction !== null);
  el.style.setProperty("--gdab-upload-progress", String(fraction ?? 0));
  el.querySelector(".gdab-upload-label-percent")?.setText(fraction === null ? "" : `${Math.round(fraction * 100)}%`);
}

class UploadLabel extends WidgetType {
  constructor(private readonly name: string, private readonly id: number) {
    super();
  }

  eq(other: UploadLabel): boolean {
    return other.id === this.id && other.name === this.name;
  }

  toDOM(): HTMLElement {
    const el = createSpan({ cls: "gdab-upload-label" });
    setIcon(el.createSpan({ cls: "gdab-upload-label-icon", attr: { "aria-hidden": "true" } }), "cloud-upload");
    el.createSpan({ cls: "gdab-upload-label-name", text: this.name });
    el.createSpan({ cls: "gdab-upload-label-status", text: "Uploading to Drive" });
    el.createSpan({ cls: "gdab-upload-label-percent" });
    el.createSpan({ cls: "gdab-upload-label-bar", attr: { "aria-hidden": "true" } });
    paintProgress(el, progress.get(this.id) ?? null);
    const set = labels.get(this.id) ?? new Set<HTMLElement>();
    set.add(el);
    labels.set(this.id, set);
    return el;
  }

  destroy(dom: HTMLElement): void {
    labels.get(this.id)?.delete(dom);
  }
}

const decorator = new MatchDecorator({
  regexp: PATTERN,
  decoration: ([, name, id]) =>
    progress.has(Number(id)) ? Decoration.replace({ widget: new UploadLabel(name, Number(id)) }) : null,
});

export const uploadPlaceholderExtension: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = decorator.createDeco(view);
    }

    update(update: ViewUpdate): void {
      this.decorations = decorator.updateDeco(update, this.decorations);
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
  },
);
