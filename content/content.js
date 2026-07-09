/**
 * Chrome List Locator — content script entry.
 * Enhances long native single-select <select> elements with a searchable overlay.
 */
(function () {
  "use strict";

  // Avoid double-injection in the same frame
  if (globalThis.__chromeListLocatorInstalled) return;
  globalThis.__chromeListLocatorInstalled = true;

  const DEFAULT_THRESHOLD = 10;
  const ENHANCED_ATTR = "data-cll-enhanced";
  const BOUND_FLAG = "__cllBound";

  /** @type {{ enabled: boolean, threshold: number, disabledHosts: string[] }} */
  let settings = {
    enabled: true,
    threshold: DEFAULT_THRESHOLD,
    disabledHosts: [],
  };

  /** @type {InstanceType<typeof globalThis.ListLocatorOverlay>|null} */
  let overlay = null;

  /** @type {{ refreshSettings: () => void, destroyActiveSessions?: () => void }|null} */
  let ariaListboxController = null;

  /** @type {WeakSet<HTMLSelectElement>} */
  const tracked = new WeakSet();

  /** @type {WeakMap<HTMLSelectElement, () => void>} */
  const cleanups = new WeakMap();

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  function hostname() {
    try {
      return location.hostname || "";
    } catch (_) {
      return "";
    }
  }

  function isHostDisabled() {
    const host = hostname();
    if (!host) return false;
    return settings.disabledHosts.some(
      (h) => h === host || (h && host.endsWith("." + h))
    );
  }

  function isGloballyActive() {
    return settings.enabled && !isHostDisabled();
  }

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        chrome.storage.sync.get(
          {
            enabled: true,
            threshold: DEFAULT_THRESHOLD,
            disabledHosts: [],
          },
          (data) => {
            if (chrome.runtime.lastError) {
              resolve();
              return;
            }
            settings = {
              enabled: data.enabled !== false,
              threshold:
                typeof data.threshold === "number" && data.threshold >= 1
                  ? Math.floor(data.threshold)
                  : DEFAULT_THRESHOLD,
              disabledHosts: Array.isArray(data.disabledHosts)
                ? data.disabledHosts.filter((h) => typeof h === "string")
                : [],
            };
            resolve();
          }
        );
      } catch (_) {
        resolve();
      }
    });
  }

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "sync" && area !== "local") return;
      let dirty = false;
      if (changes.enabled) {
        settings.enabled = changes.enabled.newValue !== false;
        dirty = true;
      }
      if (changes.threshold) {
        const t = changes.threshold.newValue;
        settings.threshold =
          typeof t === "number" && t >= 1 ? Math.floor(t) : DEFAULT_THRESHOLD;
        dirty = true;
      }
      if (changes.disabledHosts) {
        settings.disabledHosts = Array.isArray(changes.disabledHosts.newValue)
          ? changes.disabledHosts.newValue.filter((h) => typeof h === "string")
          : [];
        dirty = true;
      }
      if (dirty) refreshAll();
    });
  } catch (_) {
    /* extension context may be missing in some test embeds */
  }

  // ---------------------------------------------------------------------------
  // Select helpers
  // ---------------------------------------------------------------------------

  function isEligibleSelect(el) {
    if (!el || el.tagName !== "SELECT") return false;
    if (el.multiple) return false;
    if (el.disabled) return false;
    // size > 1 is a listbox, not a dropdown
    if (el.size && el.size > 1) return false;
    return true;
  }

  function countOptions(select) {
    return select.options ? select.options.length : 0;
  }

  function shouldEnhance(select) {
    if (!isGloballyActive()) return false;
    if (!isEligibleSelect(select)) return false;
    return countOptions(select) >= settings.threshold;
  }

  /**
   * Flatten options including optgroup labels.
   * @param {HTMLSelectElement} select
   */
  function flattenOptions(select) {
    /** @type {Array<{ value: string, label: string, disabled: boolean, group: string|null, selected: boolean, optionIndex: number }>} */
    const out = [];
    const children = select.children;
    let optionIndex = 0;

    function isOptionDisabled(opt) {
      // Prefer :disabled so <optgroup disabled> descendants are excluded too.
      try {
        if (typeof opt.matches === "function") return opt.matches(":disabled");
      } catch (_) {
        /* ignore */
      }
      return !!(opt.disabled || (opt.parentElement && opt.parentElement.disabled));
    }

    function pushOption(opt, group) {
      out.push({
        value: opt.value,
        label: (opt.label || opt.textContent || opt.value || "").trim(),
        disabled: isOptionDisabled(opt),
        group: group,
        selected: !!opt.selected,
        optionIndex: optionIndex++,
      });
    }

    for (let i = 0; i < children.length; i++) {
      const child = children[i];
      if (child.tagName === "OPTGROUP") {
        const groupLabel = child.label || "";
        const opts = child.children;
        for (let j = 0; j < opts.length; j++) {
          if (opts[j].tagName === "OPTION") {
            pushOption(/** @type {HTMLOptionElement} */ (opts[j]), groupLabel);
          }
        }
      } else if (child.tagName === "OPTION") {
        pushOption(/** @type {HTMLOptionElement} */ (child), null);
      }
    }

    // Fallback: some browsers may only expose .options
    if (!out.length && select.options) {
      for (let i = 0; i < select.options.length; i++) {
        const opt = select.options[i];
        out.push({
          value: opt.value,
          label: (opt.label || opt.text || opt.value || "").trim(),
          disabled: isOptionDisabled(opt),
          group: opt.parentElement && opt.parentElement.tagName === "OPTGROUP"
            ? opt.parentElement.label || null
            : null,
          selected: !!opt.selected,
          optionIndex: i,
        });
      }
    }
    return out;
  }

  /**
   * Set select value using the native prototype setter (React-controlled compatible)
   * and dispatch input + change events.
   * @param {HTMLSelectElement} select
   * @param {string} value
   */
  function setSelectValue(select, value) {
    const proto = window.HTMLSelectElement && window.HTMLSelectElement.prototype;
    const descriptor = proto
      ? Object.getOwnPropertyDescriptor(proto, "value")
      : null;
    const setter = descriptor && descriptor.set;

    const prev = select.value;
    if (setter) {
      setter.call(select, value);
    } else {
      select.value = value;
    }

    // Ensure selectedIndex matches if value did not change reference equality issues
    if (select.value !== value) {
      const opts = select.options;
      for (let i = 0; i < opts.length; i++) {
        if (opts[i].value === value) {
          select.selectedIndex = i;
          break;
        }
      }
    }

    // Always fire events so listeners / frameworks update (even if value equal —
    // user explicitly re-selected). Prefer bubbling events.
    try {
      select.dispatchEvent(new Event("input", { bubbles: true }));
    } catch (_) {
      /* ignore */
    }
    try {
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } catch (_) {
      /* ignore */
    }

    return prev !== select.value;
  }

  // ---------------------------------------------------------------------------
  // Enhance / unenhance
  // ---------------------------------------------------------------------------

  function getOverlay() {
    if (!overlay) {
      const OverlayCtor = globalThis.ListLocatorOverlay;
      if (!OverlayCtor) return null;
      overlay = new OverlayCtor();
    }
    return overlay;
  }

  /**
   * @param {HTMLSelectElement} select
   */
  function openForSelect(select) {
    if (!shouldEnhance(select)) return;
    const ov = getOverlay();
    if (!ov) return;
    // If already open for this select, just re-focus
    if (ov.isOpen && ov.activeSelect === select) return;

    const options = flattenOptions(select);
    ov.open(select, options, {
      onSelect: (opt) => {
        setSelectValue(select, opt.value);
        try {
          select.focus({ preventScroll: true });
        } catch (_) {
          /* ignore */
        }
      },
      onClose: () => {
        // leave focus on select after Esc
        try {
          if (select.isConnected) select.focus({ preventScroll: true });
        } catch (_) {
          /* ignore */
        }
      },
    });
  }

  /**
   * Intercept mousedown/keydown that would open the native picker.
   * @param {HTMLSelectElement} select
   */
  function bindSelect(select) {
    if (select[BOUND_FLAG]) return;
    select[BOUND_FLAG] = true;
    tracked.add(select);

    const onPointerDown = (e) => {
      if (!shouldEnhance(select)) return;
      // Only primary button
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      openForSelect(select);
    };

    const onFocus = () => {
      // Do not auto-open on pure focus (keyboard tab); open on Space/Alt+Down
    };

    const onKeyDown = (e) => {
      if (!shouldEnhance(select)) return;
      // Space, Enter, Alt+ArrowDown typically open native list
      const opens =
        e.key === " " ||
        e.key === "Spacebar" ||
        e.key === "Enter" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "F4";
      if (!opens) return;
      // Allow pure arrow navigation when size listbox — already excluded
      e.preventDefault();
      e.stopPropagation();
      openForSelect(select);
    };

    // mousedown fires before the native picker in Chromium
    select.addEventListener("mousedown", onPointerDown, true);
    select.addEventListener("keydown", onKeyDown, true);
    select.addEventListener("focus", onFocus, true);

    // Mark for debugging / CSS hooks
    select.setAttribute(ENHANCED_ATTR, "1");

    cleanups.set(select, () => {
      select.removeEventListener("mousedown", onPointerDown, true);
      select.removeEventListener("keydown", onKeyDown, true);
      select.removeEventListener("focus", onFocus, true);
      select.removeAttribute(ENHANCED_ATTR);
      try {
        delete select[BOUND_FLAG];
      } catch (_) {
        select[BOUND_FLAG] = false;
      }
    });
  }

  /**
   * @param {HTMLSelectElement} select
   */
  function unbindSelect(select) {
    const cleanup = cleanups.get(select);
    if (cleanup) {
      cleanup();
      cleanups.delete(select);
    }
    if (overlay && overlay.isOpen && overlay.activeSelect === select) {
      overlay.close({ silent: true });
    }
  }

  /**
   * @param {HTMLSelectElement} select
   */
  function syncSelect(select) {
    if (!isEligibleSelect(select)) {
      unbindSelect(select);
      return;
    }
    if (shouldEnhance(select)) {
      bindSelect(select);
      select.setAttribute(ENHANCED_ATTR, "1");
    } else {
      // Still bound but not currently enhanced: clear mark, keep listeners
      // so threshold/settings changes work; listeners no-op when not eligible.
      if (select[BOUND_FLAG]) {
        select.removeAttribute(ENHANCED_ATTR);
      } else {
        // Bind so we can react if options grow later? Prefer binding all eligible singles.
        bindSelect(select);
        if (!shouldEnhance(select)) select.removeAttribute(ENHANCED_ATTR);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // DOM walk (light DOM + open shadow roots)
  // ---------------------------------------------------------------------------

  /**
   * @param {Node} root
   * @param {(el: HTMLSelectElement) => void} visit
   */
  function walkSelects(root, visit) {
    if (!root) return;

    if (root.nodeType === 1) {
      const el = /** @type {Element} */ (root);
      if (el.tagName === "SELECT") {
        visit(/** @type {HTMLSelectElement} */ (el));
      }
      // Open shadow roots only (closed are inaccessible by design)
      if (el.shadowRoot) {
        walkSelects(el.shadowRoot, visit);
      }
    }

    // querySelectorAll does not pierce shadow; walk children + open shadows
    const docOrEl =
      root.nodeType === 9 || root.nodeType === 11 || root.nodeType === 1
        ? root
        : null;
    if (!docOrEl) return;

    /** @type {NodeListOf<HTMLSelectElement>|HTMLSelectElement[]} */
    let selects = [];
    try {
      if (typeof docOrEl.querySelectorAll === "function") {
        selects = docOrEl.querySelectorAll("select");
      }
    } catch (_) {
      selects = [];
    }
    for (let i = 0; i < selects.length; i++) {
      visit(selects[i]);
    }

    // Also find open shadow hosts that may contain selects not yet visited
    try {
      const all = typeof docOrEl.querySelectorAll === "function"
        ? docOrEl.querySelectorAll("*")
        : [];
      for (let i = 0; i < all.length; i++) {
        const node = all[i];
        if (node.shadowRoot) {
          walkSelects(node.shadowRoot, visit);
        }
      }
    } catch (_) {
      /* ignore */
    }
  }

  function scanRoot(root) {
    walkSelects(root || document, (select) => {
      syncSelect(select);
    });
  }

  function refreshAll() {
    if (overlay && overlay.isOpen && !isGloballyActive()) {
      overlay.close({ silent: true });
    }
    scanRoot(document);
    if (ariaListboxController) ariaListboxController.refreshSettings();
  }

  // ---------------------------------------------------------------------------
  // MutationObserver for dynamic selects / option changes
  // ---------------------------------------------------------------------------

  let moScheduled = false;
  /** @type {Set<Node>} */
  const pendingRoots = new Set();

  function scheduleScan(root) {
    pendingRoots.add(root || document);
    if (moScheduled) return;
    moScheduled = true;
    requestAnimationFrame(() => {
      moScheduled = false;
      const roots = Array.from(pendingRoots);
      pendingRoots.clear();
      for (const r of roots) {
        try {
          scanRoot(r);
        } catch (_) {
          /* ignore */
        }
      }
    });
  }

  function observe(root) {
    if (!root || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver((mutations) => {
      let needFull = false;
      for (const m of mutations) {
        if (m.type === "childList") {
          if (m.addedNodes && m.addedNodes.length) needFull = true;
          // Option list changes under a select
          if (m.target && m.target.tagName === "SELECT") {
            syncSelect(/** @type {HTMLSelectElement} */ (m.target));
          }
          if (m.target && m.target.tagName === "OPTGROUP") {
            const sel = m.target.closest && m.target.closest("select");
            if (sel) syncSelect(/** @type {HTMLSelectElement} */ (sel));
          }
        } else if (m.type === "attributes" && m.target && m.target.tagName === "SELECT") {
          syncSelect(/** @type {HTMLSelectElement} */ (m.target));
        }
      }
      if (needFull) scheduleScan(root);
    });
    try {
      observer.observe(root, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["disabled", "multiple", "size"],
      });
    } catch (_) {
      /* ignore */
    }
    return observer;
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  function publishHost() {
    const host = hostname();
    if (!host) return;
    try {
      // Used by the popup (storage-only) to know the "current" site.
      chrome.storage.local.set({ lastHost: host });
    } catch (_) {
      /* ignore */
    }
  }

  async function boot() {
    await loadSettings();
    publishHost();
    scanRoot(document);
    observe(document.documentElement || document);
    if (globalThis.ListLocatorAriaListbox) {
      ariaListboxController = globalThis.ListLocatorAriaListbox.init({
        getSettings: () => settings,
        isGloballyActive,
        getThreshold: () => settings.threshold,
      });
    }

    // Catch late open-shadow attachments via periodic light scan (cheap)
    // only when document is visible
    let ticks = 0;
    const interval = setInterval(() => {
      ticks += 1;
      if (ticks > 20) {
        // After ~40s, slow down
        if (ticks % 5 !== 0) return;
      }
      if (document.hidden) return;
      scanRoot(document);
    }, 2000);

    // Clean interval if page unloads
    window.addEventListener(
      "pagehide",
      () => {
        clearInterval(interval);
        if (overlay) overlay.destroy();
        if (ariaListboxController && ariaListboxController.destroyActiveSessions) {
          ariaListboxController.destroyActiveSessions();
        }
      },
      { once: true }
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      boot();
    });
  } else {
    boot();
  }
})();
