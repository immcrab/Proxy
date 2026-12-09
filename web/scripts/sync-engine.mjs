// Copies the browser runtime the proxy engine needs into public/.
// GitHub Pages can only serve static files, so these ship with the site.
import { cp, mkdir, access } from "node:fs/promises";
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

console.log("Engine files synced.");
