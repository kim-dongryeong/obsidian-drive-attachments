// Demo build only (see build.mjs): the real Obsidian API, except that every Google request is answered
// by an in-memory Drive. It lets the real plugin run without an account, for screenshots and UI work.
const real = require("obsidian");
// The plain Node lookup, because Obsidian refuses these to plugins while it emulates a phone.
const node = window.require;
const fs = node("fs");
const path = node("path");
const http = node("http");
const crypto = node("crypto");

const DIR = __DEMO_FILES__;
const FOLDER = "application/vnd.google-apps.folder";
const TYPES = {
  jpg: "image/jpeg", png: "image/png", pdf: "application/pdf", mp4: "video/mp4", mp3: "audio/mpeg",
  gdoc: "application/vnd.google-apps.document", gsheet: "application/vnd.google-apps.spreadsheet",
  gslides: "application/vnd.google-apps.presentation", zip: "application/zip",
};
const files = new Map();
const bytes = new Map(); // id → Buffer, or a path on disk
let nextId = 1;

function add(parent, name, extra = {}) {
  const ext = name.split(".").pop();
  const id = extra.id ?? `demo${String(nextId++).padStart(4, "0")}`;
  const native = ["gdoc", "gsheet", "gslides"].includes(ext);
  const mimeType = extra.mimeType ?? TYPES[ext] ?? FOLDER;
  files.set(id, {
    id, name: native ? name.slice(0, -ext.length - 1) : name, mimeType, parents: parent ? [parent] : [],
    trashed: false, starred: false, shared: false, ownedByMe: true,
    modifiedTime: "2026-09-14T09:20:00.000Z",
    owners: [{ displayName: "Robin Vale", emailAddress: "robin@example.com" }],
    webViewLink: `https://drive.google.com/${mimeType === FOLDER ? "drive/folders" : "file/d"}/${id}`,
    ...extra,
  });
  return id;
}

function seed() {
  const { root, items } = JSON.parse(fs.readFileSync(path.join(DIR, "drive.json"), "utf8"));
  add(null, root, { id: "rootid", mimeType: FOLDER });
  const walk = (parent, list) => {
    for (const { name, children, file, ...extra } of list) {
      const id = add(parent, name, extra);
      if (file) {
        const full = path.join(DIR, file);
        bytes.set(id, full);
        const thumbnail = file.replace(/\.\w+$/, ".thumb.jpg");
        if (fs.existsSync(path.join(DIR, thumbnail))) setThumbnail(id, path.join(DIR, thumbnail));
        files.get(id).size ??= String(fs.statSync(full).size);
        files.get(id).md5Checksum = md5(fs.readFileSync(full));
      }
      if (children) walk(id, children);
    }
  };
  walk("rootid", items);
}

const thumbnails = new Map();
function setThumbnail(id, file) {
  thumbnails.set(id, file);
  files.get(id).thumbnailLink = `https://lh3.googleusercontent.com/demo/${id}=s220`;
}
const md5 = (buffer) => crypto.createHash("md5").update(buffer).digest("hex");
const readBytes = (id) => {
  const value = bytes.get(id);
  return typeof value === "string" ? fs.readFileSync(value) : value ?? Buffer.alloc(0);
};

// Drive's query language, as far as the plugin uses it.
function matcher(q) {
  const tests = [];
  const expression = q.replace(
    /'((?:[^'\\]|\\.)*)' in (parents|owners)|(\w+) (contains|!=|=) (?:'((?:[^'\\]|\\.)*)'|(true|false))/g,
    (_all, member, list, field, operator, text, flag) => {
      const value = (member ?? text ?? "").replace(/\\(.)/g, "$1");
      tests.push((f) => {
        if (list === "parents") return f.parents.includes(value === "root" ? "rootid" : value);
        if (list === "owners") return f.ownedByMe;
        if (field === "sharedWithMe") return !f.ownedByMe;
        if (flag) return Boolean(f[field]) === (flag === "true");
        if (operator === "contains") return f.name.toLowerCase().includes(value.toLowerCase());
        return (f[field].toLowerCase() === value.toLowerCase()) === (operator === "=");
      });
      return ` T(${tests.length - 1}) `;
    },
  );
  const js = expression.replace(/\band\b/g, "&&").replace(/\bor\b/g, "||").replace(/\bnot\b/g, "!");
  const run = new Function("T", `return ${js || "true"}`);
  return (f) => run((index) => tests[index](f));
}

function store(metadata, data) {
  const id = add(metadata.parents?.[0] === "root" ? "rootid" : metadata.parents?.[0] ?? "rootid", metadata.name, {
    mimeType: metadata.mimeType, modifiedTime: new Date().toISOString(),
  });
  if (data) {
    bytes.set(id, data);
    Object.assign(files.get(id), { size: String(data.length), md5Checksum: md5(data) });
    // A dropped sample file already has a thumbnail next to it.
    const thumbnail = path.join(DIR, metadata.name.replace(/\.\w+$/, ".thumb.jpg"));
    if (fs.existsSync(thumbnail)) setThumbnail(id, thumbnail);
  }
  changes.push(id);
  return files.get(id);
}

const changes = [];
const sessions = new Map();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reply = (status, body, headers = {}) => {
  const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body ?? {}));
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.length);
  const text = Buffer.isBuffer(body) ? "" : buffer.toString("utf8");
  return { status, headers, arrayBuffer, text, get json() { return JSON.parse(text); } };
};

