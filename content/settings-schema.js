/**
 * Shared settings defaults and normalization (channel-agnostic).
 * Safe for extension popup, content scripts, and userscript builds.
 */
(function (global) {
  "use strict";

  const DEFAULT_SETTINGS = {
    enabled: true,
    threshold: 10,
    disabledHosts: [],
  };

  function normalizeHosts(list) {
    return Array.isArray(list)
      ? list
          .filter((h) => typeof h === "string")
          .map((h) => h.trim().toLowerCase())
          .filter(Boolean)
      : [];
  }

  function normalizeSettings(input) {
    const src = input || {};
    const threshold =
      typeof src.threshold === "number" && src.threshold >= 1
        ? Math.min(9999, Math.floor(src.threshold))
        : DEFAULT_SETTINGS.threshold;
    return {
      enabled: src.enabled !== false,
      threshold,
      disabledHosts: normalizeHosts(src.disabledHosts),
    };
  }

  function mergeSettings(current, partial) {
    return normalizeSettings(Object.assign({}, current || {}, partial || {}));
  }

  global.ListLocatorSettingsSchema = {
    DEFAULT_SETTINGS,
    normalizeHosts,
    normalizeSettings,
    mergeSettings,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
