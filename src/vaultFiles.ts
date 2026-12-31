import { App, CachedMetadata, FileSystemAdapter, ReferenceCache, TFile } from "obsidian";
import { PREVIEW_LANG } from "./codeBlockLang";
import { BufferUploadSource, UploadSource } from "./driveUploadService";

// Files Obsidian (or a plugin) opens and edits itself. In Drive they would stop working.
const STAYS_IN_VAULT = new Set(["md", "canvas", "base", "excalidraw", "js", "css"]);
// Everything that can point at a file by its path. Read as text to find uses Obsidian does not report.
const TEXT_EXTENSIONS = new Set(["md", "canvas", "base"]);

export function canLiveInDrive(app: App, file: TFile): boolean {
  if (STAYS_IN_VAULT.has(file.extension.toLowerCase())) {
    return false;
  }
  return !readDriveId(app.metadataCache.getFileCache(file));
}

export interface FileReference {
  kind: "embed" | "link";
  original: string;
  label: string | null;
  start: number;
  end: number;
}

export interface VaultFile {
  file: TFile;
  // Notes that show or link the file in their text, so they can be updated.
  notes: TFile[];
  // Why the file has to stay, or null when it can move.
  blocker: string | null;
}

export interface VaultScan {
  files: VaultFile[];
  // Files no note or canvas mentions. They are only counted, never touched.
  unused: TFile[];
}

export async function scanVaultFiles(app: App): Promise<VaultScan> {
  const candidates = app.vault.getFiles().filter((file) => canLiveInDrive(app, file));
  const names = new NameIndex(candidates.map((file) => file.name));
  const found = new Map<string, VaultFile>();
  // File name → the first place that mentions it other than as a link or picture in its text.
  const mentioned = new Map<string, string>();

  for (const source of app.vault.getFiles()) {
    if (!TEXT_EXTENSIONS.has(source.extension.toLowerCase())) {
      continue;
    }
    const cache = app.metadataCache.getFileCache(source);
    // A Drive-link note repeats the name of its Drive file. That is a description, not a use.
    if (readDriveId(cache)) {
      continue;
    }
    let text = await app.vault.cachedRead(source);
    if (source.extension.toLowerCase() === "md" && cache && !isDrawing(cache)) {
      const references = resolveReferences(app, source, cache);
      for (const { target, reference, subpath, inTable } of references) {
        const entry = found.get(target.path) ?? { file: target, notes: [], blocker: null };
        found.set(target.path, entry);
        if (!entry.notes.includes(source)) {
          entry.notes.push(source);
        }
        if (subpath) {
          entry.blocker = `“${source.basename}” points to a place inside this file`;
        } else if (inTable && reference.kind === "embed") {
          entry.blocker = `“${source.basename}” shows it in a table, where a Drive preview can't appear`;
        }
      }
      text = withoutSpans(text, references.map(({ reference }) => reference));
    }
    for (const name of names.mentionedIn(text)) {
      if (!mentioned.has(name)) {
        mentioned.set(name, source.basename);
      }
    }
  }

  const unused: TFile[] = [];
  for (const file of candidates) {
    const entry = found.get(file.path);
    const place = mentioned.get(normalizeName(file.name));
    const blocker = place === undefined ? null : `“${place}” uses it in a way that only works with a file in your vault`;
    if (entry) {
      entry.blocker ??= blocker;
    } else if (blocker) {
      found.set(file.path, { file, notes: [], blocker });
    } else {
      unused.push(file);
    }
  }
  return { files: [...found.values()].sort((a, b) => b.file.stat.size - a.file.stat.size), unused };
}

// True when a note other than the ones just updated points at the file, or something written since the
// scan mentions it.
export async function isStillUsed(app: App, file: TFile, updated: TFile[], scannedAt: number): Promise<boolean> {
  for (const [source, targets] of Object.entries(app.metadataCache.resolvedLinks)) {
    if (targets[file.path] && !updated.some((note) => note.path === source)) {
      return true;
    }
  }
  return isMentioned(app, file, { since: scannedAt });
}

// Uses that Obsidian does not list as links: canvases, bases, properties, HTML, drawings.
export async function isMentioned(
  app: App,
  file: TFile,
  { except, since = 0 }: { except?: TFile; since?: number },
): Promise<boolean> {
  const names = new NameIndex([file.name]);
  for (const source of app.vault.getFiles()) {
    if (source === except || source.stat.mtime < since || !TEXT_EXTENSIONS.has(source.extension.toLowerCase())) {
      continue;
    }
    if (readDriveId(app.metadataCache.getFileCache(source))) {
      continue;
    }
    if (names.mentionedIn(await app.vault.cachedRead(source)).size > 0) {
      return true;
    }
  }
  return false;
}