async function answer({ url: rawUrl, method = "GET", body, headers }) {
  const url = new URL(rawUrl);
  const params = url.searchParams;
  if (url.hostname === "lh3.googleusercontent.com") {
    const id = url.pathname.split("/").pop().split("=")[0];
    return reply(200, fs.readFileSync(thumbnails.get(id)), { "content-type": "image/jpeg" });
  }
  if (url.hostname === "oauth2.googleapis.com") {
    return reply(200, { access_token: "demo", expires_in: 3600 });
  }
  if (url.hostname === "demo.invalid") {
    // Resumable upload: one PUT per chunk.
    const session = sessions.get(url.pathname);
    session.chunks.push(Buffer.from(body));
    await wait(__UPLOAD_DELAY__);
    const received = session.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    return received < session.size
      ? reply(308, "", { Range: `bytes=0-${received - 1}` })
      : reply(200, store(session.metadata, Buffer.concat(session.chunks)));
  }
  if (url.pathname.startsWith("/upload/")) {
    if (params.get("uploadType") === "resumable") {
      const key = `/${sessions.size + 1}`;
      sessions.set(key, { metadata: JSON.parse(body), size: Number(headers["X-Upload-Content-Length"]), chunks: [] });
      return reply(200, "", { location: `https://demo.invalid${key}` });
    }
    const raw = Buffer.from(body);
    const boundary = `--${/boundary=(\S+)/.exec(headers["Content-Type"])[1]}`;
    const start = (from) => raw.indexOf("\r\n\r\n", from) + 4;
    const first = start(0);
    const second = raw.indexOf(boundary, first);
    const dataStart = start(second);
    await wait(__UPLOAD_DELAY__);
    return reply(200, store(
      JSON.parse(raw.subarray(first, second).toString("utf8")),
      Buffer.from(raw.subarray(dataStart, raw.lastIndexOf(`\r\n${boundary}--`))),
    ));
  }
  const parts = url.pathname.replace("/drive/v3/", "").split("/");
  if (parts[0] === "about") {
    return reply(200, {
      user: { emailAddress: "robin@example.com", displayName: "Robin Vale" },
      folderColorPalette: ["#ac725e", "#d06b64", "#f83a22", "#fa573c", "#ff7537", "#ffad46", "#42d692", "#16a765", "#7bd148", "#b3dc6c", "#fbe983", "#fad165", "#92e1c0", "#9fe1e7", "#9fc6e7", "#4986e7", "#9a9cff", "#b99aff", "#8f8f8f", "#cabdbf", "#cca6ac", "#f691b2", "#cd74e6", "#a47ae2"],
    });
  }
  if (parts[0] === "drives") return reply(200, { drives: [{ id: "shared1", name: "Trail club" }] });
  if (parts[0] === "changes") {
    if (parts[1]) return reply(200, { startPageToken: "0" });
    const from = Number(params.get("pageToken"));
    return reply(200, {
      newStartPageToken: String(changes.length),
      changes: changes.slice(from).map((id) => ({ fileId: id, removed: !files.has(id), file: files.get(id) })),
    });
  }
  if (!parts[1]) {
    if (method === "POST") return reply(200, store(JSON.parse(body)));
    const list = [...files.values()].filter((f) => f.id !== "rootid").filter(matcher(params.get("q") ?? ""));
    const order = params.get("orderBy") ?? "";
    list.sort((a, b) => order.includes("desc")
      ? b.modifiedTime.localeCompare(a.modifiedTime)
      : (b.mimeType === FOLDER) - (a.mimeType === FOLDER) || a.name.localeCompare(b.name));
    return reply(200, { files: list });
  }
  const id = parts[1] === "root" ? "rootid" : parts[1];
  const file = files.get(id);
  if (!file) return reply(404, { error: { code: 404, message: "File not found" } });
  if (method === "DELETE") {
    files.delete(id);
    changes.push(id);
    return reply(204, "");
  }
  if (method === "PATCH") {
    Object.assign(file, JSON.parse(body || "{}"));
    if (params.get("addParents")) file.parents = [params.get("addParents")];
    changes.push(id);
    return reply(200, file);
  }
  if (params.get("alt") === "media") return reply(200, readBytes(id), { "content-type": file.mimeType });
  return reply(200, file);
}

seed();
window.demoDrive = { files, folderOf: (name) => {
  const file = [...files.values()].reverse().find((f) => f.name === name);
  return file && files.get(file.parents[0])?.name;
} };

// Video streams through the plugin's own local proxy, which calls https.request: serve that from disk.
const media = http.createServer((request, response) => {
  const id = new URL(request.url, "http://x").pathname.split("/").pop();
  const data = readBytes(id);
  const range = /bytes=(\d+)-(\d*)/.exec(request.headers.range ?? "");
  const start = range ? Number(range[1]) : 0;
  const end = range?.[2] ? Number(range[2]) : data.length - 1;
  response.writeHead(range ? 206 : 200, {
    "Content-Type": files.get(id)?.mimeType ?? "application/octet-stream", "Accept-Ranges": "bytes",
    "Content-Length": end - start + 1, ...(range && { "Content-Range": `bytes ${start}-${end}/${data.length}` }),
  });
  response.end(data.subarray(start, end + 1));
});
const listening = new Promise((resolve) => media.listen(0, "127.0.0.1", () => resolve(media.address().port)));
let mediaPort = 0;
void listening.then((port) => { mediaPort = port; });

// Own properties, because the bundler copies only those.
for (const key of Object.keys(real)) exports[key] = real[key];
exports.requestUrl = (request) => answer(typeof request === "string" ? { url: request } : request);
exports.demoHttpsRequest = (url, options, callback) =>
  http.request(`http://127.0.0.1:${mediaPort}${url.pathname}`, options, callback);
