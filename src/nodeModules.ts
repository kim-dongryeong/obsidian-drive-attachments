// Desktop only. A top-level import of a Node module stops the whole plugin from loading on phones, so
// these are looked up when a desktop feature needs them.

// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
export const nodeHttp = (): typeof import("http") => require("http") as typeof import("http");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
export const nodeHttps = (): typeof import("https") => require("https") as typeof import("https");
// eslint-disable-next-line @typescript-eslint/no-require-imports -- see above
export const nodeCrypto = (): typeof import("crypto") => require("crypto") as typeof import("crypto");
