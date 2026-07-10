/**
 * Chrome List Locator v2 — ARIA combobox/listbox enhancer.
 * Filters original option DOM; independent search HUD; never steals focus.
 * See docs/design/v2-aria-listbox.md
 */
(function (global) {
  "use strict";

  const ENHANCED_ATTR = "data-cll-aria-enhanced";
  const ACTIVE_ATTR = "data-cll-aria-active";
  const HOST_ID = "chrome-list-locator-aria-hud";
  const TRIGGER_WINDOW_MS = 1500;
  const SELECT_STUCK_MS = 500;
  const STYLE_KEY = "__cllAriaDisplay";

  // ---------------------------------------------------------------------------
  // DOM / ARIA helpers
  // ---------------------------------------------------------------------------

  function getRole(el) {
    if (!el || el.nodeType !== 1) return "";
    const explicit = el.getAttribute && el.getAttribute("role");
    if (explicit) return explicit.trim().toLowerCase().split(/\s+/)[0];
    return "";
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.hidden) return false;
    if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return false;
    try {
      const style = window.getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") return false;
      if (parseFloat(style.opacity) === 0) return false;
    } catch (_) {
      /* ignore */
    }
    try {
      if (el.getClientRects && el.getClientRects().length === 0) return false;
    } catch (_) {
      return false;
    }
    return true;
  }

  function composedPathOf(node) {
    const path = [];
    let cur = node;
    while (cur) {
      path.push(cur);
      if (cur.assignedSlot) {
        cur = cur.assignedSlot;
        continue;
      }
      const root = cur.getRootNode && cur.getRootNode();
      if (root && root instanceof ShadowRoot && root.host) {
        cur = root.host;
        continue;
      }
      cur = cur.parentNode || cur.parentElement;
    }
    return path;
  }

  /**
   * @param {EventTarget|null} start
   * @param {string} selector
   * @returns {Element|null}
   */
  function composedClosest(start, selector) {
    if (!start) return null;
    let el =
      start.nodeType === 1
        ? /** @type {Element} */ (start)
        : /** @type {Node} */ (start).parentElement;
    while (el) {
      try {
        if (el.matches && el.matches(selector)) return el;
      } catch (_) {
        /* ignore */
      }
      if (el.assignedSlot) {
        el = el.assignedSlot;
        continue;
      }
      const root = el.getRootNode && el.getRootNode();
      if (root && root instanceof ShadowRoot && root.host) {
        el = root.host;
        continue;
      }
      el = el.parentElement;
    }
    return null;
  }

  /**
   * @param {Node} root
   * @param {string} role
   * @returns {Element[]}
   */
  function queryRole(root, role) {
    /** @type {Element[]} */
    const out = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 1) {
        const el = /** @type {Element} */ (node);
        if (getRole(el) === role) out.push(el);
        if (el.shadowRoot) walk(el.shadowRoot);
      }
      const children =
        node.nodeType === 1 || node.nodeType === 9 || node.nodeType === 11
          ? node.childNodes
          : null;
      if (!children) return;
      for (let i = 0; i < children.length; i++) walk(children[i]);
    };
    // Fast path for light DOM
    try {
      if (root && typeof /** @type {any} */ (root).querySelectorAll === "function") {
        const list = /** @type {ParentNode} */ (root).querySelectorAll('[role="' + role + '"]');
        for (let i = 0; i < list.length; i++) {
          if (getRole(list[i]) === role) out.push(list[i]);
        }
        // Open shadow hosts
        const all = /** @type {ParentNode} */ (root).querySelectorAll("*");
        for (let i = 0; i < all.length; i++) {
          if (all[i].shadowRoot) walk(all[i].shadowRoot);
        }
        return dedupeElements(out);
      }
    } catch (_) {
      /* fall through */
    }
    walk(root);
    return dedupeElements(out);
  }

  /**
   * @param {Element[]} list
   */
  function dedupeElements(list) {
    const seen = new Set();
    const out = [];
    for (const el of list) {
      if (seen.has(el)) continue;
      seen.add(el);
      out.push(el);
    }
    return out;
  }

  /**
   * Nearest ancestor (inclusive) with a given role, staying within open shadow.
   * @param {Element} el
   * @param {string} role
   */
  function nearestRole(el, role) {
    let cur = el;
    while (cur) {
      if (getRole(cur) === role) return cur;
      if (cur.assignedSlot) {
        cur = cur.assignedSlot;
        continue;
      }
      const root = cur.getRootNode && cur.getRootNode();
      if (root && root instanceof ShadowRoot && root.host) {
        // Stop at shadow host boundary for option ownership? Design says
        // nearestRole(el, "listbox") === listbox for nesting — walk parents only
        // within the same root first.
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function isInsideV1Overlay(el) {
    if (!el) return false;
    try {
      if (el.closest && el.closest("#chrome-list-locator-host, [data-chrome-list-locator='host']")) {
        return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  function isComboboxListboxTrigger(el) {
    if (!el || getRole(el) !== "combobox") return false;
    const hasPopup = (el.getAttribute("aria-haspopup") || "").toLowerCase();
    if (hasPopup && hasPopup !== "listbox" && hasPopup !== "true") return false;
    // Prefer explicit listbox haspopup; allow missing if controls/owns used later
    return true;
  }

  function isEditableTrigger(trigger) {
    if (!trigger) return true;
    const tag = trigger.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return true;
    if (trigger.isContentEditable) return true;
    const autocomplete = (trigger.getAttribute("aria-autocomplete") || "").toLowerCase();
    if (autocomplete && autocomplete !== "none") return true;
    try {
      const editables = trigger.querySelectorAll(
        'input:not([type="hidden"]), textarea, [contenteditable=""], [contenteditable="true"]'
      );
      for (let i = 0; i < editables.length; i++) {
        if (isVisible(editables[i])) return true;
      }
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  function isMultiSelectable(listbox, trigger) {
    if (!listbox) return false;
    if ((listbox.getAttribute("aria-multiselectable") || "").toLowerCase() === "true") {
      return true;
    }
    if (trigger) {
      const multi = (trigger.getAttribute("aria-multiselectable") || "").toLowerCase();
      if (multi === "true") return true;
    }
    return false;
  }

  function getOptionLabel(el) {
    if (!el) return "";
    const aria = el.getAttribute("aria-label");
    if (aria && aria.trim()) return aria.trim();
    return (el.textContent || "").trim();
  }

  function isDisabledOption(el) {
    if (!el) return true;
    if (el.getAttribute("aria-disabled") === "true") return true;
    if (el.hasAttribute("disabled")) return true;
    try {
      if (typeof el.matches === "function" && el.matches(":disabled")) return true;
    } catch (_) {
      /* ignore */
    }
    return false;
  }

  /**
   * @param {Element} listbox
   * @returns {{ el: Element, index: number, label: string }[]}
   */
  function collectOptions(listbox) {
    /** @type {{ el: Element, index: number, label: string }[]} */
    const out = [];
    let opts;
    try {
      opts = listbox.querySelectorAll('[role="option"]');
    } catch (_) {
      return out;
    }
    let index = 0;
    for (let i = 0; i < opts.length; i++) {
      const el = opts[i];
      if (nearestRole(el, "listbox") !== listbox) continue;
      if (isDisabledOption(el)) continue;
      // Visibility: when we hide via display:none, re-collect would skip —
      // during filter we use snapshot; collect is for initial + re-render.
      // Treat currently hidden-by-us as still present if STYLE_KEY set.
      const hiddenByUs = !!(/** @type {any} */ (el)[STYLE_KEY]);
      if (!hiddenByUs && !isVisible(el)) continue;
      const label = getOptionLabel(el);
      if (!label) continue;
      out.push({ el, index: index++, label });
    }
    return out;
  }

  function maxNumber(nums) {
    let max = NaN;
    for (const n of nums) {
      if (typeof n === "number" && !isNaN(n)) {
        if (isNaN(max) || n > max) max = n;
      }
    }
    return max;
  }

  /**
   * @param {Element} listbox
   * @param {{ el: Element }[]} options
   */
  function looksVirtualized(listbox, options) {
    const setSizes = [
      parseInt(listbox.getAttribute("aria-setsize") || "", 10),
      ...options.map((o) => parseInt(o.el.getAttribute("aria-setsize") || "", 10)),
    ];
    const declared = maxNumber(setSizes);
    if (declared && declared > options.length) return true;
    const maxPos = maxNumber(
      options.map((o) => parseInt(o.el.getAttribute("aria-posinset") || "", 10))
    );
    if (declared && maxPos && declared > options.length) return true;
    return false;
  }

  function majorityLabelsEmpty(listbox) {
    let opts;
    try {
      opts = listbox.querySelectorAll('[role="option"]');
    } catch (_) {
      return true;
    }
    let total = 0;
    let empty = 0;
    for (let i = 0; i < opts.length; i++) {
      const el = opts[i];
      if (nearestRole(el, "listbox") !== listbox) continue;
      total += 1;
      if (!getOptionLabel(el)) empty += 1;
    }
    if (total === 0) return true;
    return empty / total > 0.5;
  }

  function isBusy(listbox) {
    if (!listbox) return false;
    let cur = listbox;
    while (cur) {
      if ((cur.getAttribute("aria-busy") || "").toLowerCase() === "true") return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function tokenListHas(attrValue, id) {
    if (!attrValue || !id) return false;
    return attrValue.trim().split(/\s+/).indexOf(id) !== -1;
  }

  function rectsRelated(a, b) {
    if (!a || !b) return true;
    // Reasonable proximity: horizontally overlapping or near, and vertically adjacent-ish
    const hOverlap = !(a.right < b.left - 80 || a.left > b.right + 80);
    const vNear = Math.abs(a.bottom - b.top) < 400 || Math.abs(b.bottom - a.top) < 400;
    return hOverlap && vNear;
  }

  function pointsToOrLooksLikeTrigger(trigger, listbox) {
    if (!trigger || !listbox) return false;
    if (!trigger.isConnected) return false;
    if (!isComboboxListboxTrigger(trigger)) return false;
    const id = listbox.id;
    if (id) {
      if (tokenListHas(trigger.getAttribute("aria-controls") || "", id)) return true;
      if (tokenListHas(trigger.getAttribute("aria-owns") || "", id)) return true;
    }
    const hasPopup = (trigger.getAttribute("aria-haspopup") || "").toLowerCase();
    if (hasPopup === "listbox" || hasPopup === "true") {
      // Position heuristic when no id link
      try {
        return rectsRelated(trigger.getBoundingClientRect(), listbox.getBoundingClientRect());
      } catch (_) {
        return true;
      }
    }
    return false;
  }

  function findExpandedComboboxByIdRef(id) {
    if (!id) return null;
    /** @type {Element[]} */
    const candidates = [];
    try {
      const all = document.querySelectorAll('[role="combobox"]');
      for (let i = 0; i < all.length; i++) {
        const el = all[i];
        if (
          tokenListHas(el.getAttribute("aria-controls") || "", id) ||
          tokenListHas(el.getAttribute("aria-owns") || "", id)
        ) {
          candidates.push(el);
        }
      }
    } catch (_) {
      return null;
    }
    if (!candidates.length) return null;
    const expanded = candidates.filter(
      (c) => (c.getAttribute("aria-expanded") || "").toLowerCase() === "true"
    );
    if (expanded.length === 1) return expanded[0];
    if (expanded.length > 1) {
      // Prefer focused
      const focused = composedClosest(document.activeElement, '[role="combobox"]');
      if (focused && expanded.indexOf(focused) !== -1) return focused;
      return null; // not unique
    }
    // Not expanded attribute — allow if focused
    const focused = composedClosest(document.activeElement, '[role="combobox"]');
    if (focused && candidates.indexOf(focused) !== -1) return focused;
    if (candidates.length === 1) return candidates[0];
    return null;
  }

  function isPrintableKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === "Unidentified" || e.key == null) return false;
    // Single character printable (including Unicode)
    if (e.key.length === 1) return true;
    return false;
  }

  function hideOption(el) {
    if (!el) return;
    const any = /** @type {any} */ (el);
    if (!any[STYLE_KEY]) {
      any[STYLE_KEY] = {
        value: el.style.getPropertyValue("display"),
        priority: el.style.getPropertyPriority("display"),
      };
    }
    el.style.setProperty("display", "none", "important");
  }

  function restoreDisplay(el) {
    if (!el) return;
    const any = /** @type {any} */ (el);
    const saved = any[STYLE_KEY];
    if (!saved) {
      // May still have our display:none without key after re-render clone — clear only if we set important none
      return;
    }
    if (saved.value) {
      el.style.setProperty("display", saved.value, saved.priority || "");
    } else {
      el.style.removeProperty("display");
    }
    delete any[STYLE_KEY];
  }

  function clearActiveMarker(el) {
    if (el && el.removeAttribute) el.removeAttribute(ACTIVE_ATTR);
  }

  function dispatchMouseSequence(el) {
    // Omit view: sandboxed userscript window is a proxy and fails UIEventInit conversion.
    const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
    try {
      el.dispatchEvent(
        new PointerEvent("pointerdown", {
          ...init,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          buttons: 1,
        })
      );
    } catch (_) {
      /* older browsers */
    }
    el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
    try {
      el.dispatchEvent(
        new PointerEvent("pointerup", {
          ...init,
          pointerId: 1,
          pointerType: "mouse",
          isPrimary: true,
          buttons: 0,
        })
      );
    } catch (_) {
      /* ignore */
    }
    el.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));
    el.dispatchEvent(new MouseEvent("click", init));
  }

  function dispatchMousemove(el) {
    try {
      el.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          cancelable: true,
          composed: true,
        })
      );
    } catch (_) {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------------------
  // Search HUD
  // ---------------------------------------------------------------------------

  const HUD_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483645;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 12px;
  color: #1a1d21;
  line-height: 1.3;
  --cll-surface: rgba(255, 255, 255, 0.72);
  --cll-text: #1a1d21;
  --cll-text-secondary: rgba(26, 29, 33, 0.55);
  --cll-accent: #3D63DD;
  --cll-border: rgba(0, 0, 0, 0.08);
  --cll-shadow: 0 8px 24px rgba(15, 18, 26, 0.14), 0 2px 6px rgba(15, 18, 26, 0.08);
}
:host([hidden]) {
  display: none !important;
}
@media (prefers-color-scheme: dark) {
  :host {
    color: #f2f3f5;
    --cll-surface: rgba(32, 34, 40, 0.68);
    --cll-text: #f2f3f5;
    --cll-text-secondary: rgba(242, 243, 245, 0.55);
    --cll-accent: #7C9BFF;
    --cll-border: rgba(255, 255, 255, 0.12);
    --cll-shadow: 0 10px 28px rgba(0, 0, 0, 0.42), 0 3px 8px rgba(0, 0, 0, 0.28);
  }
}
.box {
  pointer-events: none;
  position: fixed;
  min-width: 200px;
  max-width: min(420px, calc(100vw - 16px));
  padding: 8px 12px;
  background: var(--cll-surface);
  -webkit-backdrop-filter: blur(16px) saturate(1.4);
  backdrop-filter: blur(16px) saturate(1.4);
  color: var(--cll-text);
  border-radius: 10px;
  box-shadow: var(--cll-shadow), inset 0 1px 0 rgba(255, 255, 255, 0.6);
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid var(--cll-border);
  opacity: 0;
  transform: translateY(4px);
}
@supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
  .box {
    background: rgba(250, 250, 251, 0.97);
  }
}
@media (prefers-color-scheme: dark) {
  .box {
    box-shadow: var(--cll-shadow), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
  @supports not ((backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))) {
    .box {
      background: rgba(30, 32, 38, 0.97);
    }
  }
}
.box.is-shown {
  animation: cll-hud-in 140ms cubic-bezier(0.2, 0, 0, 1) both;
}
@keyframes cll-hud-in {
  from { opacity: 0; transform: translateY(4px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) {
  .box {
    opacity: 1;
    transform: none;
  }
  .box.is-shown {
    animation: none;
  }
  .caret {
    animation: none !important;
    opacity: 1 !important;
  }
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.icon {
  flex: 0 0 auto;
  width: 14px;
  height: 14px;
  color: var(--cll-text);
  opacity: 0.55;
  display: block;
}
.query-wrap {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  min-height: 1.25em;
  overflow: hidden;
}
.query {
  font-weight: 600;
  font-size: 13.5px;
  color: var(--cll-text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.query.is-empty {
  /* query text empty; placeholder lives in meta */
  display: none;
}
.caret {
  flex: 0 0 auto;
  width: 1px;
  height: 1.05em;
  margin-left: 1px;
  background: var(--cll-accent);
  animation: cll-caret-blink 1s steps(1, end) infinite;
}
@keyframes cll-caret-blink {
  0%, 49% { opacity: 1; }
  50%, 100% { opacity: 0; }
}
.count {
  flex: 0 0 auto;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--cll-text-secondary);
  letter-spacing: 0.01em;
}
.meta {
  font-size: 11px;
  color: var(--cll-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
`;

  const PAGE_ACTIVE_CSS = `
[data-cll-aria-active="1"] {
  box-shadow: inset 3px 0 0 0 #3D63DD !important;
}
@media (prefers-color-scheme: dark) {
  [data-cll-aria-active="1"] {
    box-shadow: inset 3px 0 0 0 #7C9BFF !important;
  }
}
`;

  function ensurePageActiveStyles() {
    try {
      if (document.getElementById("cll-aria-active-style")) return;
      const style = document.createElement("style");
      style.id = "cll-aria-active-style";
      style.textContent = PAGE_ACTIVE_CSS;
      (document.documentElement || document.head || document.body).appendChild(style);
    } catch (_) {
      /* ignore */
    }
  }

  /** Magnifier SVG via createElementNS (Trusted Types-safe; no HTML sinks). */
  function createMagnifierSvg() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("width", "14");
    svg.setAttribute("height", "14");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const circle = document.createElementNS(NS, "circle");
    circle.setAttribute("cx", "7");
    circle.setAttribute("cy", "7");
    circle.setAttribute("r", "4.5");
    circle.setAttribute("stroke", "currentColor");
    circle.setAttribute("stroke-width", "1.75");
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", "M10.5 10.5L13.5 13.5");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.75");
    path.setAttribute("stroke-linecap", "round");
    svg.appendChild(circle);
    svg.appendChild(path);
    return svg;
  }

  class SearchHud {
    constructor() {
      /** @type {HTMLElement|null} */
      this._host = null;
      /** @type {HTMLElement|null} */
      this._box = null;
      /** @type {HTMLElement|null} */
      this._queryEl = null;
      /** @type {HTMLElement|null} */
      this._countEl = null;
      /** @type {HTMLElement|null} */
      this._metaEl = null;
      /** @type {boolean} */
      this._enterAnimated = false;
      /** @type {boolean} */
      this._failed = false;
    }

    mount() {
      if (this._failed) return;
      if (this._host && this._host.isConnected) return;
      if (this._host && !this._host.isConnected) {
        this._host = null;
        this._box = null;
        this._queryEl = null;
        this._countEl = null;
        this._metaEl = null;
        this._enterAnimated = false;
      }
      try {
        const host = document.createElement("div");
        host.id = HOST_ID;
        host.setAttribute("data-chrome-list-locator", "aria-hud");
        host.setAttribute("aria-hidden", "true");
        (document.documentElement || document.body).appendChild(host);
        const shadow = host.attachShadow({ mode: "closed" });
        const style = document.createElement("style");
        style.textContent = HUD_CSS;
        const box = document.createElement("div");
        box.className = "box";

        const row = document.createElement("div");
        row.className = "row";

        const icon = document.createElement("div");
        icon.className = "icon";
        icon.setAttribute("aria-hidden", "true");
        icon.appendChild(createMagnifierSvg());

        const queryWrap = document.createElement("div");
        queryWrap.className = "query-wrap";
        const queryEl = document.createElement("span");
        queryEl.className = "query is-empty";
        queryEl.textContent = "";
        const caret = document.createElement("span");
        caret.className = "caret";
        caret.setAttribute("aria-hidden", "true");
        queryWrap.appendChild(queryEl);
        queryWrap.appendChild(caret);

        const countEl = document.createElement("div");
        countEl.className = "count";
        countEl.textContent = "";

        row.appendChild(icon);
        row.appendChild(queryWrap);
        row.appendChild(countEl);

        const meta = document.createElement("div");
        meta.className = "meta";
        meta.textContent = "Type to filter…";

        box.appendChild(row);
        box.appendChild(meta);
        shadow.appendChild(style);
        shadow.appendChild(box);
        this._host = host;
        this._box = box;
        this._queryEl = queryEl;
        this._countEl = countEl;
        this._metaEl = meta;
        this._enterAnimated = false;
      } catch (_) {
        // Trusted Types / CSP / DOM failures: leave session functional without HUD
        this._failed = true;
        try {
          if (this._host && this._host.parentNode) {
            this._host.parentNode.removeChild(this._host);
          }
        } catch (__) {
          /* ignore */
        }
        this._host = null;
        this._box = null;
        this._queryEl = null;
        this._countEl = null;
        this._metaEl = null;
      }
    }

    /**
     * @param {Element} listbox
     */
    updatePosition(listbox) {
      this.mount();
      if (!this._box || !listbox) return;
      let rect;
      try {
        rect = listbox.getBoundingClientRect();
      } catch (_) {
        return;
      }
      const box = this._box;
      const width = Math.max(200, Math.min(rect.width, 420));
      box.style.visibility = "hidden";
      box.style.left = "0px";
      box.style.top = "0px";
      box.style.width = Math.round(width) + "px";
      box.style.minWidth = Math.round(width) + "px";
      const bh = box.offsetHeight || 44;
      const margin = 8;
      const gap = 6;
      let top = rect.top - gap - bh;
      let left = rect.left;
      let below = false;
      // Prefer above; if not enough room, dock below listbox top edge (mirror gap)
      if (top < margin) {
        top = rect.top + gap;
        below = true;
        // If still tight, clamp into viewport
        if (top + bh + margin > window.innerHeight) {
          top = Math.max(margin, window.innerHeight - bh - margin);
        }
      }
      top = Math.max(margin, Math.min(top, window.innerHeight - bh - margin));
      left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
      // Prefer exact listbox left edge when it fits
      if (rect.left >= margin && rect.left + width <= window.innerWidth - margin) {
        left = rect.left;
      }
      box.style.left = Math.round(left) + "px";
      box.style.top = Math.round(top) + "px";
      box.dataset.placement = below ? "below" : "above";
      box.style.visibility = "visible";
      if (this._host) this._host.hidden = false;
      if (!this._enterAnimated) {
        box.classList.remove("is-shown");
        // Restart enter animation
        void box.offsetWidth;
        box.classList.add("is-shown");
        this._enterAnimated = true;
      }
    }

    /**
     * @param {string} query
     * @param {number} visibleCount
     * @param {number} totalCount
     */
    setQuery(query, visibleCount, totalCount) {
      this.mount();
      if (!this._queryEl || !this._metaEl || !this._countEl) return;
      const q = String(query || "");
      if (!q) {
        this._queryEl.textContent = "";
        this._queryEl.classList.add("is-empty");
        this._metaEl.textContent = "Type to filter…";
      } else {
        this._queryEl.textContent = q;
        this._queryEl.classList.remove("is-empty");
        if (visibleCount === 0) {
          this._metaEl.textContent = "No matches — Backspace to edit";
        } else {
          this._metaEl.textContent = "↵ select · esc close";
        }
      }
      this._countEl.textContent = String(visibleCount) + "/" + String(totalCount);
    }

    destroy() {
      if (this._host && this._host.parentNode) {
        this._host.parentNode.removeChild(this._host);
      }
      this._host = null;
      this._box = null;
      this._queryEl = null;
      this._countEl = null;
      this._metaEl = null;
      this._enterAnimated = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Session
  // ---------------------------------------------------------------------------

  class AriaListboxSession {
    /**
     * @param {AriaListboxController} controller
     * @param {{ listbox: Element, trigger: Element, options: { el: Element, index: number, label: string }[] }} candidate
     */
    constructor(controller, candidate) {
      this.controller = controller;
      this.listbox = candidate.listbox;
      this.trigger = candidate.trigger;
      this.options = candidate.options.slice();
      this.visibleOptions = this.options.slice();
      this.query = "";
      this.activeIndex = 0;
      this.hud = new SearchHud();
      this._destroyed = false;
      this._observer = null;
      this._onKeyDown = this._onKeyDown.bind(this);
      this._onPointerDown = this._onPointerDown.bind(this);
      this._onScrollResize = this._onScrollResize.bind(this);
      this._positionRaf = 0;
      this._refreshRaf = 0;
      this._selectTimer = 0;
      this._closeCheckRaf = 0;
      this._churnCount = 0;
      this._churnWindowStart = 0;
    }

    mount() {
      if (this._destroyed) return this;
      this.listbox.setAttribute(ENHANCED_ATTR, "1");
      if (global.ListLocatorFuzzy && global.ListLocatorFuzzy.preparePinyin) {
        global.ListLocatorFuzzy.preparePinyin(this.options, (o) => o.label);
      }
      // HUD is best-effort: filter/keyboard must still register if HUD fails (e.g. CSP)
      try {
        this.hud.mount();
        this.hud.updatePosition(this.listbox);
        this.hud.setQuery(this.query, this.visibleOptions.length, this.options.length);
      } catch (_) {
        try {
          this.hud.destroy();
        } catch (__) {
          /* ignore */
        }
      }
      document.addEventListener("keydown", this._onKeyDown, true);
      document.addEventListener("pointerdown", this._onPointerDown, true);
      window.addEventListener("scroll", this._onScrollResize, true);
      window.addEventListener("resize", this._onScrollResize, true);
      this._observer = new MutationObserver((mutations) => this._onMutations(mutations));
      try {
        this._observer.observe(this.listbox, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [
            "aria-disabled",
            "aria-selected",
            "aria-hidden",
            "aria-busy",
            "class",
            "style",
            "hidden",
          ],
        });
      } catch (_) {
        /* ignore */
      }
      return this;
    }

    destroy() {
      if (this._destroyed) return;
      this._destroyed = true;
      if (this._selectTimer) {
        clearTimeout(this._selectTimer);
        this._selectTimer = 0;
      }
      if (this._positionRaf) cancelAnimationFrame(this._positionRaf);
      if (this._refreshRaf) cancelAnimationFrame(this._refreshRaf);
      if (this._closeCheckRaf) cancelAnimationFrame(this._closeCheckRaf);
      document.removeEventListener("keydown", this._onKeyDown, true);
      document.removeEventListener("pointerdown", this._onPointerDown, true);
      window.removeEventListener("scroll", this._onScrollResize, true);
      window.removeEventListener("resize", this._onScrollResize, true);
      if (this._observer) {
        try {
          this._observer.disconnect();
        } catch (_) {
          /* ignore */
        }
        this._observer = null;
      }
      // Restore all option styles we touched (including detached nodes we tracked)
      for (const opt of this.options) {
        restoreDisplay(opt.el);
        clearActiveMarker(opt.el);
        try {
          if (opt.el.style) opt.el.style.outline = "";
        } catch (_) {
          /* ignore */
        }
      }
      // Also clear any remaining markers/styles under current listbox
      try {
        if (this.listbox && this.listbox.isConnected) {
          const marked = this.listbox.querySelectorAll("[" + ACTIVE_ATTR + "]");
          for (let i = 0; i < marked.length; i++) {
            clearActiveMarker(marked[i]);
            try {
              marked[i].style.outline = "";
            } catch (_) {
              /* ignore */
            }
          }
          const allOpts = this.listbox.querySelectorAll('[role="option"]');
          for (let i = 0; i < allOpts.length; i++) restoreDisplay(allOpts[i]);
        }
      } catch (_) {
        /* ignore */
      }
      if (this.listbox && this.listbox.removeAttribute) {
        this.listbox.removeAttribute(ENHANCED_ATTR);
      }
      this.hud.destroy();
      this.controller._onSessionDestroyed(this);
    }

    /**
     * @param {string} nextQuery
     */
    setQuery(nextQuery) {
      if (this._destroyed) return;
      this.query = nextQuery;
      this.refreshOptions();
      this.applyFilter();
      this.hud.setQuery(this.query, this.visibleOptions.length, this.options.length);
      this._schedulePosition();
      if (this.visibleOptions.length && this.query) {
        try {
          this.visibleOptions[Math.max(0, this.activeIndex)].el.scrollIntoView({
            block: "nearest",
          });
        } catch (_) {
          /* ignore */
        }
      }
    }

    refreshOptions() {
      if (this._destroyed || !this.listbox.isConnected) return;
      // Preserve STYLE_KEY entries: re-collect from DOM
      this.options = collectOptions(this.listbox);
      if (global.ListLocatorFuzzy && global.ListLocatorFuzzy.preparePinyin) {
        global.ListLocatorFuzzy.preparePinyin(this.options, (o) => o.label);
      }
    }

    applyFilter() {
      if (this._destroyed) return;
      const fuzzy = global.ListLocatorFuzzy;
      let visible;
      if (!this.query) {
        visible = this.options.slice();
      } else if (fuzzy && fuzzy.fuzzyFilter) {
        visible = fuzzy.fuzzyFilter(this.query, this.options, (o) => o.label);
      } else {
        const q = this.query.toLocaleLowerCase();
        visible = this.options.filter((o) => o.label.toLocaleLowerCase().includes(q));
      }
      const visibleSet = new Set(visible.map((o) => o.el));
      for (const opt of this.options) {
        if (visibleSet.has(opt.el)) restoreDisplay(opt.el);
        else hideOption(opt.el);
      }
      this.visibleOptions = visible;
      if (!visible.length) {
        this.activeIndex = -1;
      } else {
        this.activeIndex = Math.max(0, Math.min(this.activeIndex, visible.length - 1));
      }
      this.updateActiveVisual();
    }

    updateActiveVisual() {
      ensurePageActiveStyles();
      for (const opt of this.options) {
        clearActiveMarker(opt.el);
        // Clear legacy outline marker if any residual remains
        try {
          if (opt.el.style && opt.el.style.outline) opt.el.style.outline = "";
        } catch (_) {
          /* ignore */
        }
      }
      if (this.activeIndex < 0 || !this.visibleOptions[this.activeIndex]) return;
      const el = this.visibleOptions[this.activeIndex].el;
      el.setAttribute(ACTIVE_ATTR, "1");
      if (this.query) {
        dispatchMousemove(el);
      }
    }

    /**
     * @param {number} delta
     */
    moveActive(delta) {
      if (!this.visibleOptions.length) return;
      let next = this.activeIndex + delta;
      if (next < 0) next = this.visibleOptions.length - 1;
      if (next >= this.visibleOptions.length) next = 0;
      this.activeIndex = next;
      this.updateActiveVisual();
      try {
        this.visibleOptions[this.activeIndex].el.scrollIntoView({ block: "nearest" });
      } catch (_) {
        /* ignore */
      }
    }

    chooseActive() {
      if (this.activeIndex < 0 || !this.visibleOptions[this.activeIndex]) return;
      const el = this.visibleOptions[this.activeIndex].el;
      this.selectOption(el);
    }

    /**
     * @param {Element} optionEl
     */
    selectOption(optionEl) {
      try {
        optionEl.scrollIntoView({ block: "nearest" });
      } catch (_) {
        /* ignore */
      }
      dispatchMouseSequence(optionEl);
      // If still open after timeout, clear filter to avoid stuck filtered UI
      if (this._selectTimer) clearTimeout(this._selectTimer);
      this._selectTimer = setTimeout(() => {
        this._selectTimer = 0;
        if (this._destroyed) return;
        if (this.listbox.isConnected && isVisible(this.listbox)) {
          this.setQuery("");
        }
      }, SELECT_STUCK_MS);
    }

    /**
     * @param {KeyboardEvent} e
     */
    _onKeyDown(e) {
      if (this._destroyed) return;
      if (!this.controller.ctx.isGloballyActive()) {
        this.destroy();
        return;
      }
      // Escape: never intercept
      if (e.key === "Escape") return;

      // Printable characters always append to query while session active
      if (isPrintableKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        this.setQuery(this.query + e.key);
        return;
      }

      // When query empty: do not intercept arrows/enter/backspace
      if (!this.query) return;

      if (e.key === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
        this.setQuery(this.query.slice(0, -1));
        return;
      }
      if (e.key === "Delete") {
        e.preventDefault();
        e.stopPropagation();
        this.setQuery("");
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this.moveActive(1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        this.moveActive(-1);
        return;
      }
      if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        this.activeIndex = 0;
        this.updateActiveVisual();
        return;
      }
      if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        this.activeIndex = this.visibleOptions.length - 1;
        this.updateActiveVisual();
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        this.chooseActive();
      }
    }

    /**
     * @param {PointerEvent} e
     */
    _onPointerDown(e) {
      if (this._destroyed) return;
      const path = typeof e.composedPath === "function" ? e.composedPath() : composedPathOf(/** @type {Node} */ (e.target));
      const inListbox = path.indexOf(this.listbox) !== -1;
      const inTrigger = path.indexOf(this.trigger) !== -1;
      const inHud = this.hud._host && path.indexOf(this.hud._host) !== -1;
      if (inListbox || inTrigger || inHud) return;
      // Outside click: next frame, destroy if listbox gone/hidden
      this._closeCheckRaf = requestAnimationFrame(() => {
        if (this._destroyed) return;
        if (!this.listbox.isConnected || !isVisible(this.listbox)) {
          this.destroy();
          return;
        }
        if (
          this.trigger &&
          ((this.trigger.getAttribute("aria-expanded") || "").toLowerCase() === "false" ||
            !this.trigger.isConnected)
        ) {
          this.destroy();
        }
      });
    }

    _onScrollResize() {
      this._schedulePosition();
      this._checkStillOpen();
    }

    _schedulePosition() {
      if (this._positionRaf) return;
      this._positionRaf = requestAnimationFrame(() => {
        this._positionRaf = 0;
        if (this._destroyed) return;
        if (!this.listbox.isConnected) {
          this.controller._handleListboxDisconnected(this);
          return;
        }
        // Remount HUD if page removed it
        if (!this.hud._host || !this.hud._host.isConnected) {
          this.hud.mount();
          this.hud.setQuery(this.query, this.visibleOptions.length, this.options.length);
        }
        this.hud.updatePosition(this.listbox);
      });
    }

    _checkStillOpen() {
      if (this._destroyed) return;
      if (!this.listbox.isConnected) {
        this.controller._handleListboxDisconnected(this);
        return;
      }
      if (!isVisible(this.listbox)) {
        this.destroy();
        return;
      }
      if (!this.trigger || !this.trigger.isConnected) {
        this.destroy();
        return;
      }
      if ((this.trigger.getAttribute("aria-expanded") || "").toLowerCase() === "false") {
        this.destroy();
      }
    }

    /**
     * @param {MutationRecord[]} mutations
     */
    _onMutations(mutations) {
      if (this._destroyed) return;
      let childList = false;
      for (const m of mutations) {
        if (m.type === "childList") {
          childList = true;
          // Virtualization churn detection: rapid option replacement
          const now = performance.now();
          if (!this._churnWindowStart || now - this._churnWindowStart > 1000) {
            this._churnWindowStart = now;
            this._churnCount = 0;
          }
          this._churnCount += (m.addedNodes ? m.addedNodes.length : 0) + (m.removedNodes ? m.removedNodes.length : 0);
        }
      }
      if (this._churnCount > 40) {
        // Continuous option replacement → likely virtualized
        const opts = collectOptions(this.listbox);
        if (looksVirtualized(this.listbox, opts) || this._churnCount > 80) {
          this.destroy();
          return;
        }
      }
      if (childList || mutations.length) {
        if (this._refreshRaf) return;
        this._refreshRaf = requestAnimationFrame(() => {
          this._refreshRaf = 0;
          if (this._destroyed) return;
          if (!this.listbox.isConnected) {
            this.controller._handleListboxDisconnected(this);
            return;
          }
          // Restore styles on detached previous option nodes, then re-apply
          for (const opt of this.options) {
            if (!opt.el.isConnected) {
              restoreDisplay(opt.el);
              clearActiveMarker(opt.el);
              try {
                if (opt.el.style) opt.el.style.outline = "";
              } catch (_) {
                /* ignore */
              }
            }
          }
          this.refreshOptions();
          if (looksVirtualized(this.listbox, this.options)) {
            this.destroy();
            return;
          }
          this.applyFilter();
          this.hud.setQuery(this.query, this.visibleOptions.length, this.options.length);
          this._schedulePosition();
        });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Controller
  // ---------------------------------------------------------------------------

  class AriaListboxController {
    /**
     * @param {{ getSettings: Function, isGloballyActive: Function, getThreshold: Function }} ctx
     */
    constructor(ctx) {
      this.ctx = ctx;
      /** @type {Map<Element, AriaListboxSession>} */
      this.sessions = new Map();
      /** @type {{ el: Element, time: number, type: string }|null} */
      this.lastTrigger = null;
      this._rootObserver = null;
      this._scanRaf = 0;
      this._onPointerDown = this._onPointerDown.bind(this);
      this._onKeyDown = this._onKeyDown.bind(this);
      this._onFocusIn = this._onFocusIn.bind(this);
      this._onMutations = this._onMutations.bind(this);
    }

    start() {
      document.addEventListener("pointerdown", this._onPointerDown, true);
      document.addEventListener("keydown", this._onKeyDown, true);
      document.addEventListener("focusin", this._onFocusIn, true);
      if (typeof MutationObserver !== "undefined") {
        this._rootObserver = new MutationObserver(this._onMutations);
        try {
          this._rootObserver.observe(document.documentElement || document, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [
              "role",
              "aria-expanded",
              "aria-controls",
              "aria-owns",
              "aria-hidden",
              "aria-busy",
              "hidden",
              "class",
              "style",
            ],
          });
        } catch (_) {
          /* ignore */
        }
      }
      this.scanRoot(document);
      return this;
    }

    refreshSettings() {
      if (!this.ctx.isGloballyActive()) {
        this.destroyActiveSessions();
      } else {
        this.scanRoot(document);
      }
    }

    destroyActiveSessions() {
      const list = Array.from(this.sessions.values());
      for (const s of list) s.destroy();
    }

    /**
     * @param {AriaListboxSession} session
     */
    _onSessionDestroyed(session) {
      if (this.sessions.get(session.listbox) === session) {
        this.sessions.delete(session.listbox);
      }
    }

    /**
     * Listbox node was replaced (re-render). Migrate query when the same id reappears.
     * @param {AriaListboxSession} session
     */
    _handleListboxDisconnected(session) {
      if (!session || session._destroyed) return;
      const id = session.listbox && session.listbox.id;
      const query = session.query;
      session.destroy();
      if (!id || !this.ctx.isGloballyActive()) return;
      // New node may already be in the tree (replace) or arrive next frame
      const tryMigrate = () => {
        let neu = null;
        try {
          neu = document.getElementById(id);
        } catch (_) {
          neu = null;
        }
        if (!neu || getRole(neu) !== "listbox" || !neu.isConnected) return false;
        if (!isVisible(neu)) return false;
        this.maybeAttachListbox(neu);
        const next = this.sessions.get(neu);
        if (next && query) next.setQuery(query);
        return !!next;
      };
      if (!tryMigrate()) {
        requestAnimationFrame(() => {
          tryMigrate();
        });
      }
    }

    /**
     * @param {Node} root
     */
    scanRoot(root) {
      if (!this.ctx.isGloballyActive()) return;
      const listboxes = queryRole(root || document, "listbox");
      for (const lb of listboxes) {
        this.maybeAttachListbox(lb);
      }
      // Prune dead sessions
      for (const [lb, session] of Array.from(this.sessions.entries())) {
        if (!lb.isConnected || !isVisible(lb)) {
          session.destroy();
        }
      }
    }

    /**
     * @param {Element} listbox
     */
    maybeAttachListbox(listbox) {
      if (!this.ctx.isGloballyActive()) return;
      if (!listbox || getRole(listbox) !== "listbox") return;
      if (listbox.tagName === "SELECT") return;
      if (isInsideV1Overlay(listbox)) return;
      if (listbox.getAttribute(ENHANCED_ATTR) === "1" && this.sessions.has(listbox)) return;
      if (!isVisible(listbox)) return;

      if (isBusy(listbox)) {
        requestAnimationFrame(() => {
          if (listbox.isConnected) this.maybeAttachListbox(listbox);
        });
        return;
      }

      const trigger = this.findTriggerForListbox(listbox);
      const result = this.evaluateCandidate(listbox, trigger);
      if (!result.ok) return;

      // Replace existing session on same listbox
      const existing = this.sessions.get(listbox);
      if (existing) existing.destroy();

      const session = new AriaListboxSession(this, result).mount();
      this.sessions.set(listbox, session);
    }

    /**
     * Attempt to migrate query when listbox node is replaced but controls id stays.
     * @param {Element} oldListbox
     * @param {Element} newListbox
     * @param {string} query
     */
    migrateSession(oldListbox, newListbox, query) {
      const old = this.sessions.get(oldListbox);
      if (old) old.destroy();
      this.maybeAttachListbox(newListbox);
      const next = this.sessions.get(newListbox);
      if (next && query) next.setQuery(query);
    }

    /**
     * @param {Element} listbox
     */
    findTriggerForListbox(listbox) {
      const id = listbox.id;
      if (id) {
        const linked = findExpandedComboboxByIdRef(id);
        if (linked) return linked;
      }

      const focused = composedClosest(document.activeElement, '[role="combobox"]');
      if (focused && pointsToOrLooksLikeTrigger(focused, listbox)) return focused;

      if (this.lastTrigger && performance.now() - this.lastTrigger.time < TRIGGER_WINDOW_MS) {
        const el = this.lastTrigger.el;
        if (el && el.isConnected && pointsToOrLooksLikeTrigger(el, listbox)) {
          const expanded = (el.getAttribute("aria-expanded") || "").toLowerCase();
          if (expanded !== "false") return el;
        }
      }

      return null;
    }

    /**
     * @param {Element} listbox
     * @param {Element|null} trigger
     */
    evaluateCandidate(listbox, trigger) {
      const reject = (reason) => ({ ok: false, reason });
      if (!trigger) return reject("no-trigger");
      if (isEditableTrigger(trigger)) return reject("editable-trigger");
      if (isMultiSelectable(listbox, trigger)) return reject("multiselect");
      if (majorityLabelsEmpty(listbox)) return reject("empty-labels");

      const options = collectOptions(listbox);
      const threshold = this.ctx.getThreshold();
      if (options.length < threshold) return reject("below-threshold");
      if (looksVirtualized(listbox, options)) return reject("virtualized");

      return { ok: true, listbox, trigger, options };
    }

    /**
     * @param {PointerEvent} e
     */
    _onPointerDown(e) {
      const trigger = composedClosest(/** @type {Node} */ (e.target), '[role="combobox"]');
      if (trigger && isComboboxListboxTrigger(trigger) && !isEditableTrigger(trigger)) {
        this.lastTrigger = { el: trigger, time: performance.now(), type: "pointer" };
      }
    }

    /**
     * @param {KeyboardEvent} e
     */
    _onKeyDown(e) {
      const opens =
        e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "F4";
      if (!opens) return;
      const trigger = composedClosest(/** @type {Node} */ (e.target), '[role="combobox"]');
      if (trigger && isComboboxListboxTrigger(trigger) && !isEditableTrigger(trigger)) {
        this.lastTrigger = { el: trigger, time: performance.now(), type: "key" };
      }
    }

    /**
     * @param {FocusEvent} e
     */
    _onFocusIn(e) {
      const trigger = composedClosest(/** @type {Node} */ (e.target), '[role="combobox"]');
      if (trigger && isComboboxListboxTrigger(trigger) && !isEditableTrigger(trigger)) {
        this.lastTrigger = { el: trigger, time: performance.now(), type: "focus" };
      }
    }

    /**
     * @param {MutationRecord[]} mutations
     */
    _onMutations(mutations) {
      let needScan = false;
      /** @type {Map<string, { query: string, trigger: Element|null }>} */
      const disconnectedById = new Map();

      for (const [lb, session] of this.sessions.entries()) {
        if (!lb.isConnected) {
          if (lb.id) {
            disconnectedById.set(lb.id, { query: session.query, trigger: session.trigger });
          }
        }
      }

      for (const m of mutations) {
        if (m.type === "childList" && m.addedNodes && m.addedNodes.length) needScan = true;
        if (m.type === "childList" && m.removedNodes && m.removedNodes.length) needScan = true;
        if (m.type === "attributes") needScan = true;
      }

      // Try migrate sessions for replaced listboxes with same id
      if (disconnectedById.size) {
        for (const [id, state] of disconnectedById) {
          let neu = null;
          try {
            neu = document.getElementById(id);
          } catch (_) {
            neu = null;
          }
          if (neu && getRole(neu) === "listbox" && neu.isConnected) {
            // Destroy old sessions pointing at disconnected nodes
            for (const [lb, session] of Array.from(this.sessions.entries())) {
              if (!lb.isConnected) session.destroy();
            }
            this.maybeAttachListbox(neu);
            const next = this.sessions.get(neu);
            if (next && state.query) next.setQuery(state.query);
            needScan = false;
          }
        }
      }

      // Destroy sessions whose trigger collapsed
      for (const session of Array.from(this.sessions.values())) {
        if (!session.listbox.isConnected || !isVisible(session.listbox)) {
          session.destroy();
          continue;
        }
        if (
          !session.trigger.isConnected ||
          (session.trigger.getAttribute("aria-expanded") || "").toLowerCase() === "false"
        ) {
          session.destroy();
        }
      }

      if (needScan) this._scheduleScan();
    }

    _scheduleScan() {
      if (this._scanRaf) return;
      this._scanRaf = requestAnimationFrame(() => {
        this._scanRaf = 0;
        this.scanRoot(document);
      });
    }
  }

  global.ListLocatorAriaListbox = {
    /**
     * @param {{ getSettings: Function, isGloballyActive: Function, getThreshold: Function }} ctx
     */
    init(ctx) {
      return new AriaListboxController(ctx).start();
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
