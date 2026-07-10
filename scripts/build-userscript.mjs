#!/usr/bin/env node
/**
 * Build dist/chrome-list-locator.user.js from shared core + GM channel files.
 *
 * Usage:
 *   node scripts/build-userscript.mjs
 *   node scripts/build-userscript.mjs --check   # rebuild and fail if dist drifts
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "dist", "chrome-list-locator.user.js");

const SOURCE_FILES = [
  "content/pinyin-data.js",
  "content/fuzzy.js",
  "content/aria-listbox.js",
  "content/overlay.js",
  "content/settings-schema.js",
  "content/settings-store-gm.js",
  "content/content-core.js",
  "content/userscript-menu.js",
  "content/userscript-bootstrap.js",
];

const REPO_URL = "https://github.com/gdyan2022/chrome-list-locator";
const RAW_USER_JS =
  "https://raw.githubusercontent.com/gdyan2022/chrome-list-locator/main/dist/chrome-list-locator.user.js";

function metadataHeader(version) {
  return `// ==UserScript==
// @name         Chrome List Locator
// @namespace    ${REPO_URL}
// @version      ${version}
// @description  Searchable fuzzy/pinyin matching for long native select and ARIA listbox dropdowns.
// @license      MIT
// @homepageURL  ${REPO_URL}
// @supportURL   ${REPO_URL}/issues
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @run-at       document-idle
// @updateURL    ${RAW_USER_JS}
// @downloadURL  ${RAW_USER_JS}
// ==/UserScript==
`;
}

async function build() {
  const manifest = JSON.parse(
    await readFile(path.join(ROOT, "manifest.json"), "utf8")
  );
  const version = manifest.version;
  if (!version) throw new Error("manifest.json missing version");

  const body = [];
  for (const file of SOURCE_FILES) {
    const abs = path.join(ROOT, file);
    const text = await readFile(abs, "utf8");
    body.push(`\n/* ---- ${file} ---- */\n`);
    body.push(text.replace(/\s+$/, "") + "\n");
  }

  const output = metadataHeader(version) + body.join("\n");

  if (/\bchrome\s*\./.test(output)) {
    throw new Error("userscript output must not contain chrome.* references");
  }
  if (!/GM_getValue/.test(output)) {
    throw new Error("userscript output missing GM backend");
  }
  if (!output.includes(`// @version      ${version}`)) {
    throw new Error("userscript @version mismatch");
  }
  if (!output.includes("// ==UserScript==")) {
    throw new Error("userscript metadata header missing");
  }

  await mkdir(path.dirname(OUT), { recursive: true });
  await writeFile(OUT, output, "utf8");
  return { output, version, outPath: OUT };
}

async function main() {
  const check = process.argv.includes("--check");
  const { output, version, outPath } = await build();

  if (check) {
    let existing = "";
    try {
      existing = await readFile(outPath, "utf8");
    } catch {
      throw new Error("--check failed: dist file missing (run build first)");
    }
    if (existing !== output) {
      throw new Error(
        "--check failed: dist/chrome-list-locator.user.js is out of date; re-run build"
      );
    }
    console.log("check ok: dist matches rebuild (version " + version + ")");
    return;
  }

  console.log("Wrote", outPath);
  console.log("version", version);
  console.log("bytes", Buffer.byteLength(output, "utf8"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
