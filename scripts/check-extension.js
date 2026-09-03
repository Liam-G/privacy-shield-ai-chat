import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.background.type, "module");
assert.equal(manifest.host_permissions, undefined);
assert.match(manifest.content_security_policy.extension_pages, /script-src 'self'/);
assert.doesNotMatch(manifest.content_security_policy.extension_pages, /unsafe-(?:inline|eval)/);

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

const sourceFiles = ["src/anonymizer.js", "src/background.js", "src/content.js", "src/page-bridge.js", "popup/popup.js"];
for (const path of sourceFiles) {
  const source = await readFile(path, "utf8");
  assert.doesNotMatch(source, /\beval\s*\(|\bnew\s+Function\b|\.innerHTML\s*=|document\.write\s*\(/, `${path} contains a dangerous JavaScript sink`);
}

console.log(`Manifest is valid and ${referenced.size} referenced assets exist.`);
