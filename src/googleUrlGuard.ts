// Guard for every request that attaches the Drive OAuth token as an Authorization header to a URL
// that is not one of our hard-coded https://www.googleapis.com constants. The only such dynamic URL
// is a thumbnail link, and a thumbnail link can flow from editable note frontmatter
// (`drive_thumbnail_link`), so without this check a crafted note would exfiltrate a live Drive
// access token to an arbitrary host. Only https URLs on Google-operated hosts that actually serve
// Drive content pass.
const TRUSTED_GOOGLE_HOSTS = new Set([
  "www.googleapis.com",
  "content.googleapis.com",
  "drive.google.com",
  "docs.google.com",
]);

// Weaker guard for URLs we only open/link (never authenticate): a link that can flow from note
// frontmatter (`drive_web_view_link`) must at least be a web URL — `javascript:`, `file:` and other
// custom schemes handed to window.open / an <a href> reach the OS or the renderer, not the browser.
export function isSafeHttpUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  return url.protocol === "https:" || url.protocol === "http:";
}

export function isTrustedGoogleMediaUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (TRUSTED_GOOGLE_HOSTS.has(host)) {
    return true;
  }
  // Thumbnails are served from per-user subdomains such as lh3.googleusercontent.com. Require a
  // real subdomain (".googleusercontent.com" itself or a crafted "evilgoogleusercontent.com" fails).
  return host.endsWith(".googleusercontent.com") && host.length > ".googleusercontent.com".length;
}
