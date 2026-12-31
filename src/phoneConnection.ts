import { App } from "obsidian";
import { DRIVE_FULL_SCOPE, DRIVE_METADATA_READONLY_SCOPE, DRIVE_READONLY_SCOPE, DRIVE_FILE_SCOPE } from "./driveScopes";

export const PHONE_CONNECT_ACTION = "drive-attachments";
const STORAGE_KEY = "drive-attachments-connection";
const SCOPES = [DRIVE_FILE_SCOPE, DRIVE_READONLY_SCOPE, DRIVE_METADATA_READONLY_SCOPE, DRIVE_FULL_SCOPE];

// Google signs a desktop app in through a page on the same computer, which a phone can't do. So a phone
// borrows the connection of a computer, handed over as a QR code or a copied link.
export interface PhoneConnection {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  scopes: string[];
  email: string;
}

export function encodeConnection(connection: PhoneConnection): string {
  const { clientId, clientSecret, refreshToken, scopes, email } = connection;
  const granted = SCOPES.map((scope, index) => (scopes.includes(scope) ? index : "")).join("");
  const bytes = new TextEncoder().encode(JSON.stringify([1, clientId, clientSecret, refreshToken, granted, email]));
  const code = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `obsidian://${PHONE_CONNECT_ACTION}?connect=${code}`;
}

// Accepts the whole link or only its code. Returns null for anything else.
export function decodeConnection(text: string): PhoneConnection | null {
  const code = /(?:connect=)?([\w-]{40,})\s*$/.exec(text.trim())?.[1];
  if (!code) {
    return null;
  }
  try {
    const binary = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
    const parts: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0))));
    if (!Array.isArray(parts) || parts[0] !== 1 || parts.length !== 6 || !parts.slice(1).every((part) => typeof part === "string")) {
      return null;
    }
    const [clientId, clientSecret, refreshToken, granted, email] = parts.slice(1) as string[];
    return clientId && clientSecret && refreshToken
      ? { clientId, clientSecret, refreshToken, scopes: [...granted].map((index) => SCOPES[Number(index)]).filter(Boolean), email }
      : null;
  } catch {
    return null;
  }
}

// The connection stays on this device. In data.json it would travel to the other devices through sync,
// readable, and overwrite the connection of the computer.
export function loadConnection(app: App): PhoneConnection | null {
  const secrets = secretStorage(app);
  const saved: unknown = secrets ? secrets.getSecret(STORAGE_KEY) : app.loadLocalStorage(STORAGE_KEY);
  return typeof saved === "string" && saved ? decodeConnection(saved) : null;
}

export function saveConnection(app: App, connection: PhoneConnection | null): void {
  const value = connection ? encodeConnection(connection) : "";
  const secrets = secretStorage(app);
  if (secrets) {
    secrets.setSecret(STORAGE_KEY, value);
  } else {
    app.saveLocalStorage(STORAGE_KEY, value || null);
  }
}

// Obsidian 1.11.4 and later.
function secretStorage(app: App): { getSecret(id: string): string | null; setSecret(id: string, value: string): void } | null {
  return (app as { secretStorage?: { getSecret(id: string): string | null; setSecret(id: string, value: string): void } }).secretStorage ?? null;
}