interface ResolvedReference {
  target: TFile;
  reference: FileReference;
  subpath: boolean;
  inTable: boolean;
}

function resolveReferences(app: App, source: TFile, cache: CachedMetadata): ResolvedReference[] {
  const tables = (cache.sections ?? []).filter((section) => section.type === "table").map((section) => section.position);
  const result: ResolvedReference[] = [];
  const add = (ref: ReferenceCache, kind: "embed" | "link"): void => {
    const [path] = ref.link.split("#");
    const target = app.metadataCache.getFirstLinkpathDest(path, source.path);
    if (!target || !canLiveInDrive(app, target)) {
      return;
    }
    const start = ref.position.start.offset;
    result.push({
      target,
      subpath: ref.link.includes("#"),
      inTable: tables.some((table) => start >= table.start.offset && start < table.end.offset),
      reference: { kind, original: ref.original, label: ref.displayText ?? null, start, end: ref.position.end.offset },
    });
  };
  cache.embeds?.forEach((ref) => add(ref, "embed"));
  cache.links?.forEach((ref) => add(ref, "link"));
  return result;
}

// Obsidian updates its link positions a moment after a note changes, and a move changes notes itself.
// Waits until the positions match the text, so an edit never lands in the wrong place.
export async function currentReferences(app: App, note: TFile, target: TFile): Promise<FileReference[]> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const text = await app.vault.read(note);
    const cache = app.metadataCache.getFileCache(note);
    if (cache) {
      const all = resolveReferences(app, note, cache);
      if (all.every(({ reference }) => text.slice(reference.start, reference.end) === reference.original)) {
        return all.filter((entry) => entry.target.path === target.path).map((entry) => entry.reference);
      }
    }
    await new Promise((resolve) => window.setTimeout(resolve, 150));
  }
  throw new Error(`“${note.basename}” keeps changing. Try again when it is not being edited`);
}

export interface TextChange {
  original: string;
  replacement: string;
}

// Swaps every reference for its Drive counterpart. Throws, changing nothing, when the text moved.
export function replaceReferences(
  text: string,
  references: FileReference[],
  drive: { id: string; name: string; url: string },
): { text: string; changes: TextChange[] } {
  let result = text;
  const changes: TextChange[] = [];
  for (const reference of [...references].sort((a, b) => b.start - a.start)) {
    if (result.slice(reference.start, reference.end) !== reference.original) {
      throw new Error("The note changed while its files were being moved");
    }
    const replacement = reference.kind === "embed"
      ? fitPreview(result, reference.start, reference.end, previewLines(drive.id, widthOf(reference.original)))
      : `[${escapeLabel(reference.label || drive.name)}](${drive.url})`;
    result = result.slice(0, reference.start) + replacement + result.slice(reference.end);
    changes.unshift({ original: reference.original, replacement });
  }
  return { text: result, changes };
}

export function previewLines(id: string, width = 480): string[] {
  return ["```" + PREVIEW_LANG, id, `width: ${width}`, "```"];
}

// A preview is a code block of several lines. In a quote, a callout or a list every line has to carry the
// same start as its surroundings, or the block falls out of it.
export function fitPreview(text: string, start: number, end: number, lines: string[]): string {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const before = text.slice(lineStart, start);
  const quote = /^[\s>]*/.exec(before)?.[0] ?? "";
  const marker = /^(?:[-*+]|\d+[.)])\s+/.exec(before.slice(quote.length))?.[0] ?? "";
  const prefix = quote + " ".repeat(marker.length);
  const startsLine = before.slice(quote.length + marker.length) === "";
  const nextBreak = text.indexOf("\n", end);
  const after = text.slice(end, nextBreak === -1 ? text.length : nextBreak);
  return (startsLine ? "" : `\n${prefix}`) + lines.join(`\n${prefix}`) + (after.trim() === "" ? "" : `\n${prefix}`);
}

// Puts the original text back. Returns null when the note no longer holds what the move wrote.
export function restoreReferences(text: string, changes: TextChange[]): string | null {
  let result = text;
  let from = 0;
  for (const { original, replacement } of changes) {
    const at = result.indexOf(replacement, from);
    if (at === -1) {
      return null;
    }
    result = result.slice(0, at) + original + result.slice(at + replacement.length);
    from = at + original.length;
  }
  return result;
}

