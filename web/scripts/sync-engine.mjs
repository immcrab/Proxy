// Copies the browser runtime the proxy engine needs into public/.
// GitHub Pages can only serve static files, so these ship with the site.
import { cp, mkdir, access, readFile, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const jobs = [
  {
    from: "@mercuryworkshop/scramjet/dist",
    to: "public/scram",
    files: ["scramjet.js", "scramjet.wasm"],
  },
  {
    from: "@mercuryworkshop/scramjet-controller/dist",
    to: "public/controller",
    files: ["controller.api.js", "controller.sw.js", "controller.inject.js"],
  },
  {
    from: "@mercuryworkshop/scramjet-utils/dist",
    to: "public/utils",
    files: ["scramjet-utils.js"],
  },
  {
    from: "@mercuryworkshop/bare-transport/dist",
    to: "public/baremod",
    files: ["index.mjs"],
  },
];

for (const job of jobs) {
  const source = path.join(root, "node_modules", job.from);
  const target = path.join(root, job.to);
  await mkdir(target, { recursive: true });
  for (const file of job.files) {
    await access(path.join(source, file), constants.R_OK).catch(() => {
      throw new Error(`Missing engine file: ${path.join(source, file)}. Run npm install first.`);
    });
    await cp(path.join(source, file), path.join(target, file));
  }
}

// Bare v3 sends repeated Set-Cookie headers as an array in x-bare-headers.
// Scramjet 2.1.0 only parses a string, so every response cookie was dropped.
// That breaks Google sign-in (__Host-GAPS) and Fastly challenges (_fs_ch_st).
// Patch the bundled cookie parser to walk an array of cookie strings.
const scramjetPath = path.join(root, "public", "scram", "scramjet.js");
const parseCookiesMarker = "let s=function(e){return n(e)?[e].map(";
const parseCookiesPatched =
  "let s=function(e){return Array.isArray(e)?e.flatMap(function(x){return s(x)}):n(e)?[e].map(";
const bundle = await readFile(scramjetPath, "utf8");
if (!bundle.includes(parseCookiesMarker)) {
  throw new Error("Could not patch Scramjet cookie parsing: marker not found.");
}
await writeFile(scramjetPath, bundle.replace(parseCookiesMarker, parseCookiesPatched));

// Scramjet-utils only attaches link handlers to anchors added after install.
// Anchors in the first HTML, including target="_blank" links, were missed and
// opened the real site outside the proxy. Attach to the first anchors too.
const utilsPath = path.join(root, "public", "utils", "scramjet-utils.js");
const linkMarker = "s=e=>{let t=()=>{this.onNewTab(e.href)};";
const linkPatched =
  "s=e=>{if(e.__sjLinkHandler)return;e.__sjLinkHandler=1;let t=()=>{this.onNewTab(e.href)};";
const loadMarker =
  'window.addEventListener("load",()=>{window.document.querySelectorAll("*").forEach(e=>e)})';
const loadPatched =
  'window.addEventListener("load",()=>{window.document.querySelectorAll("a").forEach(s)})';
const utils = await readFile(utilsPath, "utf8");
if (!utils.includes(linkMarker) || !utils.includes(loadMarker)) {
  throw new Error("Could not patch Scramjet link handling: marker not found.");
}
await writeFile(utilsPath, utils.replace(linkMarker, linkPatched).replace(loadMarker, loadPatched));

console.log("Engine files synced.");
