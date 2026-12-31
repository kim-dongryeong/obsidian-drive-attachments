// Builds the plugin against an in-memory Drive (fake-obsidian.js) into a throwaway vault, so the UI can
// be opened, photographed and tried without a Google account:
//   node scripts/demo/build.mjs <vault folder> <sample files folder>
// The sample folder holds drive.json (the Drive tree) and the files it names.
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { builtinModules } from "node:module";

const [vault, files] = process.argv.slice(2).map((p) => path.resolve(p));
const here = import.meta.dirname;
const root = path.resolve(here, "../..");
const fake = path.join(here, "fake-obsidian.js");
const out = path.join(vault, ".obsidian/plugins/drive-attachments");
fs.mkdirSync(out, { recursive: true });

await esbuild.build({
  entryPoints: [path.join(root, "src/main.ts")],
  bundle: true,
  format: "cjs",
  target: "es2022",
  outfile: path.join(out, "main.js"),
  external: ["electron", "@codemirror/state", "@codemirror/view", ...builtinModules],
  define: {
    __BUILD_ID__: '"demo"',
    __DEMO_FILES__: JSON.stringify(files),
    __UPLOAD_DELAY__: process.env.UPLOAD_DELAY ?? "900",
  },
  plugins: [{
    name: "fake-drive",
    setup(build) {
      build.onResolve({ filter: /^obsidian$/ }, ({ importer }) =>
        importer === fake ? { path: "obsidian", external: true } : { path: fake });
      build.onResolve({ filter: /^https$/ }, () => ({ path: "https", namespace: "demo" }));
      build.onLoad({ filter: /.*/, namespace: "demo" }, () => ({
        contents: `export { demoHttpsRequest as request } from ${JSON.stringify(fake)}`, resolveDir: here,
      }));
    },
  }],
});
for (const file of ["manifest.json", "styles.css"]) fs.copyFileSync(path.join(root, file), path.join(out, file));
const data = path.join(out, "data.json");
if (!fs.existsSync(data)) {
  const scope = "https://www.googleapis.com/auth/";
  fs.writeFileSync(data, JSON.stringify({
    clientId: "1-demo.apps.googleusercontent.com", clientSecret: "demo", refreshToken: "demo",
    refreshTokenStorage: "plain", accountEmail: "robin@example.com",
    grantedScopes: [`${scope}drive.file`, `${scope}drive.readonly`],
    defaultUploadFolderId: "uploads", defaultUploadFolderName: "Uploads",
  }));
}
fs.writeFileSync(path.join(vault, ".obsidian/community-plugins.json"), '["drive-attachments"]');
