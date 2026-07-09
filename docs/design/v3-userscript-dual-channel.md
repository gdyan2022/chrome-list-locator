# Chrome List Locator v3 Dual Channel Design

## 目标

v3 让同一套核心逻辑同时支撑两个分发渠道：

- Chrome MV3 extension：继续通过 `manifest.json` 注入 content scripts，popup 设置体验不降级。
- Tampermonkey userscript：生成 `dist/chrome-list-locator.user.js`，用户可直接安装运行。

维护目标：`pinyin-data`、`fuzzy`、`overlay`、`aria-listbox`、native select 增强逻辑零分叉。渠道差异只留在 storage backend、bootstrap 和 userscript menu。

## 架构

```text
                         +--------------------------+
                         |   shared core runtime    |
                         |--------------------------|
                         | content/pinyin-data.js   |
                         | content/fuzzy.js         |
                         | content/overlay.js       |
                         | content/aria-listbox.js  |
                         | content/content-core.js  |
                         +------------+-------------+
                                      |
                    store + env hooks | start()
                                      |
          +---------------------------+---------------------------+
          |                                                       |
+---------v----------+                                  +---------v----------+
| MV3 extension      |                                  | Tampermonkey       |
|--------------------|                                  |--------------------|
| settings-store-    |                                  | settings-store-    |
| chrome.js          |                                  | gm.js              |
| ext-bootstrap.js   |                                  | userscript-menu.js |
| popup UI           |                                  | userscript-        |
| manifest content   |                                  | bootstrap.js       |
| scripts            |                                  | dist/*.user.js     |
+--------------------+                                  +--------------------+
```

Core accepts dependencies; it does not know whether settings come from `chrome.storage` or GM storage:

```js
globalThis.ListLocatorCore.start({
  store,
  channel: "extension" | "userscript",
});
```

## File Plan

新增文件：

- `content/settings-schema.js`
  - Shared defaults and normalization.
  - No `chrome.*`, no `GM_*`, safe for extension popup and userscript.
- `content/settings-store-chrome.js`
  - Chrome storage backend.
  - Uses `chrome.storage.sync` for settings and `chrome.storage.local` for `lastHost`.
- `content/settings-store-gm.js`
  - Tampermonkey backend.
  - Uses `GM_getValue` / `GM_setValue` / `GM_addValueChangeListener`.
- `content/content-core.js`
  - Extracted from current `content/content.js`.
  - Owns native select binding, ARIA controller startup, host disable logic, `refreshAll()`, and lifecycle cleanup.
  - No `chrome.*` and no `GM_*`.
- `content/ext-bootstrap.js`
  - Extension-only entry.
  - Creates Chrome settings store and starts core.
- `content/userscript-menu.js`
  - Registers Tampermonkey menu commands and writes settings via the shared store API.
- `content/userscript-bootstrap.js`
  - Userscript-only entry.
  - Creates GM settings store, installs menu, starts core.
- `scripts/build-userscript.mjs`
  - Concatenates shared scripts plus GM bootstrap into `dist/chrome-list-locator.user.js`.
- `dist/chrome-list-locator.user.js`
  - Generated userscript artifact. Track in git for stable raw install URLs.

修改文件：

- `manifest.json`
  - Replace current `content/content.js` with `content/settings-schema.js`, `content/settings-store-chrome.js`, `content/content-core.js`, `content/ext-bootstrap.js`.
- `popup/popup.html`
  - Load `content/settings-schema.js` and `content/settings-store-chrome.js` before `popup/popup.js`.
- `popup/popup.js`
  - Replace direct `chrome.storage` calls with `ListLocatorSettingsStoreChrome.createChromeStore()`.
- `README.md`
  - Add Tampermonkey installation and build instructions.
- `test/demo.html`
  - No required functional change for v3, but README should explain testing both channels against the existing demo.

Extension content script order:

```json
[
  "content/pinyin-data.js",
  "content/fuzzy.js",
  "content/aria-listbox.js",
  "content/overlay.js",
  "content/settings-schema.js",
  "content/settings-store-chrome.js",
  "content/content-core.js",
  "content/ext-bootstrap.js"
]
```

Userscript concatenation order:

