/**
 * Userscript-only bootstrap: GM settings store + menu + shared core.
 */
(async function (global) {
  "use strict";
  if (global.__chromeListLocatorBootstrapStarted) return;
  global.__chromeListLocatorBootstrapStarted = true;

  try {
    if (!global.ListLocatorSettingsStoreGm || !global.ListLocatorCore) {
      return;
    }
    const store = global.ListLocatorSettingsStoreGm.createGmStore();
    const app = await global.ListLocatorCore.start({
      store,
      channel: "userscript",
    });
    if (global.ListLocatorUserscriptMenu) {
      global.ListLocatorUserscriptMenu.install({ store, app });
    }
  } catch (err) {
    try {
      console.error("[Chrome List Locator] userscript bootstrap failed", err);
    } catch (_) {
      /* ignore */
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
