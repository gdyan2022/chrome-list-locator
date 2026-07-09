(function () {
  "use strict";

  const DEFAULT_THRESHOLD = 10;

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

  function normalizeHosts(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((h) => typeof h === "string")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
  }

  /**
   * Resolve current hostname without the tabs permission:
   * content scripts write `lastHost` to storage.local on load.
   * Prefer lastHost matching the most recently focused page.
   */
  function getCurrentHost() {
    return new Promise((resolve) => {
      chrome.storage.local.get({ lastHost: "" }, (data) => {
        const host = typeof data.lastHost === "string" ? data.lastHost.trim().toLowerCase() : "";
        resolve(host);
      });
    });
  }

  function load() {
    return new Promise((resolve) => {
      chrome.storage.sync.get(
        {
          enabled: true,
          threshold: DEFAULT_THRESHOLD,
          disabledHosts: [],
        },
        (data) => {
          resolve({
            enabled: data.enabled !== false,
            threshold:
              typeof data.threshold === "number" && data.threshold >= 1
                ? Math.floor(data.threshold)
                : DEFAULT_THRESHOLD,
            disabledHosts: normalizeHosts(data.disabledHosts),
          });
        }
      );
    });
  }

  function save(partial) {
    return new Promise((resolve) => {
      chrome.storage.sync.set(partial, () => resolve());
    });
  }

  async function init() {
    const [cfg, host] = await Promise.all([load(), getCurrentHost()]);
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
      await save({ enabled: enabledEl.checked });
      flash(enabledEl.checked ? "Enabled" : "Disabled");
    });

    disableSiteEl.addEventListener("change", async () => {
      if (!currentHost) return;
      const latest = await load();
      let hosts = normalizeHosts(latest.disabledHosts);
      if (disableSiteEl.checked) {
        if (!hosts.includes(currentHost)) hosts.push(currentHost);
      } else {
        hosts = hosts.filter((h) => h !== currentHost);
      }
      await save({ disabledHosts: hosts });
      flash(disableSiteEl.checked ? "Site disabled" : "Site enabled");
    });

    const commitThreshold = async () => {
      let n = parseInt(thresholdEl.value, 10);
      if (!Number.isFinite(n) || n < 1) n = DEFAULT_THRESHOLD;
      if (n > 9999) n = 9999;
      thresholdEl.value = String(n);
      await save({ threshold: n });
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
