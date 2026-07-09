/**
 * Extension-only bootstrap: Chrome settings store + shared core.
 */
(async function (global) {
  "use strict";
  if (global.__chromeListLocatorBootstrapStarted) return;
  global.__chromeListLocatorBootstrapStarted = true;

  try {
    if (!global.ListLocatorSettingsStoreChrome || !global.ListLocatorCore) {
      return;
    }
    const store = global.ListLocatorSettingsStoreChrome.createChromeStore(
      global.chrome
    );
    await global.ListLocatorCore.start({ store, channel: "extension" });
  } catch (err) {
    try {
      console.error("[Chrome List Locator] extension bootstrap failed", err);
    } catch (_) {
      /* ignore */
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
