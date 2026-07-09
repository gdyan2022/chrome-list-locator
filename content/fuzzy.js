/**
 * Lightweight subsequence fuzzy matcher with prefix / consecutive-run weighting.
 * Works on general Unicode text (no pinyin dependency).
 *
 * Score is higher = better. Returns null when the query does not match.
 */
(function (global) {
  "use strict";

  /**
   * @param {string} query
   * @param {string} text
   * @returns {number|null} score or null if no match
   */
  function fuzzyScore(query, text) {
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
      // Prefer matches at the start, then word boundaries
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
        // Base hit + consecutive bonus + early-match bonus
        score += 10 + consecutive * 15;
        if (ti === 0 || isWordBoundary(tLower, ti)) score += 25;
        lastMatch = ti;
        qi += 1;
      }
    }

    if (qi < qLower.length) return null;

    // Prefer tighter spans and earlier starts
    const span = lastMatch - firstMatch + 1;
    score += Math.max(0, 200 - span * 2);
    score += Math.max(0, 100 - firstMatch * 3);
    // Prefer shorter texts when scores are close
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

  global.ListLocatorFuzzy = { fuzzyScore, fuzzyFilter };
})(typeof globalThis !== "undefined" ? globalThis : window);