// ![[photo.png|300]] and ![caption|300](photo.png) show the picture 300 wide.
function widthOf(original: string): number | undefined {
  const match = /\|\s*(\d+)(?:x\d+)?\s*\](?:\]|\()/.exec(original);
  return match ? Number(match[1]) : undefined;
}

function escapeLabel(label: string): string {
  return label.replace(/[[\]\\]/g, "\\$&").replace(/\n/g, " ");
}

function withoutSpans(text: string, spans: Array<{ start: number; end: number }>): string {
  let result = "";
  let from = 0;
  for (const { start, end } of [...spans].sort((a, b) => a.start - b.start)) {
    result += text.slice(from, Math.max(from, start)) + "\n";
    from = Math.max(from, end);
  }
  return result + text.slice(from);
}

function normalizeName(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

const DRIVE_LINK = /\[(?:\\.|[^\]\\\n])*\]\(https:\/\/(?:drive|docs)\.google\.com\/[^)\s]*\)/g;

// Finds which of many file names occur in a text, looking only where one of their extensions appears.
export class NameIndex {
  private readonly byExtension = new Map<string, string[]>();
  private readonly pattern: RegExp | null;

  constructor(names: string[]) {
    for (const name of new Set(names.map(normalizeName))) {
      const extension = name.slice(name.lastIndexOf("."));
      this.byExtension.set(extension, [...(this.byExtension.get(extension) ?? []), name]);
    }
    const extensions = [...this.byExtension.keys()].sort((a, b) => b.length - a.length);
    this.pattern = extensions.length > 0
      ? new RegExp(extensions.map((extension) => extension.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "gu")
      : null;
  }

  mentionedIn(source: string): Set<string> {
    const found = new Set<string>();
    // A link to Drive may well be named after its file. It does not need the copy in the vault.
    const text = source.replace(DRIVE_LINK, "");
    this.collect(normalizeName(text), found);
    if (text.includes("%")) {
      this.collect(normalizeName(text.replace(/(?:%[0-9a-f]{2})+/gi, decodeOrKeep)), found);
    }
    return found;
  }

  private collect(text: string, found: Set<string>): void {
    if (!this.pattern) {
      return;
    }
    for (const match of text.matchAll(this.pattern)) {
      const end = match.index + match[0].length;
      for (const name of this.byExtension.get(match[0]) ?? []) {
        const start = end - name.length;
        if (start >= 0 && text.startsWith(name, start) && !/[\p{L}\p{N}]/u.test(text.charAt(start - 1))) {
          found.add(name);
        }
      }
    }
  }
}

function decodeOrKeep(encoded: string): string {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

function readDriveId(cache: CachedMetadata | null): string | null {
  const id: unknown = cache?.frontmatter?.drive_id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

// Excalidraw keeps its drawings in Markdown files whose links it reads itself.
function isDrawing(cache: CachedMetadata): boolean {
  return cache.frontmatter?.["excalidraw-plugin"] !== undefined;
}

// Reads a vault file piece by piece, so a video of several gigabytes never has to fit in memory.
class DiskUploadSource implements UploadSource {
  constructor(private readonly path: string, readonly size: number) {}

  async readChunk(start: number, end: number): Promise<ArrayBuffer> {
    // eslint-disable-next-line @typescript-eslint/no-require-imports -- desktop only; a top-level import would stop the plugin from loading on phones
    const { promises } = require("fs") as typeof import("fs");
    const handle = await promises.open(this.path, "r");
    try {
      const bytes = new Uint8Array(end - start);
      let filled = 0;
      while (filled < bytes.length) {
        const { bytesRead } = await handle.read(bytes, filled, bytes.length - filled, start + filled);
        if (bytesRead === 0) {
          throw new Error("The file changed while it was being read");
        }
        filled += bytesRead;
      }
      return bytes.buffer;
    } finally {
      await handle.close();
    }
  }
}

export async function openVaultFile(app: App, file: TFile): Promise<UploadSource> {
  const adapter = app.vault.adapter;
  return adapter instanceof FileSystemAdapter
    ? new DiskUploadSource(adapter.getFullPath(file.path), file.stat.size)
    : new BufferUploadSource(await app.vault.readBinary(file));
}
