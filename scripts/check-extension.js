import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const pkg = JSON.parse(await readFile("package.json", "utf8"));

assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.version, pkg.version, "manifest.json and package.json versions must match");
assert.equal(manifest.background.type, "module");
assert.equal(manifest.host_permissions, undefined);
assert.match(manifest.content_security_policy.extension_pages, /script-src 'self'/);
assert.doesNotMatch(manifest.content_security_policy.extension_pages, /unsafe-(?:inline|eval)/);

const expectedMatches = [
  "https://chatgpt.com/*",
  "https://chat.openai.com/*",
  "https://claude.ai/*",
  "https://gemini.google.com/*",
  "https://chat.mistral.ai/*"
];
assert.equal(manifest.content_scripts.length, 2);
for (const script of manifest.content_scripts) {
  for (const match of expectedMatches) {
    assert.ok(script.matches.includes(match), `content_scripts (${script.world}) missing match ${match}`);
  }
}

const referenced = new Set([
  manifest.background.service_worker,
  manifest.action.default_popup,
  ...Object.values(manifest.icons),
  ...manifest.content_scripts.flatMap((script) => [...(script.js || []), ...(script.css || [])])
]);
for (const path of referenced) await access(path);

const popup = await readFile(manifest.action.default_popup, "utf8");
for (const match of popup.matchAll(/(?:src|href)="([^"]+)"/g)) {
  if (!match[1].startsWith("#")) await access(`popup/${match[1]}`);
}

const srcFiles = (await readdir("src")).filter((name) => name.endsWith(".js")).map((name) => `src/${name}`);
const popupFiles = (await readdir("popup")).filter((name) => name.endsWith(".js")).map((name) => `popup/${name}`);
const sourceFiles = [...srcFiles, ...popupFiles];

for (const path of sourceFiles) {
  const source = await readFile(path, "utf8");
  assert.doesNotMatch(
    source,
    /\beval\s*\(|\bnew\s+Function\b|\.innerHTML\s*=|document\.write\s*\(/,
    `${path} contains a dangerous JavaScript sink`
  );
}

console.log(`Manifest v${manifest.version} is valid, ${referenced.size} referenced assets exist, and ${sourceFiles.length} JS files passed sink checks.`);
