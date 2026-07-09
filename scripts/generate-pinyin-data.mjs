#!/usr/bin/env node
/**
 * One-shot generator: content/pinyin-data.js from mozillazg/pinyin-data.
 *
 * Usage:
 *   node scripts/generate-pinyin-data.mjs [--coverage=8105] [--source=mozillazg]
 *   node scripts/generate-pinyin-data.mjs --local-cache=./.cache/pinyin-data
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "content", "pinyin-data.js");

const REPO_RAW = "https://raw.githubusercontent.com/mozillazg/pinyin-data";
// Pin to main branch tip at generation time; also try known tags.
const BRANCH_CANDIDATES = ["master", "main"];

const REQUIRED_OVERRIDES = new Map([
  // 重: chong (Chongqing), zhong (important)
  [0x91cd, ["chong", "zhong"]],
  // 长: chang (Changsha), zhang (grow)
  [0x957f, ["chang", "zhang"]],
  // 厦: xia (Xiamen), sha (building)
  [0x53a6, ["xia", "sha"]],
]);

const MAX_READINGS = 4;

function parseArgs(argv) {
  const opts = { coverage: 8105, source: "mozillazg", localCache: "" };
  for (const a of argv) {
    if (a.startsWith("--coverage=")) opts.coverage = Number(a.slice(11));
    else if (a.startsWith("--source=")) opts.source = a.slice(9);
    else if (a.startsWith("--local-cache=")) opts.localCache = a.slice(14);
  }
  return opts;
}

/** Tone / ü normalization → plain ASCII syllable using v for ü */
function normalizePinyin(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  // strip tone numbers if present
  s = s.replace(/[1-5]$/g, "");
  // u: legacy
  s = s.replace(/u:/g, "v");
  // precomposed tone vowels → base + map ü family to v
  const map = {
    ā: "a",
    á: "a",
    ǎ: "a",
    à: "a",
    ē: "e",
    é: "e",
    ě: "e",
    è: "e",
    ī: "i",
    í: "i",
    ǐ: "i",
    ì: "i",
    ō: "o",
    ó: "o",
    ǒ: "o",
    ò: "o",
    ū: "u",
    ú: "u",
    ǔ: "u",
    ù: "u",
    ǖ: "v",
    ǘ: "v",
    ǚ: "v",
    ǜ: "v",
    ü: "v",
    ń: "n",
    ň: "n",
    ǹ: "n",
    m̄: "m",
    ḿ: "m",
    m̀: "m",
  };
  let out = "";
  for (const ch of s) {
    out += map[ch] || ch;
  }
  // keep only a-z
  out = out.replace(/[^a-z]/g, "");
  return out;
}

