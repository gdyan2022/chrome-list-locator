/**
 * Chrome storage settings backend (extension only).
 */
(function (global) {
  "use strict";

  const SYNC_KEYS = ["enabled", "threshold", "disabledHosts"];

  /**
   * @param {typeof chrome} [chromeApi]
   */
  function createChromeStore(chromeApi) {
    const schema = global.ListLocatorSettingsSchema;
    if (!schema) throw new Error("ListLocatorSettingsSchema is required");
    const api = chromeApi || global.chrome;
    if (!api || !api.storage || !api.storage.sync) {
      throw new Error("chrome.storage is unavailable");
    }

    function get() {
      return new Promise((resolve) => {
        try {
          api.storage.sync.get(schema.DEFAULT_SETTINGS, (data) => {
            if (api.runtime && api.runtime.lastError) {
              resolve(schema.normalizeSettings(schema.DEFAULT_SETTINGS));
              return;
            }
            resolve(schema.normalizeSettings(data));
          });
        } catch (_) {
          resolve(schema.normalizeSettings(schema.DEFAULT_SETTINGS));
        }
      });
    }

    async function set(partial) {
      const current = await get();
      const next = schema.mergeSettings(current, partial);
      await new Promise((resolve) => {
        try {
          api.storage.sync.set(next, () => resolve());
        } catch (_) {
          resolve();
        }
      });
      return next;
    }

    function subscribe(fn) {
      const listener = async (changes, area) => {
        if (area !== "sync") return;
        const changedKeys = Object.keys(changes).filter(
          (k) => SYNC_KEYS.indexOf(k) !== -1
        );
        if (!changedKeys.length) return;
        fn({
          settings: await get(),
          changedKeys,
          source: "extension",
        });
      };
      try {
        api.storage.onChanged.addListener(listener);
      } catch (_) {
        return () => {};
      }
      return () => {
        try {
          api.storage.onChanged.removeListener(listener);
        } catch (_) {
          /* ignore */
        }
      };
    }

    function getLastHost() {
      return new Promise((resolve) => {
        try {
          api.storage.local.get({ lastHost: "" }, (data) => {
            resolve(
              typeof data.lastHost === "string"
                ? data.lastHost.trim().toLowerCase()
                : ""
            );
          });
        } catch (_) {
          resolve("");
        }
      });
    }

    function setLastHost(host) {
      return new Promise((resolve) => {
        try {
          api.storage.local.set({ lastHost: host || "" }, () => resolve());
        } catch (_) {
          resolve();
        }
      });
    }

    return { get, set, subscribe, getLastHost, setLastHost };
  }

  global.ListLocatorSettingsStoreChrome = { createChromeStore };
})(typeof globalThis !== "undefined" ? globalThis : window);