```text
metadata header
content/pinyin-data.js
content/fuzzy.js
content/aria-listbox.js
content/overlay.js
content/settings-schema.js
content/settings-store-gm.js
content/content-core.js
content/userscript-menu.js
content/userscript-bootstrap.js
```

## Storage Adapter

### Settings Schema

`content/settings-schema.js` owns defaults and normalization:

```js
(function (global) {
  "use strict";

  const DEFAULT_SETTINGS = {
    enabled: true,
    threshold: 10,
    disabledHosts: [],
  };

  function normalizeHosts(list) {
    return Array.isArray(list)
      ? list.filter((h) => typeof h === "string").map((h) => h.trim().toLowerCase()).filter(Boolean)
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
    return normalizeSettings({ ...current, ...partial });
  }

  global.ListLocatorSettingsSchema = {
    DEFAULT_SETTINGS,
    normalizeHosts,
    normalizeSettings,
    mergeSettings,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
```

### Store API

Both backends expose the same API:

```ts
type Settings = {
  enabled: boolean;
  threshold: number;
  disabledHosts: string[];
};

type SettingsChange = {
  settings: Settings;
  changedKeys: string[];
  source: "extension" | "userscript" | "local";
};

type SettingsStore = {
  get(): Promise<Settings>;
  set(partial: Partial<Settings>): Promise<Settings>;
  subscribe(fn: (change: SettingsChange) => void): () => void;
  getLastHost(): Promise<string>;
  setLastHost(host: string): Promise<void>;
};
```

Core only calls `store.get()`, `store.subscribe()`, and `store.setLastHost(host)`. Popup and userscript menu call `get()` and `set()`.

### Chrome Backend

`content/settings-store-chrome.js`:

```js
(function (global) {
  "use strict";

  const SYNC_KEYS = ["enabled", "threshold", "disabledHosts"];

  function createChromeStore(chromeApi) {
    const schema = global.ListLocatorSettingsSchema;
    const api = chromeApi || global.chrome;
    if (!api || !api.storage || !api.storage.sync) {
      throw new Error("chrome.storage is unavailable");
    }

    function get() {
      return new Promise((resolve) => {
        api.storage.sync.get(schema.DEFAULT_SETTINGS, (data) => {
          resolve(schema.normalizeSettings(data));
        });
      });
    }

    async function set(partial) {
      const current = await get();
      const next = schema.mergeSettings(current, partial);
      await new Promise((resolve) => api.storage.sync.set(next, resolve));
      return next;
    }

    function subscribe(fn) {
      const listener = async (changes, area) => {
        if (area !== "sync") return;
        const changedKeys = Object.keys(changes).filter((k) => SYNC_KEYS.indexOf(k) !== -1);
        if (!changedKeys.length) return;
        fn({ settings: await get(), changedKeys, source: "extension" });
      };
      api.storage.onChanged.addListener(listener);
      return () => api.storage.onChanged.removeListener(listener);
    }

    function getLastHost() {
      return new Promise((resolve) => {
        api.storage.local.get({ lastHost: "" }, (data) => {
          resolve(typeof data.lastHost === "string" ? data.lastHost.trim().toLowerCase() : "");
        });
      });
    }

    function setLastHost(host) {
      return new Promise((resolve) => api.storage.local.set({ lastHost: host || "" }, resolve));
    }

    return { get, set, subscribe, getLastHost, setLastHost };
  }

  global.ListLocatorSettingsStoreChrome = { createChromeStore };
})(typeof globalThis !== "undefined" ? globalThis : window);
```

### GM Backend

`content/settings-store-gm.js`:

