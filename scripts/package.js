import { mkdir, readFile, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));
if (manifest.version !== pkg.version) {
  throw new Error(`Version mismatch: manifest.json ${manifest.version} vs package.json ${pkg.version}`);
}

const out = `dist/${pkg.name}-${manifest.version}.zip`;
const include = ["manifest.json", "src", "popup", "icons", "LICENSE"];

await mkdir("dist", { recursive: true });
await rm(out, { force: true });
execFileSync("zip", ["-r", "-X", out, ...include, "-x", "*.svg", "*.DS_Store"], { stdio: "inherit" });
console.log(`Packaged ${out}`);
