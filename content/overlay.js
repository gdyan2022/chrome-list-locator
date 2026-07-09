/**
 * Shadow-DOM isolated searchable select overlay.
 */
(function (global) {
  "use strict";

  const HOST_ID = "chrome-list-locator-host";

  const PANEL_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 13px;
  color: #111;
  line-height: 1.4;
}
/* all:initial resets display to inline, which overrides UA [hidden]{display:none} */
:host([hidden]) {
  display: none !important;
}
*, *::before, *::after { box-sizing: border-box; }
.panel {
  pointer-events: auto;
  position: fixed;
  min-width: 220px;
  max-width: min(420px, calc(100vw - 16px));
  max-height: min(360px, calc(100vh - 16px));
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid rgba(0,0,0,0.18);
  border-radius: 8px;
  box-shadow: 0 8px 28px rgba(0,0,0,0.18), 0 2px 6px rgba(0,0,0,0.08);
  overflow: hidden;
}
.search-wrap {
  flex: 0 0 auto;
  padding: 8px;
  border-bottom: 1px solid #e6e6e6;
  background: #fafafa;
}
.search {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid #c8c8c8;
  border-radius: 6px;
  outline: none;
  font: inherit;
  background: #fff;
  color: #111;
}
.search:focus {
  border-color: #3b82f6;
  box-shadow: 0 0 0 2px rgba(59,130,246,0.25);
}
.list {
  flex: 1 1 auto;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 4px 0;
  margin: 0;
  list-style: none;
}
.group-label {
  padding: 6px 12px 4px;
  font-size: 11px;
  font-weight: 600;
  color: #666;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  user-select: none;
}
.option {
  display: block;
  width: 100%;
  text-align: left;
  padding: 7px 12px;
  border: 0;
  background: transparent;
  font: inherit;
  color: inherit;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.option:hover,
.option.is-active {
  background: #e8f0fe;
  color: #174ea6;
}
.option.is-selected {
  font-weight: 600;
}
.empty {
  padding: 16px 12px;
  color: #777;
  text-align: center;
}
.footer {
  flex: 0 0 auto;
  padding: 4px 10px 6px;
  font-size: 11px;
  color: #888;
  border-top: 1px solid #eee;
  background: #fafafa;
}
`;

  /**
   * @typedef {{ value: string, label: string, disabled?: boolean, group?: string|null, selected?: boolean, optionIndex: number }} FlatOption
   */

  class SelectOverlay {
    constructor() {
      /** @type {HTMLElement|null} */
      this._host = null;
      /** @type {ShadowRoot|null} */
      this._shadow = null;
      /** @type {HTMLElement|null} */
      this._panel = null;
      /** @type {HTMLInputElement|null} */
      this._search = null;
      /** @type {HTMLElement|null} */
      this._list = null;
      /** @type {HTMLElement|null} */
      this._footer = null;
      /** @type {HTMLSelectElement|null} */
      this._select = null;
      /** @type {FlatOption[]} */
      this._allOptions = [];
      /** @type {FlatOption[]} */
      this._visible = [];
      /** @type {number} */
      this._activeIndex = 0;
      /** @type {((opt: FlatOption) => void)|null} */
      this._onSelect = null;
      /** @type {(() => void)|null} */
      this._onClose = null;
      /** @type {boolean} */
      this._open = false;
      this._onDocPointerDown = this._onDocPointerDown.bind(this);
      this._onKeyDown = this._onKeyDown.bind(this);
      this._onScrollOrResize = this._onScrollOrResize.bind(this);
      this._onSearchInput = this._onSearchInput.bind(this);
    }

    get isOpen() {
      return this._open;
    }

    get activeSelect() {
      return this._select;
    }

    /**
     * @param {HTMLSelectElement} select
     * @param {FlatOption[]} options
     * @param {{ onSelect: (opt: FlatOption) => void, onClose?: () => void }} handlers
     */
    open(select, options, handlers) {
      this.close({ silent: true });
      this._select = select;
      this._allOptions = options.filter((o) => !o.disabled);
      if (global.ListLocatorFuzzy && global.ListLocatorFuzzy.preparePinyin) {
        global.ListLocatorFuzzy.preparePinyin(this._allOptions, (o) => o.label);
      }
      this._onSelect = handlers.onSelect;
      this._onClose = handlers.onClose || null;
      this._ensureDom();
      this._open = true;
      this._host.hidden = false;
      this._search.value = "";
      this._applyFilter("");
      this._position();
      document.addEventListener("pointerdown", this._onDocPointerDown, true);
      document.addEventListener("keydown", this._onKeyDown, true);
      window.addEventListener("scroll", this._onScrollOrResize, true);
      window.addEventListener("resize", this._onScrollOrResize, true);
      // Focus search after paint so native select does not steal focus
      requestAnimationFrame(() => {
        try {
          this._search.focus({ preventScroll: true });
          this._search.select();
        } catch (_) {
          /* ignore */
        }
      });
    }

    /**
     * @param {{ silent?: boolean }} [opts]
     */
    close(opts) {
      if (!this._open) return;
      this._open = false;
      if (this._host) this._host.hidden = true;
      document.removeEventListener("pointerdown", this._onDocPointerDown, true);
      document.removeEventListener("keydown", this._onKeyDown, true);
      window.removeEventListener("scroll", this._onScrollOrResize, true);
      window.removeEventListener("resize", this._onScrollOrResize, true);
      const onClose = this._onClose;
      this._select = null;
      this._allOptions = [];
      this._visible = [];
      this._onSelect = null;
      this._onClose = null;
      if (!opts || !opts.silent) {
        if (onClose) onClose();
      }
    }

    destroy() {
      this.close({ silent: true });
      if (this._host && this._host.parentNode) {
        this._host.parentNode.removeChild(this._host);
      }
      this._host = null;
      this._shadow = null;
      this._panel = null;
      this._search = null;
      this._list = null;
      this._footer = null;
    }

    _ensureDom() {
      if (this._host) return;
      const host = document.createElement("div");
      host.id = HOST_ID;
      host.setAttribute("data-chrome-list-locator", "host");
      // Attach at documentElement so it works even if body is missing briefly
      (document.documentElement || document.body).appendChild(host);
      const shadow = host.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = PANEL_CSS;
      const panel = document.createElement("div");
      panel.className = "panel";
      panel.setAttribute("role", "listbox");
      panel.setAttribute("aria-label", "Searchable select options");

      const searchWrap = document.createElement("div");
      searchWrap.className = "search-wrap";
      const search = document.createElement("input");
      search.className = "search";
      search.type = "search";
      search.placeholder = "Type to filter…";
      search.setAttribute("autocomplete", "off");
      search.setAttribute("spellcheck", "false");
      search.setAttribute("aria-label", "Filter options");
      searchWrap.appendChild(search);

      const list = document.createElement("div");
      list.className = "list";
      list.setAttribute("role", "presentation");

      const footer = document.createElement("div");
      footer.className = "footer";
      footer.textContent = "↑↓ navigate · Enter select · Esc close";

      panel.appendChild(searchWrap);
      panel.appendChild(list);
      panel.appendChild(footer);
      shadow.appendChild(style);
      shadow.appendChild(panel);

      search.addEventListener("input", this._onSearchInput);
      // Prevent page shortcuts while typing
      search.addEventListener("keydown", (e) => e.stopPropagation());

      this._host = host;
      this._shadow = shadow;
      this._panel = panel;
      this._search = search;
      this._list = list;
      this._footer = footer;
    }

    _onSearchInput() {
      this._applyFilter(this._search.value);
    }

    /**
     * @param {string} query
     */
    _applyFilter(query) {
      const fuzzy = global.ListLocatorFuzzy;
      this._visible = fuzzy
        ? fuzzy.fuzzyFilter(query, this._allOptions, (o) => o.label)
        : this._allOptions.filter((o) =>
            o.label.toLocaleLowerCase().includes(String(query).toLocaleLowerCase())
          );

      // Prefer currently selected option as default highlight when unfiltered
      let active = 0;
      if (!String(query || "").trim()) {
        const selIdx = this._visible.findIndex((o) => o.selected);
        if (selIdx >= 0) active = selIdx;
      }
      this._activeIndex = this._visible.length ? Math.min(active, this._visible.length - 1) : 0;
      this._renderList();
      this._updateFooter();
    }

    _renderList() {
      const list = this._list;
      list.textContent = "";
      if (!this._visible.length) {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "No matches";
        list.appendChild(empty);
        return;
      }

      let lastGroup = undefined;
      this._visible.forEach((opt, i) => {
        const group = opt.group == null ? null : opt.group;
        if (group !== lastGroup && group != null && group !== "") {
          const label = document.createElement("div");
          label.className = "group-label";
          label.textContent = group;
          list.appendChild(label);
        }
        lastGroup = group;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "option";
        if (i === this._activeIndex) btn.classList.add("is-active");
        if (opt.selected) btn.classList.add("is-selected");
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", i === this._activeIndex ? "true" : "false");
        btn.dataset.index = String(i);
        btn.textContent = opt.label;
        btn.title = opt.label;
        btn.addEventListener("mouseenter", () => {
          this._setActive(i, false);
        });
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          this._choose(i);
        });
        list.appendChild(btn);
      });
      this._scrollActiveIntoView();
    }

    _updateFooter() {
      const n = this._visible.length;
      const total = this._allOptions.length;
      this._footer.textContent =
        (n === total ? `${n} options` : `${n} of ${total}`) +
        " · ↑↓ navigate · Enter select · Esc close";
    }

    /**
     * @param {number} index
     * @param {boolean} scroll
     */
    _setActive(index, scroll) {
      if (!this._visible.length) return;
      const next = Math.max(0, Math.min(index, this._visible.length - 1));
      if (next === this._activeIndex) {
        if (scroll) this._scrollActiveIntoView();
        return;
      }
      this._activeIndex = next;
      const buttons = this._list.querySelectorAll(".option");
      buttons.forEach((el, i) => {
        const active = i === next;
        el.classList.toggle("is-active", active);
        el.setAttribute("aria-selected", active ? "true" : "false");
      });
      if (scroll) this._scrollActiveIntoView();
    }

    _scrollActiveIntoView() {
      const el = this._list.querySelector(`.option[data-index="${this._activeIndex}"]`);
      if (el && typeof el.scrollIntoView === "function") {
        el.scrollIntoView({ block: "nearest" });
      }
    }

    /**
     * @param {number} index
     */
    _choose(index) {
      const opt = this._visible[index];
      if (!opt || !this._onSelect) return;
      const handler = this._onSelect;
      this.close({ silent: true });
      handler(opt);
    }

    _position() {
      if (!this._select || !this._panel) return;
      const rect = this._select.getBoundingClientRect();
      const panel = this._panel;
      const margin = 8;
      const gap = 4;

      // Measure with temporary visibility
      panel.style.visibility = "hidden";
      panel.style.left = "0px";
      panel.style.top = "0px";
      panel.style.minWidth = Math.max(rect.width, 220) + "px";

      const pw = panel.offsetWidth || 280;
      const ph = panel.offsetHeight || 280;

      let left = rect.left;
      let top = rect.bottom + gap;

      // Flip above if not enough room below
      if (top + ph + margin > window.innerHeight && rect.top - gap - ph > margin) {
        top = rect.top - gap - ph;
      }
      // Clamp vertical
      top = Math.max(margin, Math.min(top, window.innerHeight - ph - margin));
      // Clamp horizontal
      left = Math.max(margin, Math.min(left, window.innerWidth - pw - margin));

      panel.style.left = Math.round(left) + "px";
      panel.style.top = Math.round(top) + "px";
      panel.style.visibility = "visible";
    }

    _onScrollOrResize() {
      if (!this._open) return;
      // Close if select is no longer in the document / not visible
      if (!this._select || !this._select.isConnected) {
        this.close();
        return;
      }
      this._position();
    }

    /**
     * @param {PointerEvent} e
     */
    _onDocPointerDown(e) {
      if (!this._open) return;
      const path = typeof e.composedPath === "function" ? e.composedPath() : [];
      if (path.includes(this._host) || path.includes(this._panel)) return;
      if (this._select && (e.target === this._select || this._select.contains(/** @type {Node} */ (e.target)))) {
        // Click on the same select: keep open / re-focus search
        e.preventDefault();
        try {
          this._search.focus({ preventScroll: true });
        } catch (_) {
          /* ignore */
        }
        return;
      }
      this.close();
    }

    /**
     * @param {KeyboardEvent} e
     */
    _onKeyDown(e) {
      if (!this._open) return;
      const key = e.key;
      if (key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.close();
        return;
      }
      if (key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        this._setActive(this._activeIndex + 1, true);
        return;
      }
      if (key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        this._setActive(this._activeIndex - 1, true);
        return;
      }
      if (key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        if (this._visible.length) this._choose(this._activeIndex);
        return;
      }
      if (key === "Tab") {
        // Close and allow natural tab navigation
        this.close();
      }
    }
  }

  global.ListLocatorOverlay = SelectOverlay;
})(typeof globalThis !== "undefined" ? globalThis : window);