```js
(function (global) {
  "use strict";

  const SETTINGS_KEY = "cll.settings.v1";
  const LAST_HOST_KEY = "cll.lastHost.v1";

  function createGmStore(gm) {
    const schema = global.ListLocatorSettingsSchema;
    const api = gm || {
      getValue: global.GM_getValue,
      setValue: global.GM_setValue,
      addValueChangeListener: global.GM_addValueChangeListener,
    };

    const listeners = new Set();

    async function get() {
      const raw = await api.getValue(SETTINGS_KEY, schema.DEFAULT_SETTINGS);
      return schema.normalizeSettings(raw);
    }

    async function set(partial) {
      const current = await get();
      const next = schema.mergeSettings(current, partial);
      await api.setValue(SETTINGS_KEY, next);
      emit(next, Object.keys(partial || {}), "local");
      return next;
    }

    function emit(settings, changedKeys, source) {
      for (const fn of Array.from(listeners)) {
        try {
          fn({ settings, changedKeys, source });
        } catch (_) {}
      }
    }

    function subscribe(fn) {
      listeners.add(fn);
      let id = null;
      if (typeof api.addValueChangeListener === "function") {
        id = api.addValueChangeListener(SETTINGS_KEY, (_name, _oldValue, newValue, remote) => {
          emit(schema.normalizeSettings(newValue), ["enabled", "threshold", "disabledHosts"], remote ? "userscript" : "local");
        });
      }
      return () => {
        listeners.delete(fn);
        if (id != null && typeof global.GM_removeValueChangeListener === "function") {
          global.GM_removeValueChangeListener(id);
        }
      };
    }

    async function getLastHost() {
      const raw = await api.getValue(LAST_HOST_KEY, "");
      return typeof raw === "string" ? raw : "";
    }

    async function setLastHost(host) {
      await api.setValue(LAST_HOST_KEY, host || "");
    }

    return { get, set, subscribe, getLastHost, setLastHost };
  }

  global.ListLocatorSettingsStoreGm = { createGmStore };
})(typeof globalThis !== "undefined" ? globalThis : window);
```

GM `set()` must emit locally after `GM_setValue`; some managers only fire value-change listeners for other tabs, and core needs immediate `refreshAll()`.

### Runtime Detection vs Build-Time Injection

Conclusion: use build-time channel selection for storage backend and bootstrap, with small capability checks inside each backend.

Reasons:

- The userscript artifact must not contain `chrome.*` references. This avoids ReferenceError surprises under userscript sandboxes and gives a simple build invariant.
- Extension code should keep using the native `chrome.storage` API directly through the Chrome backend; no GM symbols appear in extension content scripts.
- Core remains testable because `content-core.js` receives a store object and never probes globals.
- Runtime auto-detection in one shared backend would reduce file count but would ship both channel dependencies everywhere, violating the userscript no-`chrome.*` goal.

The build script should fail if the final userscript contains `chrome.`:

```js
if (/\bchrome\s*\./.test(output)) {
  throw new Error("userscript output must not contain chrome.* references");
}
```

## Content Core Split

Current `content/content.js` mixes settings storage, host publishing, boot, and native select enhancement. Split it into pure core plus channel bootstrap.

`content/content-core.js` responsibilities:

- Own constants: `ENHANCED_ATTR`, `BOUND_FLAG`.
- Own native select helpers: `isEligibleSelect`, `flattenOptions`, `setSelectValue`, `openForSelect`, `bindSelect`, `unbindSelect`.
- Own DOM walk and MutationObserver.
- Own `settings` state loaded from injected store.
- Own `isHostDisabled()`, `isGloballyActive()`, `refreshAll()`.
- Start `ListLocatorAriaListbox.init({ getSettings, isGloballyActive, getThreshold })`.
- Publish current host through `store.setLastHost(hostname())`.
- Expose a small control object for menus/tests.

Core API:

```js
global.ListLocatorCore = {
  async start({ store, channel }) {
    const app = new ContentCoreApp(store, channel);
    await app.start();
    return app;
  },
};
```

`ContentCoreApp` function-level shape:

```js
class ContentCoreApp {
  constructor(store, channel) {
    this.store = store;
    this.channel = channel;
    this.settings = DEFAULT_SETTINGS;
    this.overlay = null;
    this.ariaListboxController = null;
    this.unsubscribe = null;
    this.started = false;
  }

  async start() {
    if (!claimInstallGuard(this.channel)) return this;
    this.settings = await this.store.get();
    await this.store.setLastHost(hostname());
    this.scanRoot(document);
    this.selectObserver = observe(document.documentElement || document);
    this.ariaListboxController = startAriaController();
    this.unsubscribe = this.store.subscribe(({ settings }) => {
      this.settings = settings;
      this.refreshAll();
    });
    this.installPeriodicScan();
    this.installPagehideCleanup();
    this.started = true;
    return this;
  }

  refreshAll() {
    if (this.overlay && this.overlay.isOpen && !this.isGloballyActive()) {
      this.overlay.close({ silent: true });
    }
    this.scanRoot(document);
    if (this.ariaListboxController) this.ariaListboxController.refreshSettings();
  }

  destroy() {
    if (this.unsubscribe) this.unsubscribe();
    if (this.overlay) this.overlay.destroy();
    if (this.ariaListboxController?.destroyActiveSessions) {
      this.ariaListboxController.destroyActiveSessions();
    }
  }
}
```

