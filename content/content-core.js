/**
 * Chrome List Locator — shared content core (channel-agnostic).
 * Channel-agnostic: no browser storage APIs; settings come from an injected store.
 */
(function (global) {
  "use strict";

  const ENHANCED_ATTR = "data-cll-enhanced";
  const BOUND_FLAG = "__cllBound";

  function hostname() {
    try {
      return location.hostname || "";
    } catch (_) {
      return "";
    }
  }

  function claimInstallGuard(channel) {
    try {
      const root = document.documentElement;
      if (!root) return true;
      const existing = root.getAttribute("data-cll-runtime");
      if (existing) return false;
      root.setAttribute("data-cll-runtime", channel || "unknown");
      return true;
    } catch (_) {
      return true;
    }
  }

  class ContentCoreApp {
    /**
     * @param {{ get: Function, set?: Function, subscribe: Function, getLastHost?: Function, setLastHost: Function }} store
     * @param {string} channel
     */
    constructor(store, channel) {
      this.store = store;
      this.channel = channel || "unknown";
      const schema = global.ListLocatorSettingsSchema;
      this.settings = schema
        ? schema.normalizeSettings(schema.DEFAULT_SETTINGS)
        : { enabled: true, threshold: 10, disabledHosts: [] };

      /** @type {InstanceType<typeof global.ListLocatorOverlay>|null} */
      this.overlay = null;
      /** @type {{ refreshSettings: () => void, destroyActiveSessions?: () => void }|null} */
      this.ariaListboxController = null;
      /** @type {WeakSet<HTMLSelectElement>} */
      this.tracked = new WeakSet();
      /** @type {WeakMap<HTMLSelectElement, () => void>} */
      this.cleanups = new WeakMap();
      this.unsubscribe = null;
      this.selectObserver = null;
      this.periodicTimer = null;
      this.started = false;
      this.moScheduled = false;
      /** @type {Set<Node>} */
      this.pendingRoots = new Set();

      this.isGloballyActive = this.isGloballyActive.bind(this);
      this.refreshAll = this.refreshAll.bind(this);
    }

    isHostDisabled() {
      const host = hostname();
      if (!host) return false;
      return this.settings.disabledHosts.some(
        (h) => h === host || (h && host.endsWith("." + h))
      );
    }

    isGloballyActive() {
      return this.settings.enabled !== false && !this.isHostDisabled();
    }

    async start() {
      if (this.started) return this;
      if (!claimInstallGuard(this.channel)) return this;

      // JS-world guard (same isolated world double-inject)
      if (global.__chromeListLocatorInstalled) return this;
      global.__chromeListLocatorInstalled = true;

      try {
        this.settings = await this.store.get();
      } catch (_) {
        /* keep defaults */
      }

      const host = hostname();
      if (host) {
        try {
          await this.store.setLastHost(host);
        } catch (_) {
          /* ignore */
        }
      }

      this.scanRoot(document);
      this.selectObserver = this.observe(document.documentElement || document);
      this.startAriaController();

      this.unsubscribe = this.store.subscribe(({ settings }) => {
        if (settings) this.settings = settings;
        this.refreshAll();
      });

      this.installPeriodicScan();
      this.installPagehideCleanup();
      this.started = true;
      return this;
    }

    startAriaController() {
      if (global.ListLocatorAriaListbox) {
        this.ariaListboxController = global.ListLocatorAriaListbox.init({
          getSettings: () => this.settings,
          isGloballyActive: this.isGloballyActive,
          getThreshold: () => this.settings.threshold,
        });
      }
    }

    refreshAll() {
      if (this.overlay && this.overlay.isOpen && !this.isGloballyActive()) {
        this.overlay.close({ silent: true });
      }
      this.scanRoot(document);
      if (this.ariaListboxController) this.ariaListboxController.refreshSettings();
    }

    destroy() {
      if (this.unsubscribe) {
        try {
          this.unsubscribe();
        } catch (_) {
          /* ignore */
        }
        this.unsubscribe = null;
      }
      if (this.periodicTimer) {
        clearInterval(this.periodicTimer);
        this.periodicTimer = null;
      }
      if (this.selectObserver && this.selectObserver.disconnect) {
        try {
          this.selectObserver.disconnect();
        } catch (_) {
          /* ignore */
        }
        this.selectObserver = null;
      }
      if (this.overlay) {
        try {
          this.overlay.destroy();
        } catch (_) {
          /* ignore */
        }
        this.overlay = null;
      }
      if (
        this.ariaListboxController &&
        this.ariaListboxController.destroyActiveSessions
      ) {
        try {
          this.ariaListboxController.destroyActiveSessions();
        } catch (_) {
          /* ignore */
        }
      }
      this.started = false;
    }

    // -------------------------------------------------------------------------
    // Select helpers
    // -------------------------------------------------------------------------

    isEligibleSelect(el) {
      if (!el || el.tagName !== "SELECT") return false;
      if (el.multiple) return false;
      if (el.disabled) return false;
      if (el.size && el.size > 1) return false;
      return true;
    }

    countOptions(select) {
      return select.options ? select.options.length : 0;
    }

    shouldEnhance(select) {
      if (!this.isGloballyActive()) return false;
      if (!this.isEligibleSelect(select)) return false;
      return this.countOptions(select) >= this.settings.threshold;
    }

    flattenOptions(select) {
      /** @type {Array<{ value: string, label: string, disabled: boolean, group: string|null, selected: boolean, optionIndex: number }>} */
      const out = [];
      const children = select.children;
      let optionIndex = 0;

      function isOptionDisabled(opt) {
        try {
          if (typeof opt.matches === "function") return opt.matches(":disabled");
        } catch (_) {
          /* ignore */
        }
        return !!(
          opt.disabled ||
          (opt.parentElement && opt.parentElement.disabled)
        );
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

      if (!out.length && select.options) {
        for (let i = 0; i < select.options.length; i++) {
          const opt = select.options[i];
          out.push({
            value: opt.value,
            label: (opt.label || opt.text || opt.value || "").trim(),
            disabled: isOptionDisabled(opt),
            group:
              opt.parentElement && opt.parentElement.tagName === "OPTGROUP"
                ? opt.parentElement.label || null
                : null,
            selected: !!opt.selected,
            optionIndex: i,
          });
        }
      }
      return out;
    }

    setSelectValue(select, value) {
      const proto =
        window.HTMLSelectElement && window.HTMLSelectElement.prototype;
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

      if (select.value !== value) {
        const opts = select.options;
        for (let i = 0; i < opts.length; i++) {
          if (opts[i].value === value) {
            select.selectedIndex = i;
            break;
          }
        }
      }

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

    getOverlay() {
      if (!this.overlay) {
        const OverlayCtor = global.ListLocatorOverlay;
        if (!OverlayCtor) return null;
        this.overlay = new OverlayCtor();
      }
      return this.overlay;
    }

    openForSelect(select) {
      if (!this.shouldEnhance(select)) return;
      const ov = this.getOverlay();
      if (!ov) return;
      if (ov.isOpen && ov.activeSelect === select) return;

      const options = this.flattenOptions(select);
      const self = this;
      ov.open(select, options, {
        onSelect: (opt) => {
          self.setSelectValue(select, opt.value);
          try {
            select.focus({ preventScroll: true });
          } catch (_) {
            /* ignore */
          }
        },
        onClose: () => {
          try {
            if (select.isConnected) select.focus({ preventScroll: true });
          } catch (_) {
            /* ignore */
          }
        },
      });
    }

    bindSelect(select) {
      if (select[BOUND_FLAG]) return;
      select[BOUND_FLAG] = true;
      this.tracked.add(select);
      const self = this;

      const onPointerDown = (e) => {
        if (!self.shouldEnhance(select)) return;
        if (e.button != null && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        self.openForSelect(select);
      };

      const onFocus = () => {
        /* no auto-open on pure focus */
      };

      const onKeyDown = (e) => {
        if (!self.shouldEnhance(select)) return;
        const opens =
          e.key === " " ||
          e.key === "Spacebar" ||
          e.key === "Enter" ||
          e.key === "ArrowDown" ||
          e.key === "ArrowUp" ||
          e.key === "F4";
        if (!opens) return;
        e.preventDefault();
        e.stopPropagation();
        self.openForSelect(select);
      };

      select.addEventListener("mousedown", onPointerDown, true);
      select.addEventListener("keydown", onKeyDown, true);
      select.addEventListener("focus", onFocus, true);
      select.setAttribute(ENHANCED_ATTR, "1");

      this.cleanups.set(select, () => {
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

    unbindSelect(select) {
      const cleanup = this.cleanups.get(select);
      if (cleanup) {
        cleanup();
        this.cleanups.delete(select);
      }
      if (
        this.overlay &&
        this.overlay.isOpen &&
        this.overlay.activeSelect === select
      ) {
        this.overlay.close({ silent: true });
      }
    }

    syncSelect(select) {
      if (!this.isEligibleSelect(select)) {
        this.unbindSelect(select);
        return;
      }
      if (this.shouldEnhance(select)) {
        this.bindSelect(select);
        select.setAttribute(ENHANCED_ATTR, "1");
      } else {
        if (select[BOUND_FLAG]) {
          select.removeAttribute(ENHANCED_ATTR);
        } else {
          this.bindSelect(select);
          if (!this.shouldEnhance(select)) select.removeAttribute(ENHANCED_ATTR);
        }
      }
    }

    walkSelects(root, visit) {
      if (!root) return;

      if (root.nodeType === 1) {
        const el = /** @type {Element} */ (root);
        if (el.tagName === "SELECT") {
          visit(/** @type {HTMLSelectElement} */ (el));
        }
        if (el.shadowRoot) {
          this.walkSelects(el.shadowRoot, visit);
        }
      }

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

      try {
        const all =
          typeof docOrEl.querySelectorAll === "function"
            ? docOrEl.querySelectorAll("*")
            : [];
        for (let i = 0; i < all.length; i++) {
          const node = all[i];
          if (node.shadowRoot) {
            this.walkSelects(node.shadowRoot, visit);
          }
        }
      } catch (_) {
        /* ignore */
      }
    }

    scanRoot(root) {
      this.walkSelects(root || document, (select) => {
        this.syncSelect(select);
      });
    }

    scheduleScan(root) {
      this.pendingRoots.add(root || document);
      if (this.moScheduled) return;
      this.moScheduled = true;
      requestAnimationFrame(() => {
        this.moScheduled = false;
        const roots = Array.from(this.pendingRoots);
        this.pendingRoots.clear();
        for (const r of roots) {
          try {
            this.scanRoot(r);
          } catch (_) {
            /* ignore */
          }
        }
      });
    }

    observe(root) {
      if (!root || typeof MutationObserver === "undefined") return null;
      const self = this;
      const observer = new MutationObserver((mutations) => {
        let needFull = false;
        for (const m of mutations) {
          if (m.type === "childList") {
            if (m.addedNodes && m.addedNodes.length) needFull = true;
            if (m.target && m.target.tagName === "SELECT") {
              self.syncSelect(/** @type {HTMLSelectElement} */ (m.target));
            }
            if (m.target && m.target.tagName === "OPTGROUP") {
              const sel = m.target.closest && m.target.closest("select");
              if (sel) self.syncSelect(/** @type {HTMLSelectElement} */ (sel));
            }
          } else if (
            m.type === "attributes" &&
            m.target &&
            m.target.tagName === "SELECT"
          ) {
            self.syncSelect(/** @type {HTMLSelectElement} */ (m.target));
          }
        }
        if (needFull) self.scheduleScan(root);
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

    installPeriodicScan() {
      let ticks = 0;
      this.periodicTimer = setInterval(() => {
        ticks += 1;
        if (ticks > 20) {
          if (ticks % 5 !== 0) return;
        }
        if (document.hidden) return;
        this.scanRoot(document);
      }, 2000);
    }

    installPagehideCleanup() {
      const self = this;
      if (typeof window.addEventListener !== "function") return;
      window.addEventListener(
        "pagehide",
        () => {
          self.destroy();
        },
        { once: true }
      );
    }
  }

  global.ListLocatorCore = {
    /**
     * @param {{ store: object, channel: string }} opts
     */
    async start(opts) {
      const store = opts && opts.store;
      const channel = (opts && opts.channel) || "unknown";
      if (!store) throw new Error("ListLocatorCore.start requires store");
      const app = new ContentCoreApp(store, channel);
      await app.start();
      return app;
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
