// Pure template logic for "Organize uploads" (GitHub issues #1 and #3): turns a template such as
// `{{folderpath}}/{{filetype}}` plus the note being dropped into, into Drive folder names below the
// default upload folder. No Obsidian or network access here, so all of it is unit-testable.

export interface UploadTemplateContext {
  // Vault path of the note receiving the file, e.g. "Video Ads/E-Com/Golli Ads.md".
  notePath: string;
  fileName: string;
  mimeType?: string;
  frontmatter?: Record<string, unknown> | null;
}

export const UPLOAD_TEMPLATE_PRESETS = {
  folderpath: "{{folderpath}}",
  rootfolder: "{{rootfolder}}",
  filetype: "{{filetype}}",
  property: "{{property:status}}",
} as const;

export const UPLOAD_TEMPLATE_CUSTOM_START = "{{folderpath}}/{{filetype}}";

const TOKEN_PATTERN = /\{\{\s*([^{}]*?)\s*\}\}/g;
const PROPERTY_PREFIX = "property:";
const SIMPLE_TOKENS = new Set(["filetype", "rootfolder", "folderpath", "notename"]);

// Returns a user-facing problem, or null when the template is usable. Empty = feature off = valid.
export function getUploadTemplateProblem(template: string): string | null {
  for (const match of template.matchAll(TOKEN_PATTERN)) {
    const token = match[1];
    if (SIMPLE_TOKENS.has(token.toLowerCase()) || getPropertyName(token)) {
      continue;
    }
    return `Unknown placeholder ${match[0]}.`;
  }
  if (/\{\{|\}\}/.test(template.replace(TOKEN_PATTERN, ""))) {
    return "A placeholder is missing its opening or closing braces.";
  }
  return null;
}

// Folder names from the upload folder downwards. Empty values simply drop out, so a note at the vault
// root (no folder) or without the property uploads straight into the level above.
export function resolveUploadFolderSegments(template: string, context: UploadTemplateContext): string[] {
  const folders = context.notePath.split("/").slice(0, -1);
  const noteFile = context.notePath.split("/").pop() ?? "";
  return template
    .replace(TOKEN_PATTERN, (_match, token: string) => {
      const property = getPropertyName(token);
      if (property) {
        return toFolderName(getPropertyText(context.frontmatter, property));
      }
      switch (token.toLowerCase()) {
        case "folderpath":
          return folders.join("/");
        case "rootfolder":
          return folders[0] ?? "";
        case "notename":
          return noteFile.replace(/\.md$/i, "");
        case "filetype":
          return getFileTypeFolder(context.fileName, context.mimeType);
        default:
          return "";
      }
    })
    .split("/")
    .map((segment) => segment.trim().normalize("NFC"))
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
}

export function getTemplateProperties(template: string): string[] {
  return Array.from(template.matchAll(TOKEN_PATTERN))
    .map((match) => getPropertyName(match[1]))
    .filter((name): name is string => name !== null);
}

// True when the destination depends on the note (its folder, name or properties). False when it depends
// only on the file, e.g. {{filetype}}: then nothing done to the note can change where the file belongs.
export function templateFollowsNote(template: string): boolean {
  return Array.from(template.matchAll(TOKEN_PATTERN)).some((match) => match[1].toLowerCase() !== "filetype");
}

// The current value of everything the template reads from the note. `signature` changes exactly when one
// of them does; `complete` is false while a property is empty (e.g. half-edited), when moving files would
// be a guess. An empty folder is fine: that is simply a note at the top of the vault.
export function readTemplateInputs(
  template: string,
  notePath: string,
  frontmatter: Record<string, unknown> | null | undefined,
): { signature: string; complete: boolean } {
  const context = { notePath, fileName: "", frontmatter };
  const values = Array.from(template.matchAll(TOKEN_PATTERN))
    .filter((match) => match[1].toLowerCase() !== "filetype")
    .map((match) => ({
      isProperty: getPropertyName(match[1]) !== null,
      value: resolveUploadFolderSegments(match[0], context).join("/"),
    }));
  return {
    signature: JSON.stringify(values.map(({ value }) => value)),
    complete: values.every(({ isProperty, value }) => !isProperty || value !== ""),
  };
}

function getPropertyName(token: string): string | null {
  if (!token.toLowerCase().startsWith(PROPERTY_PREFIX)) {
    return null;
  }
  return token.slice(PROPERTY_PREFIX.length).trim() || null;
}

function getPropertyText(frontmatter: Record<string, unknown> | null | undefined, name: string): string {
  if (!frontmatter) {
    return "";
  }
  // Obsidian treats property names case-insensitively, so `Status` satisfies {{property:status}}.
  const key = Object.keys(frontmatter).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? "" : valueToText(frontmatter[key]);
}

function valueToText(value: unknown): string {
  if (typeof value === "string") {
    const link = value.trim().match(/^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/);
    return link ? link[2] ?? link[1].split("/").pop() ?? "" : value;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    // A file lives in one folder, so the first non-empty entry of a list property decides.
    for (const entry of value as unknown[]) {
      const text = valueToText(entry).trim();
      if (text) {
        return text;
      }
    }
  }
  return "";
}

// A "/" inside a property value ("R/D") must not silently create a nested folder.
function toFolderName(value: string): string {
  const name = value.replace(/\s*[\r\n]+\s*/g, " ").replace(/\//g, "-").trim().normalize("NFC");
  return name === "." || name === ".." ? "" : name;
}

function getFileTypeFolder(fileName: string, mimeType: string | undefined): string {
  const extension = fileName.match(/[^.]\.([A-Za-z0-9]{1,10})$/)?.[1] ?? mimeType?.match(/^[^/]+\/([a-z0-9]{1,5})$/i)?.[1];
  return extension ? extension.toUpperCase() : "Other";
}