### Duplicate Install Guard

The current `globalThis.__chromeListLocatorInstalled` only protects one JS world. Extension isolated world and userscript sandbox may not share globals, so v3 should add a DOM-level guard:

```js
function claimInstallGuard(channel) {
  const root = document.documentElement;
  const existing = root.getAttribute("data-cll-runtime");
  if (existing) return false;
  root.setAttribute("data-cll-runtime", channel);
  return true;
}
```

Docs should still tell users not to run extension and userscript on the same browser profile. First runtime wins if both are installed.

### Extension Bootstrap

`content/ext-bootstrap.js`:

```js
(async function (global) {
  "use strict";
  if (global.__chromeListLocatorBootstrapStarted) return;
  global.__chromeListLocatorBootstrapStarted = true;
  const store = global.ListLocatorSettingsStoreChrome.createChromeStore(global.chrome);
  await global.ListLocatorCore.start({ store, channel: "extension" });
})(typeof globalThis !== "undefined" ? globalThis : window);
```

### Userscript Bootstrap

`content/userscript-bootstrap.js`:

```js
(async function (global) {
  "use strict";
  if (global.__chromeListLocatorBootstrapStarted) return;
  global.__chromeListLocatorBootstrapStarted = true;
  const store = global.ListLocatorSettingsStoreGm.createGmStore();
  const app = await global.ListLocatorCore.start({ store, channel: "userscript" });
  if (global.ListLocatorUserscriptMenu) {
    global.ListLocatorUserscriptMenu.install({ store, app });
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
```

## Userscript Settings UI

Popup is unavailable in Tampermonkey, so settings use `GM_registerMenuCommand`.

Conclusion for threshold setting: use `prompt()` in v3. It is low-cost, avoids injecting a second settings panel into arbitrary pages, and the only editable value is numeric. A custom in-page settings panel can be a later enhancement if settings grow.

Menu command set:

| Command | Behavior |
| --- | --- |
| `Chrome List Locator: Disable globally` / `Enable globally` | Toggle `settings.enabled`. |
| `Disable on this site: <host>` / `Enable on this site: <host>` | Add/remove `location.hostname` in `disabledHosts`. |
| `Set option threshold...` | `prompt()` current threshold, clamp to `1..9999`, save. |
| `Show current settings` | `alert()` channel, enabled state, threshold, current host disabled state. Useful because no popup exists. |

Menu install shape:

```js
function install({ store, app }) {
  let commandIds = [];

  async function register() {
    unregisterOldCommands();
    const settings = await store.get();
    const host = hostname();
    const disabled = settings.disabledHosts.includes(host);

    commandIds.push(GM_registerMenuCommand(
      settings.enabled ? "Chrome List Locator: Disable globally" : "Chrome List Locator: Enable globally",
      async () => store.set({ enabled: !settings.enabled })
    ));

    commandIds.push(GM_registerMenuCommand(
      disabled ? `Enable on this site: ${host}` : `Disable on this site: ${host}`,
      async () => toggleHost(store, host, !disabled)
    ));

    commandIds.push(GM_registerMenuCommand("Set option threshold...", async () => {
      const input = prompt("Minimum options before enhancement", String(settings.threshold));
      if (input == null) return;
      const n = Math.max(1, Math.min(9999, parseInt(input, 10) || 10));
      await store.set({ threshold: n });
    }));

    commandIds.push(GM_registerMenuCommand("Show current settings", () => {
      alert(formatSettings(settings, host));
    }));
  }

  store.subscribe(() => {
    if (app && app.refreshAll) app.refreshAll();
    register();
  });

  register();
}
```