function parsePinyinTxt(text) {
  /** @type {Map<number, string[]>} */
  const map = new Map();
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    // U+4E2D: zhōng,zhòng # 中
    const m = t.match(/^U\+([0-9A-Fa-f]+):\s*([^#]+)/);
    if (!m) continue;
    const cp = parseInt(m[1], 16);
    const readings = m[2]
      .split(",")
      .map((x) => normalizePinyin(x.trim()))
      .filter(Boolean);
    if (!readings.length) continue;
    const deduped = [];
    const seen = new Set();
    for (const r of readings) {
      if (seen.has(r)) continue;
      seen.add(r);
      deduped.push(r);
      if (deduped.length >= MAX_READINGS) break;
    }
    map.set(cp, deduped);
  }
  return map;
}

function parseCoverage8105(text) {
  /** @type {Set<number>} */
  const set = new Set();
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    // formats: U+4E00: ...  or U+4E00  or 4E00
    const m = t.match(/U\+([0-9A-Fa-f]+)/i) || t.match(/^([0-9A-Fa-f]{4,6})\b/);
    if (!m) continue;
    set.add(parseInt(m[1], 16));
  }
  return set;
}

function applyRequiredOverrides(readings) {
  for (const [cp, pins] of REQUIRED_OVERRIDES) {
    const existing = readings.get(cp) || [];
    const merged = [];
    const seen = new Set();
    for (const p of [...pins, ...existing]) {
      const n = normalizePinyin(p);
      if (!n || seen.has(n)) continue;
      seen.add(n);
      merged.push(n);
      if (merged.length >= MAX_READINGS) break;
    }
    readings.set(cp, merged);
  }
}

async function fetchText(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

async function resolveGithubFiles(localCache) {
  if (localCache) {
    const pinyinTxt = await fs.readFile(path.join(localCache, "pinyin.txt"), "utf8");
    const k8105 = await fs.readFile(path.join(localCache, "kMandarin_8105.txt"), "utf8");
    let commit = "local-cache";
    try {
      commit = (await fs.readFile(path.join(localCache, "COMMIT"), "utf8")).trim();
    } catch {
      /* ignore */
    }
    return {
      pinyinTxt,
      k8105,
      meta: {
        source: "mozillazg/pinyin-data",
        sourceUrl: "https://github.com/mozillazg/pinyin-data",
        commit,
        pinyinUrl: path.join(localCache, "pinyin.txt"),
        k8105Url: path.join(localCache, "kMandarin_8105.txt"),
      },
    };
  }

  let lastErr;
  for (const branch of BRANCH_CANDIDATES) {
    try {
      const pinyinUrl = `${REPO_RAW}/${branch}/pinyin.txt`;
      const k8105Url = `${REPO_RAW}/${branch}/kMandarin_8105.txt`;
      const pinyinTxt = await fetchText(pinyinUrl);
      const k8105 = await fetchText(k8105Url);
      // Best-effort commit hash via GitHub API
      let commit = branch;
      try {
        const api = await fetch(
          `https://api.github.com/repos/mozillazg/pinyin-data/commits/${branch}`
        );
        if (api.ok) {
          const j = await api.json();
          if (j && j.sha) commit = j.sha;
        }
      } catch {
        /* ignore */
      }
      return {
        pinyinTxt,
        k8105,
        meta: {
          source: "mozillazg/pinyin-data",
          sourceUrl: "https://github.com/mozillazg/pinyin-data",
          commit,
          branch,
          pinyinUrl,
          k8105Url,
        },
      };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Failed to download pinyin-data");
}

function packRows(rows) {
  /** @type {Map<string, number>} */
  const syllableIndex = new Map();
  /** @type {string[]} */
  const syllables = [];

  function idxOf(syl) {
    if (syllableIndex.has(syl)) return syllableIndex.get(syl);
    const i = syllables.length;
    syllables.push(syl);
    syllableIndex.set(syl, i);
    return i;
  }

  // stable syllable order: first appearance across sorted chars
  const mapParts = [];
  let chars = "";
  for (const row of rows) {
    chars += row.char;
    mapParts.push(row.pinyins.map((p) => idxOf(p)).join(","));
  }
  return {
    syllables,
    chars,
    map: mapParts.join(";"),
  };
}

function renderJs(packed, meta, stats) {
  const generatedAt = new Date().toISOString().slice(0, 10);
  const version = `pinyin-data:mozillazg:${meta.commit}:coverage-8105`;
  const contentHash = createHash("sha256")
    .update(packed.chars + "\n" + packed.map + "\n" + packed.syllables.join(","))
    .digest("hex")
    .slice(0, 16);

  // Escape for JS string (CHARS may contain quotes rarely — CJK only, safe)
  const sylStr = packed.syllables.join(",");
  // Use JSON.stringify for safe embedding
  const sylLit = JSON.stringify(sylStr);
  const charsLit = JSON.stringify(packed.chars);
  const mapLit = JSON.stringify(packed.map);

  return `/**
 * Auto-generated pinyin lookup for Chrome List Locator.
 *
 * DO NOT EDIT BY HAND (except regenerating via scripts/generate-pinyin-data.mjs).
 *
 * Data source: ${meta.source}
 * Source URL: ${meta.sourceUrl}
 * Source commit/hash: ${meta.commit}
 * Coverage file: kMandarin_8105.txt (通用规范汉字表 8105)
 * Generated: ${generatedAt}
 * Content fingerprint: ${contentHash}
 * Stats: chars=${stats.charCount}, syllables=${stats.syllableCount}, rawBytes≈${stats.rawBytes}
 *
 * License (summary): mozillazg/pinyin-data is MIT-licensed.
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, subject to the MIT copyright notice and permission
 * notice being included in all copies or substantial portions of the Software.
 * Full license: https://github.com/mozillazg/pinyin-data/blob/master/LICENSE
 *
 * Readings are derived from Unicode Unihan-related sources merged upstream
 * (see pinyin-data README). This file redistributes a compressed subset for
 * offline fuzzy matching only.
 */
(function (global) {
  "use strict";

  const VERSION = ${JSON.stringify(version)};
  const SYLLABLES = ${sylLit};
  const CHARS = ${charsLit};
  const MAP = ${mapLit};

  let decoded = null;

  function decode() {
    if (decoded) return decoded;
    const syllables = SYLLABLES.split(",");
    const map = new Map();
    const readingGroups = MAP.split(";");
    let i = 0;
    for (const ch of CHARS) {
      const group = readingGroups[i++] || "";
      const readings = group
        .split(",")
        .filter(Boolean)
        .map((n) => syllables[Number(n)])
        .filter(Boolean);
      if (readings.length) map.set(ch, readings);
    }
    decoded = { syllables, map };
    return decoded;
  }

  function getReadings(ch) {
    if (!ch) return null;
    const c = typeof ch === "string" ? ch : String.fromCodePoint(ch);
    return decode().map.get(c) || null;
  }

  global.ListLocatorPinyinData = {
    version: VERSION,
    getReadings,
    // test/helper
    _decode: decode,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
`;
}

function smokeCheck(readings) {
  const cases = [
    ["德", ["de"]],
    ["国", ["guo"]],
    ["重", (r) => r.includes("chong") && r.includes("zhong")],
    ["庆", ["qing"]],
    ["长", (r) => r.includes("chang") && r.includes("zhang")],
    ["沙", ["sha"]],
    ["厦", (r) => r.includes("xia") && r.includes("sha")],
    ["门", ["men"]],
  ];
  for (const [ch, expect] of cases) {
    const r = readings.get(ch.codePointAt(0)) || [];
    const ok = typeof expect === "function" ? expect(r) : expect.every((x) => r.includes(x));
    if (!ok) {
      throw new Error(`Smoke failed for ${ch}: got ${JSON.stringify(r)}`);
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.source !== "mozillazg") {
    console.error("Only --source=mozillazg is implemented in v2.1");
    process.exit(1);
  }

  console.log("Loading pinyin-data…");
  const { pinyinTxt, k8105, meta } = await resolveGithubFiles(opts.localCache);
  console.log("Source commit:", meta.commit);

  const coverage = parseCoverage8105(k8105);
  console.log("Coverage set size:", coverage.size);
  if (coverage.size < 8000) {
    console.warn("Warning: coverage set smaller than expected 8105");
  }

  const readings = parsePinyinTxt(pinyinTxt);
  applyRequiredOverrides(readings);
  smokeCheck(readings);

  const rows = [];
  for (const codePoint of [...coverage].sort((a, b) => a - b)) {
    const pinyins = readings.get(codePoint);
    if (!pinyins || !pinyins.length) continue;
    rows.push({
      codePoint,
      char: String.fromCodePoint(codePoint),
      pinyins: pinyins.slice(0, MAX_READINGS),
    });
  }

  // Ensure override chars are present even if missing from coverage file
  for (const [cp, pins] of REQUIRED_OVERRIDES) {
    if (!rows.some((r) => r.codePoint === cp)) {
      rows.push({ codePoint: cp, char: String.fromCodePoint(cp), pinyins: pins });
      rows.sort((a, b) => a.codePoint - b.codePoint);
    }
  }

  const packed = packRows(rows);
  const roughBytes =
    Buffer.byteLength(packed.chars, "utf8") +
    Buffer.byteLength(packed.map, "utf8") +
    Buffer.byteLength(packed.syllables.join(","), "utf8") +
    2048;
  let js = renderJs(packed, meta, {
    charCount: rows.length,
    syllableCount: packed.syllables.length,
    rawBytes: roughBytes,
  });
  // Rewrite header stat with actual file size
  js = js.replace(/rawBytes≈\d+/, "rawBytes≈" + Buffer.byteLength(js, "utf8"));

  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, js, "utf8");
  console.log("Wrote", OUT);
  console.log("chars:", rows.length, "syllables:", packed.syllables.length, "bytes:", Buffer.byteLength(js, "utf8"));

  // Inline decode smoke for key cities
  const vm = await import("node:vm");
  const ctx = { globalThis: {}, console };
  ctx.globalThis = ctx;
  vm.runInNewContext(js, ctx);
  const get = ctx.ListLocatorPinyinData.getReadings;
  const expectIncludes = (ch, pins) => {
    const r = get(ch) || [];
    for (const p of pins) {
      if (!r.includes(p)) throw new Error(`${ch} missing ${p}: ${JSON.stringify(r)}`);
    }
  };
  expectIncludes("德", ["de"]);
  expectIncludes("国", ["guo"]);
  expectIncludes("重", ["chong", "zhong"]);
  expectIncludes("长", ["chang", "zhang"]);
  expectIncludes("厦", ["xia", "sha"]);
  console.log("Generator smoke tests OK");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
