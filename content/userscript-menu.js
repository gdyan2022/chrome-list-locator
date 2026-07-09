/**
 * Tampermonkey menu commands for settings (userscript only).
 */
(function (global) {
  "use strict";

  function hostname() {
    try {
      return (location.hostname || "").toLowerCase();
    } catch (_) {
      return "";
    }
  }

  function formatSettings(settings, host) {
    const disabled = host
      ? settings.disabledHosts.indexOf(host) !== -1
      : false;
    return [
      "Chrome List Locator (userscript)",
      "enabled: " + (settings.enabled ? "yes" : "no"),
      "threshold: " + settings.threshold,
      "host: " + (host || "(none)"),
      "host disabled: " + (disabled ? "yes" : "no"),
      "disabledHosts: " +
        (settings.disabledHosts.length
          ? settings.disabledHosts.join(", ")
          : "(none)"),
    ].join("\n");
  }

  async function toggleHost(store, host, disable) {
    if (!host) return;
    const settings = await store.get();
    const schema = global.ListLocatorSettingsSchema;
    let hosts = schema
      ? schema.normalizeHosts(settings.disabledHosts)
      : settings.disabledHosts.slice();
    if (disable) {
      if (hosts.indexOf(host) === -1) hosts.push(host);
    } else {
      hosts = hosts.filter((h) => h !== host);
    }
    await store.set({ disabledHosts: hosts });
  }

  /**
   * @param {{ store: object, app?: object }} opts
   */
  function install(opts) {
    const store = opts && opts.store;
    if (!store) return;
    const registerMenu =
      typeof global.GM_registerMenuCommand === "function"
        ? global.GM_registerMenuCommand.bind(global)
        : null;
    const unregisterMenu =
      typeof global.GM_unregisterMenuCommand === "function"
        ? global.GM_unregisterMenuCommand.bind(global)
        : null;

    if (!registerMenu) return;

    /** @type {Array<string|number>} */
    let commandIds = [];

    function unregisterOldCommands() {
      if (!unregisterMenu) {
        commandIds = [];
        return;
      }
      for (const id of commandIds) {
        try {
          unregisterMenu(id);
        } catch (_) {
          /* ignore */
        }
      }
      commandIds = [];
    }

    async function register() {
      unregisterOldCommands();
      const settings = await store.get();
      const host = hostname();
      const disabled = host
        ? settings.disabledHosts.indexOf(host) !== -1
        : false;

      commandIds.push(
        registerMenu(
          settings.enabled
            ? "Chrome List Locator: Disable globally"
            : "Chrome List Locator: Enable globally",
          async () => {
            await store.set({ enabled: !settings.enabled });
          }
        )
      );

      if (host) {
        commandIds.push(
          registerMenu(
            disabled
              ? "Enable on this site: " + host
              : "Disable on this site: " + host,
            async () => {
              await toggleHost(store, host, !disabled);
            }
          )
        );
      }

      commandIds.push(
        registerMenu("Set option threshold...", async () => {
          const input = prompt(
            "Minimum options before enhancement",
            String(settings.threshold)
          );
          if (input == null) return;
          let n = parseInt(input, 10);
          if (!Number.isFinite(n) || n < 1) n = 10;
          n = Math.max(1, Math.min(9999, n));
          await store.set({ threshold: n });
        })
      );

      commandIds.push(
        registerMenu("Show current settings", async () => {
          const latest = await store.get();
          alert(formatSettings(latest, host));
        })
      );
    }

    store.subscribe(() => {
      register();
    });

    register();
  }

  global.ListLocatorUserscriptMenu = { install };
})(typeof globalThis !== "undefined" ? globalThis : window);
