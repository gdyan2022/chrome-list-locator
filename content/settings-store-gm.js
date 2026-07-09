/**
 * Tampermonkey / Greasemonkey storage settings backend (userscript only).
 */
(function (global) {
  "use strict";

  const SETTINGS_KEY = "cll.settings.v1";
  const LAST_HOST_KEY = "cll.lastHost.v1";

  /**
   * @param {{ getValue?: Function, setValue?: Function, addValueChangeListener?: Function }} [gm]
   */
  function createGmStore(gm) {
    const schema = global.ListLocatorSettingsSchema;
    if (!schema) throw new Error("ListLocatorSettingsSchema is required");

    const api = gm || {
      getValue: global.GM_getValue,
      setValue: global.GM_setValue,
      addValueChangeListener: global.GM_addValueChangeListener,
    };

    if (typeof api.getValue !== "function" || typeof api.setValue !== "function") {
      throw new Error("GM_getValue/GM_setValue are unavailable");
    }

    /** @type {Set<Function>} */
    const listeners = new Set();

    async function get() {
      let raw;
      try {
        raw = await Promise.resolve(api.getValue(SETTINGS_KEY, schema.DEFAULT_SETTINGS));
      } catch (_) {
        raw = schema.DEFAULT_SETTINGS;
      }
      return schema.normalizeSettings(raw);
    }

    async function set(partial) {
      const current = await get();
      const next = schema.mergeSettings(current, partial);
      await Promise.resolve(api.setValue(SETTINGS_KEY, next));
      // Local emit: some managers only notify remote tabs
      emit(next, Object.keys(partial || {}), "local");
      return next;
    }

    function emit(settings, changedKeys, source) {
      for (const fn of Array.from(listeners)) {
        try {
          fn({ settings, changedKeys, source });
        } catch (_) {
          /* ignore */
        }
      }
    }

    function subscribe(fn) {
      listeners.add(fn);
      let id = null;
      if (typeof api.addValueChangeListener === "function") {
        try {
          id = api.addValueChangeListener(
            SETTINGS_KEY,
            (_name, _oldValue, newValue, remote) => {
              emit(
                schema.normalizeSettings(newValue),
                ["enabled", "threshold", "disabledHosts"],
                remote ? "userscript" : "local"
              );
            }
          );
        } catch (_) {
          id = null;
        }
      }
      return () => {
        listeners.delete(fn);
        if (
          id != null &&
          typeof global.GM_removeValueChangeListener === "function"
        ) {
          try {
            global.GM_removeValueChangeListener(id);
          } catch (_) {
            /* ignore */
          }
        }
      };
    }

    async function getLastHost() {
      let raw = "";
      try {
        raw = await Promise.resolve(api.getValue(LAST_HOST_KEY, ""));
      } catch (_) {
        raw = "";
      }
      return typeof raw === "string" ? raw.trim().toLowerCase() : "";
    }

    async function setLastHost(host) {
      try {
        await Promise.resolve(api.setValue(LAST_HOST_KEY, host || ""));
      } catch (_) {
        /* ignore */
      }
    }

    return { get, set, subscribe, getLastHost, setLastHost };
  }

  global.ListLocatorSettingsStoreGm = { createGmStore };
})(typeof globalThis !== "undefined" ? globalThis : window);