`GM_unregisterMenuCommand` is not universally required, but if available use it to update labels after changes. If unavailable, register static `Toggle ...` labels instead of accumulating duplicate commands.

Settings changes trigger `refreshAll()` through the store subscription. `store.set()` also emits locally so the current page updates immediately.

## Build Script

`scripts/build-userscript.mjs`:

Responsibilities:

1. Read `manifest.json`.
2. Use `manifest.version` as the single source for userscript `@version`.
3. Read source files in fixed order.
4. Emit metadata header.
5. Concatenate files with section comments.
6. Validate forbidden references and output path.
7. Write `dist/chrome-list-locator.user.js`.

Metadata header:

```js
// ==UserScript==
// @name         Chrome List Locator
// @namespace    https://github.com/<owner>/chrome-list-locator
// @version      <manifest.version>
// @description  Searchable fuzzy/pinyin matching for long native select and ARIA listbox dropdowns.
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @grant        GM_removeValueChangeListener
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @run-at       document-idle
// @updateURL    https://example.invalid/chrome-list-locator.user.js
// @downloadURL  https://example.invalid/chrome-list-locator.user.js
// ==/UserScript==
```

Notes:

- Do not add `@noframes`; iframe support should match extension `all_frames: true`.
- `@match *://*/*` does not cover local `file://` demo pages. For local manual testing, either use a local static server or temporarily add `// @match file:///*`.
- `@updateURL` and `@downloadURL` are placeholders until a canonical raw URL or release asset exists.
- No `unsafeWindow` grant; core does not need page JS globals.

Build pseudocode:

```js
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const files = [
  "content/pinyin-data.js",
  "content/fuzzy.js",
  "content/aria-listbox.js",
  "content/overlay.js",
  "content/settings-schema.js",
  "content/settings-store-gm.js",
  "content/content-core.js",
  "content/userscript-menu.js",
  "content/userscript-bootstrap.js",
];

const body = [];
for (const file of files) {
  body.push(`\n/* ---- ${file} ---- */\n`);
  body.push(await readFile(file, "utf8"));
}

const output = metadata(manifest.version) + body.join("\n");

if (/\bchrome\s*\./.test(output)) throw new Error("userscript contains chrome.*");
if (!/GM_getValue/.test(output)) throw new Error("GM backend missing");

await mkdir("dist", { recursive: true });
await writeFile("dist/chrome-list-locator.user.js", output);
```

### Dist Tracking Decision

Conclusion: track `dist/chrome-list-locator.user.js` in git.

Reasoning:

- Tampermonkey users expect a direct installable `.user.js` URL without cloning and running a build.
- Greasy Fork / raw GitHub / release links all benefit from a stable path.
- The project currently has no package manager or build step; checking in the generated artifact keeps distribution simple.
- To control drift, add a CI or manual release check later: run `node scripts/build-userscript.mjs` and fail if `git diff --exit-code dist/chrome-list-locator.user.js` changes.

Do not track transient build logs or minified variants. The generated userscript should be readable and source-mapped by section comments.

## Runtime Differences and Defenses

| Difference | Impact | Defense |
| --- | --- | --- |
| Extension content scripts run in Chrome isolated world; Tampermonkey with `@grant` runs in a userscript sandbox | JS globals are not shared with the page, and extension/userscript globals are not shared with each other | Use DOM APIs only; no `unsafeWindow`; add DOM-level duplicate guard |
| `chrome.storage` unavailable in userscript | Current `content/content.js` would fail | Build userscript with GM backend only; no `chrome.*` references in output |
| Popup unavailable in userscript | Users need settings UI | GM menu commands for global toggle, site toggle, threshold prompt, status |
| CSP on target pages | Could block injected inline scripts in page context | No page-context script injection; userscript manager/content script execution is not page inline script |
| `@match *://*/*` excludes file URLs | Demo via file may not run userscript | Recommend local static server or temporary `@match file:///*` for manual testing |
| Iframes | Extension uses `all_frames: true`; userscript must match | Do not set `@noframes` |
| Co-installed extension and userscript | Both may run due separate JS worlds | DOM-level install marker; document that only one channel should be enabled |
| Synthetic option click events in userscript sandbox | Same `isTrusted=false` limitation as extension | Keep existing event-sequence strategy; no extra page-state writes |

