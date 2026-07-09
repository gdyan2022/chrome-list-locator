/**
 * Lightweight subsequence fuzzy matcher with optional CJK pinyin path.
 * Public API: fuzzyScore, fuzzyFilter, preparePinyin.
 * Latin-only text scoring is byte-equivalent to pre-v2.1 fuzzyScoreTextOnly path.
 */
(function (global) {
  "use strict";

  const MAX_READINGS_PER_CHAR = 4;
  const MAX_PINYIN_KEYS = 32;
  const MAX_FULL_KEY_CJK_LEN = 32;
  const MAX_TEXT_META = 2000;

  /** @type {Map<string, { fullKeys: {key:string,variantIndex:number,aliasPenalty:number}[], initialKeys: {key:string,variantIndex:number,aliasPenalty:number}[] }>} */
  const textMetaCache = new Map();
  /** @type {string[]} */
  const textMetaOrder = [];

  // ---------------------------------------------------------------------------
  // Text-only fuzzy (unchanged scoring semantics)
  // ---------------------------------------------------------------------------

  /**
   * @param {string} query
   * @param {string} text
   * @returns {number|null}
   */
  function fuzzyScoreTextOnly(query, text) {
    if (query == null || text == null) return null;
    const q = String(query).trim();
    if (q.length === 0) return 0;

    const qLower = q.toLocaleLowerCase();
    const tLower = String(text).toLocaleLowerCase();

    // Exact match
    if (tLower === qLower) return 10000 + qLower.length * 10;

    // Case-insensitive substring (continuous) bonus path
    const subIdx = tLower.indexOf(qLower);
    if (subIdx !== -1) {
      let score = 5000 + qLower.length * 20 - subIdx;
      if (subIdx === 0) score += 800;
      else if (isWordBoundary(tLower, subIdx)) score += 400;
      return score;
    }

    // Subsequence match with consecutive-run weighting
    let qi = 0;
    let score = 0;
    let consecutive = 0;
    let firstMatch = -1;
    let lastMatch = -1;

    for (let ti = 0; ti < tLower.length && qi < qLower.length; ti++) {
      if (tLower[ti] === qLower[qi]) {
        if (firstMatch === -1) firstMatch = ti;
        if (lastMatch === ti - 1) {
          consecutive += 1;
        } else {
          consecutive = 1;
        }
        score += 10 + consecutive * 15;
        if (ti === 0 || isWordBoundary(tLower, ti)) score += 25;
        lastMatch = ti;
        qi += 1;
      }
    }

    if (qi < qLower.length) return null;

    const span = lastMatch - firstMatch + 1;
    score += Math.max(0, 200 - span * 2);
    score += Math.max(0, 100 - firstMatch * 3);
    score += Math.max(0, 50 - tLower.length);

    return score;
  }

  /**
   * @param {string} text lowercased
   * @param {number} index
   */
  function isWordBoundary(text, index) {
    if (index === 0) return true;
    const prev = text[index - 1];
    return /[\s\-_/.,;:|()[\]{}]/.test(prev);
  }

  // ---------------------------------------------------------------------------
  // Pinyin helpers
  // ---------------------------------------------------------------------------

  function normalizeLatinQuery(query) {
    return String(query || "")
      .toLocaleLowerCase()
      .replace(/[\s'_-]+/g, "");
  }

  function isCjk(ch) {
    if (!ch) return false;
    const cp = ch.codePointAt(0);
    // CJK Unified Ideographs + common extensions used in UI
    return (
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x20000 && cp <= 0x2a6df) ||
      (cp >= 0xf900 && cp <= 0xfaff)
    );
  }

  function hasCjk(text) {
    const s = String(text || "");
    for (const ch of s) {
      if (isCjk(ch)) return true;
    }
    return false;
  }

  /**
   * For syllables containing v (ü), also offer u alias with aliasPenalty 40.
   * @param {string[]} readings
   * @returns {{ syl: string, aliasPenalty: number }[]}
   */
  function withVowelAliases(readings) {
    /** @type {{ syl: string, aliasPenalty: number }[]} */
    const out = [];
    const seen = new Set();
    for (const r of readings.slice(0, MAX_READINGS_PER_CHAR)) {
      if (!r) continue;
      if (!seen.has(r)) {
        seen.add(r);
        out.push({ syl: r, aliasPenalty: 0 });
      }
      if (r.includes("v")) {
        const alias = r.replace(/v/g, "u");
        if (alias !== r && !seen.has(alias)) {
          seen.add(alias);
          out.push({ syl: alias, aliasPenalty: 40 });
        }
      }
    }
    return out;
  }

  function dedupeKeyEntries(entries) {
    const seen = new Set();
    const out = [];
    for (const e of entries) {
      const sig = e.key + "\0" + e.variantIndex + "\0" + e.aliasPenalty;
      // Prefer first occurrence of same key with lower penalty
      if (seen.has(e.key)) continue;
      seen.add(e.key);
      out.push(e);
      if (out.length >= MAX_PINYIN_KEYS) break;
    }
    return out;
  }

  /**
   * Beam-expand reading combinations into keys with variant/alias metadata.
   * @param {{ type: string, readings?: {syl:string,aliasPenalty:number}[], text?: string }[]} units
   * @param {"full"|"initial"} mode
   */
  function expandReadings(units, mode) {
    /** @type {{ key: string, variantIndex: number, aliasPenalty: number }[]} */
    let keys = [{ key: "", variantIndex: 0, aliasPenalty: 0 }];
    let cjkCount = 0;
    for (const u of units) {
      if (u.type === "cjk") cjkCount += 1;
    }
    const fullPathOnlyFirst =
      mode === "full" && cjkCount > MAX_FULL_KEY_CJK_LEN;

    for (const unit of units) {
      /** @type {{ add: string, variantBoost: number, aliasPenalty: number }[]} */
      let additions;
      if (unit.type === "cjk") {
        let parts = unit.readings || [];
        if (fullPathOnlyFirst) parts = parts.slice(0, 1);
        additions = parts.map((p, i) => ({
          add: mode === "initial" ? (p.syl[0] || "") : p.syl,
          variantBoost: i,
          aliasPenalty: p.aliasPenalty || 0,
        }));
      } else {
        const t = unit.text || "";
        additions = [
          {
            add: mode === "initial" ? (t[0] || "") : t,
            variantBoost: 0,
            aliasPenalty: 0,
          },
        ];
      }
      if (!additions.length) continue;

      /** @type {{ key: string, variantIndex: number, aliasPenalty: number }[]} */
      const next = [];
      for (const prefix of keys) {
        for (const add of additions) {
          next.push({
            key: prefix.key + add.add,
            variantIndex: prefix.variantIndex + add.variantBoost,
            aliasPenalty: prefix.aliasPenalty + add.aliasPenalty,
          });
        }
      }
      // Cap beam: keep first MAX_PINYIN_KEYS unique keys
      keys = dedupeKeyEntries(next);
    }
    return keys.filter((k) => k.key.length > 0);
  }

  function buildPinyinMeta(text) {
    const data = global.ListLocatorPinyinData;
    if (!data || typeof data.getReadings !== "function") {
      return { fullKeys: [], initialKeys: [] };
    }
    /** @type {{ type: string, readings?: {syl:string,aliasPenalty:number}[], text?: string }[]} */
    const units = [];
    for (const ch of String(text || "")) {
      if (isCjk(ch)) {
        const readings = data.getReadings(ch);
        if (readings && readings.length) {
          units.push({ type: "cjk", readings: withVowelAliases(readings) });
        }
      } else if (/[a-z0-9]/i.test(ch)) {
        units.push({ type: "latin", text: ch.toLocaleLowerCase() });
      }
      // skip spaces/punct for pinyin keys
    }
    return {
      fullKeys: expandReadings(units, "full"),
      initialKeys: expandReadings(units, "initial"),
    };
  }

  function rememberTextMeta(key, meta) {
    if (textMetaCache.has(key)) {
      textMetaCache.set(key, meta);
      return;
    }
    textMetaCache.set(key, meta);
    textMetaOrder.push(key);
    while (textMetaOrder.length > MAX_TEXT_META) {
      const old = textMetaOrder.shift();
      if (old != null) textMetaCache.delete(old);
    }
  }

  function getPinyinMeta(text) {
    const key = String(text || "");
    const cached = textMetaCache.get(key);
    if (cached) return cached;
    const meta = buildPinyinMeta(key);
    rememberTextMeta(key, meta);
    return meta;
  }

  function isPinyinBoundary(key, index) {
    // Approximate syllable boundary: start, or after previous syllable end.
    // Without syllable breaks stored, treat every character start of a new letter run
    // after vowels→consonants poorly — use simple: index 0 only + after known finals
    // Design: "if (i === 0 || isPinyinBoundary(key, i))"
    // We mark boundaries at positions that could start a syllable by scanning
    // common initials; for scoring bonus only. Conservative: index 0 or after 'g'/'n'/'r' etc.
    if (index === 0) return true;
    // Heuristic: previous char is a vowel-like ending letter
    const prev = key[index - 1];
    return /[aeiouvng]/.test(prev) && /[bcdfghjklmnpqrstwxyz]/.test(key[index]);
  }

  function subsequenceRunScore(q, key) {
    let qi = 0;
    let score = 0;
    let consecutive = 0;
    let last = -1;
    for (let i = 0; i < key.length && qi < q.length; i++) {
      if (key[i] === q[qi]) {
        consecutive = last === i - 1 ? consecutive + 1 : 1;
        score += 20 + consecutive * 20;
        if (i === 0 || isPinyinBoundary(key, i)) score += 30;
        last = i;
        qi += 1;
      }
    }
    if (qi < q.length) return null;
    return Math.min(score, 900);
  }

  /**
   * Score one key set (full or initial).
   * @param {string} q
   * @param {{ key: string, variantIndex: number, aliasPenalty: number }[]} keys
   * @param {"full"|"initial"} kind
   */
  function scoreKeySet(q, keys, kind) {
    let best = null;
    const qLen = q.length;
    for (let vi = 0; vi < keys.length; vi++) {
      const entry = keys[vi];
      const key = entry.key;
      const variantPenalty =
        (entry.variantIndex || 0) * 30 + (entry.aliasPenalty || 0);
      let score = null;

      if (kind === "full") {
        if (key === q) {
          score = 4600 + Math.min(qLen, 20) * 8 - variantPenalty;
        } else if (key.startsWith(q)) {
          score = 4300 + Math.min(qLen, 20) * 8 - variantPenalty;
        } else {
          const idx = key.indexOf(q);
          if (idx !== -1) {
            if (idx === 0 || isPinyinBoundary(key, idx)) {
              score = 3950 + Math.min(qLen, 20) * 7 - idx - variantPenalty;
            } else {
              score = 3700 + Math.min(qLen, 20) * 6 - idx - variantPenalty;
            }
          } else {
            const sub = subsequenceRunScore(q, key);
            if (sub != null) score = 1600 + sub - variantPenalty;
          }
        }
      } else {
        // initial
        if (key === q) {
          score = 3400 + qLen * 80 - variantPenalty;
        } else if (key.startsWith(q)) {
          score = 3150 + qLen * 70 - variantPenalty;
        } else {
          const idx = key.indexOf(q);
          if (idx !== -1) {
            score = 2850 + qLen * 60 - idx - variantPenalty;
          } else {
            const sub = subsequenceRunScore(q, key);
            if (sub != null) score = 1200 + sub - variantPenalty;
          }
        }
      }

      if (score != null && (best == null || score > best)) best = score;
    }
    return best;
  }

  function maxScore(a, b) {
    if (a == null) return b;
    if (b == null) return a;
    return a > b ? a : b;
  }

  function pinyinScore(q, text) {
    const meta = getPinyinMeta(text);
    let best = null;
    best = maxScore(best, scoreKeySet(q, meta.fullKeys, "full"));
    best = maxScore(best, scoreKeySet(q, meta.initialKeys, "initial"));
    return best;
  }

  /**
   * @param {string} query
   * @param {string} text
   * @returns {number|null}
   */
  function fuzzyScore(query, text) {
    const original = fuzzyScoreTextOnly(query, text);
    if (original != null) return original;

    const q = normalizeLatinQuery(query);
    if (!q || !/^[a-z]+$/.test(q)) return null;
    if (!hasCjk(text)) return null;
    if (!global.ListLocatorPinyinData) return null;
    return pinyinScore(q, text);
  }

  /**
   * Warm pinyin meta cache for option labels.
   * @template T
   * @param {T[]} items
   * @param {(item: T) => string} getText
   */
  function preparePinyin(items, getText) {
    if (!global.ListLocatorPinyinData || !items) return;
    for (let i = 0; i < items.length; i++) {
      const text = getText(items[i]);
      if (hasCjk(text)) getPinyinMeta(text);
    }
  }

  /**
   * Filter and rank items by fuzzy score.
   * @template T
   * @param {string} query
   * @param {T[]} items
   * @param {(item: T) => string} getText
   * @returns {T[]}
   */
  function fuzzyFilter(query, items, getText) {
    const q = String(query || "").trim();
    if (!q) return items.slice();

    const scored = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const score = fuzzyScore(q, getText(item));
      if (score != null) scored.push({ item, score, index: i });
    }
    scored.sort((a, b) => b.score - a.score || a.index - b.index);
    return scored.map((s) => s.item);
  }

  global.ListLocatorFuzzy = { fuzzyScore, fuzzyFilter, preparePinyin };
})(typeof globalThis !== "undefined" ? globalThis : window);
