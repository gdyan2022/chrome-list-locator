(function () {
  "use strict";

  const schema = globalThis.ListLocatorSettingsSchema;
  const storeApi = globalThis.ListLocatorSettingsStoreChrome;
  if (!schema || !storeApi) {
    console.error("[Chrome List Locator] settings store unavailable in popup");
    return;
  }

  const store = storeApi.createChromeStore(globalThis.chrome);
  const DEFAULT_THRESHOLD = schema.DEFAULT_SETTINGS.threshold;

  const enabledEl = document.getElementById("enabled");
  const disableSiteEl = document.getElementById("disableSite");
  const thresholdEl = document.getElementById("threshold");
  const hostHintEl = document.getElementById("hostHint");
  const siteLabelEl = document.getElementById("siteLabel");
  const statusEl = document.getElementById("status");

  /** @type {string} */
  let currentHost = "";

  function flash(msg) {
    statusEl.textContent = msg;
    if (flash._t) clearTimeout(flash._t);
    flash._t = setTimeout(() => {
      statusEl.textContent = "";
    }, 1500);
  }

  async function init() {
    const [cfg, host] = await Promise.all([store.get(), store.getLastHost()]);
    currentHost = host;

    enabledEl.checked = cfg.enabled;
    thresholdEl.value = String(cfg.threshold);

    if (!currentHost) {
      disableSiteEl.disabled = true;
      siteLabelEl.textContent = "Disable on this site";
      hostHintEl.textContent = "Visit a page first, then reopen this popup.";
    } else {
      disableSiteEl.disabled = false;
      siteLabelEl.textContent = "Disable on this site";
      hostHintEl.textContent = currentHost;
      disableSiteEl.checked = cfg.disabledHosts.includes(currentHost);
    }

    enabledEl.addEventListener("change", async () => {
      await store.set({ enabled: enabledEl.checked });
      flash(enabledEl.checked ? "Enabled" : "Disabled");
    });

    disableSiteEl.addEventListener("change", async () => {
      if (!currentHost) return;
      const latest = await store.get();
      let hosts = schema.normalizeHosts(latest.disabledHosts);
      if (disableSiteEl.checked) {
        if (!hosts.includes(currentHost)) hosts.push(currentHost);
      } else {
        hosts = hosts.filter((h) => h !== currentHost);
      }
      await store.set({ disabledHosts: hosts });
      flash(disableSiteEl.checked ? "Site disabled" : "Site enabled");
    });

    const commitThreshold = async () => {
      let n = parseInt(thresholdEl.value, 10);
      if (!Number.isFinite(n) || n < 1) n = DEFAULT_THRESHOLD;
      if (n > 9999) n = 9999;
      thresholdEl.value = String(n);
      await store.set({ threshold: n });
      flash("Threshold saved");
    };

    thresholdEl.addEventListener("change", commitThreshold);
    thresholdEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        commitThreshold();
      }
    });
  }

  init();
})();