Chrome developer mode docs:

- Extension path still requires `chrome://extensions`, Developer mode, Load unpacked.
- Userscript path requires installing Tampermonkey, then installing `dist/chrome-list-locator.user.js`; no Chrome Developer mode is needed.
- For file URL testing, both extension and Tampermonkey need explicit file access or a local server.

## Testing Plan

Manual userscript verification:

1. Build: `node scripts/build-userscript.mjs`.
2. Confirm `dist/chrome-list-locator.user.js` exists and contains the metadata header.
3. Confirm no Chrome references: `rg "chrome\\." dist/chrome-list-locator.user.js` should return no matches.
4. Disable the unpacked extension to avoid duplicate runtime.
5. Install the userscript in Tampermonkey from the generated file.
6. Open `test/demo.html` through a local static server.
7. Verify native select overlay opens, filters English, filters pinyin Chinese, selects with click and Enter.
8. Verify ARIA listbox HUD opens, filters, selects, and cleans up after close.
9. Use Tampermonkey menu:
   - Disable globally: existing enhanced lists close or stop enhancing after refresh.
   - Enable globally: enhancement returns.
   - Disable current site: enhancement stops on current host.
   - Set threshold: raising threshold above list length prevents enhancement.
10. Re-enable the extension and disable/remove userscript; verify extension behavior and popup still work.

Extension regression:

1. Load unpacked extension.
2. Open popup and toggle global/site/threshold settings.
3. Confirm content pages receive storage changes and call `refreshAll()`.
4. Confirm `lastHost` still appears in popup after visiting a page.
5. Run current demo cases for v1 select, v2 ARIA listbox, and v2.1 pinyin.

## README Additions

Add a Tampermonkey section:

- Install Tampermonkey from the browser extension store.
- Use the checked-in `dist/chrome-list-locator.user.js` or build locally with `node scripts/build-userscript.mjs`.
- Install the `.user.js` file in Tampermonkey.
- Keep either the Chrome extension or the userscript enabled, not both.
- Userscript settings live in Tampermonkey menu commands, not the extension popup.
- For local demo testing, use a local static server because default userscript metadata matches `*://*/*`.

Add maintainer notes:

- `manifest.json` version is the single source for userscript `@version`.
- Rebuild `dist/chrome-list-locator.user.js` before release.
- If metadata update/download URLs are changed, update build script constants.

## Risk List

| Risk | Probability | Impact | Mitigation |
| --- | --- | --- | --- |
| Core accidentally imports channel-specific API | Medium | High | Core accepts injected store; build script scans userscript for `chrome.*`; code review rule: no `chrome`/`GM` in `content-core.js` |
| Generated dist drifts from source | Medium | Medium | Track dist and add release checklist or CI diff check |
| GM menu labels duplicate after settings changes | Medium | Low | Use `GM_unregisterMenuCommand` when available; otherwise use static toggle labels |
| Co-installed extension/userscript double-enhances page | Medium | Medium | DOM-level runtime marker plus README warning |
| Userscript storage listener does not fire in current tab | Medium | Medium | GM backend emits local subscriber notifications after every `set()` |
| Userscript iframe behavior differs by manager/browser | Low-Medium | Medium | No `@noframes`; document supported Tampermonkey path; test iframe demo manually |
| Raw install URL unavailable | Medium | Low | Track `dist/` now; replace placeholder URLs during release |
| Popup and userscript menu normalization diverge | Low | Medium | Shared `settings-schema.js` used by popup, Chrome backend, GM backend |

## Implementation Order

1. Add `settings-schema.js`, `settings-store-chrome.js`, and `settings-store-gm.js`.
2. Split current `content/content.js` into `content-core.js` and `ext-bootstrap.js`.
3. Update `manifest.json` content script list.
4. Update popup to use Chrome settings store.
5. Add userscript menu and bootstrap.
6. Add build script and generated `dist/chrome-list-locator.user.js`.
7. Update README.
8. Run extension regression and userscript manual tests.
