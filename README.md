# Chrome List Locator

Searchable fuzzy matching for long dropdowns: native `<select>` (v1), non-editable ARIA combobox/listbox widgets (v2), **Chinese pinyin** (v2.1), and **dual distribution** as a Chrome MV3 extension or a Tampermonkey userscript (v3).

## Features (v1) — native `<select>`

- **Native `<select>` only** (single-select). Custom widgets that are not ARIA listboxes and `multiple` selects are not enhanced by this path.
- **Threshold**: only enhances lists with at least *N* options (default **10**, configurable). Short lists keep native behavior.
- **Fuzzy filter**: lightweight subsequence + prefix/continuous-run scoring. Works with general Unicode text.
- **Keyboard**: `↑` / `↓` move highlight, `Enter` selects, `Esc` closes.
- **`<optgroup>`** labels shown as group headers; **disabled** options (and disabled optgroups) skipped.
- **Framework-friendly value sync**: sets value via `HTMLSelectElement.prototype` value setter, then dispatches bubbling `input` and `change` events (React-controlled compatible).
- **Shadow DOM** panel styles (no host-page CSS leakage).
- **Dynamic DOM**: `MutationObserver` + light rescans; best-effort open shadow roots.
- **Popup settings**: global on/off, disable current site (by hostname), option threshold.

## Features (v2) — ARIA combobox / listbox

- Enhances **non-editable** `[role="combobox"]` + open `[role="listbox"]` with fully rendered `[role="option"]` (Material/MUI/Ant Design-style select, not autocomplete).
- **Search HUD** (independent Shadow DOM, `pointer-events: none`) shows the filter query; **focus stays on the original component**.
- **Filters original option DOM** with `display: none !important` (inline style saved/restored). Does not clone options or write framework state.
- **Keyboard**: type to filter while the list is open; with a non-empty query, arrows move highlight and `Enter` dispatches a pointer/mouse/click sequence on the active option. **`Escape` is never intercepted** (component closes the popup; session tears down and restores styles).
- **Trigger association** via `aria-controls` / `aria-owns`, focus path, or recent trigger action (1500ms window).
- **Retreat (do not enhance)** when unsafe: see limitations below.

## Features (v2.1) — Chinese pinyin

- Latin queries such as `deguo` / `dg` match Chinese labels (`德国`); full pinyin and **initials** both work.
- Polyphones: `重庆` matches `chongqing` / `zq` / `cq`; `长沙` → `changsha` / `cs`; `厦门` → `xiamen` / `xm` / `sm`.
- **Original-text match still wins** over pinyin (Latin-only scoring path is unchanged for non-CJK labels).
- Offline static table (`content/pinyin-data.js`, ~8105 通用规范汉字), zero network at runtime.
- Optional warm cache via `ListLocatorFuzzy.preparePinyin` on open/session (also lazy-builds on first query).

### Regenerating pinyin data

```bash
node scripts/generate-pinyin-data.mjs --coverage=8105 --source=mozillazg
```

### Pinyin data attribution

- **Source**: [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data) (MIT License)
- Packaged subset: 8105-character coverage (`kMandarin_8105.txt`) + merged readings from `pinyin.txt`
- See the header of `content/pinyin-data.js` for source commit hash, generation date, and MIT license summary

## Install — Chrome extension (Load unpacked)

Chrome **Developer mode** is required for unpacked extensions:

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select this repository folder (the one that contains `manifest.json`)
5. Open `test/demo.html` via a local static server, **or** via **file://** after enabling **Allow access to file URLs** on the extension’s details page
6. Try English (`ger` → Germany), Chinese pinyin (`deguo` → 德国), and v2 ARIA demos

> Tip: after code changes, click the refresh icon on the extension card, then reload the test page.

## Install — Tampermonkey userscript

Chrome **Developer mode is not required** for the userscript path (only Tampermonkey itself).

1. Install [Tampermonkey](https://www.tampermonkey.net/) from your browser’s extension store.
2. Install the checked-in artifact [`dist/chrome-list-locator.user.js`](dist/chrome-list-locator.user.js) (open the file / raw URL in the browser, or use Tampermonkey → Create new script → paste).
3. Or build locally: `node scripts/build-userscript.mjs`
4. **Do not run the Chrome extension and the userscript on the same profile at once** — first runtime wins via a DOM marker (`data-cll-runtime`), but only one channel should be enabled.
5. Settings for the userscript live in the **Tampermonkey menu** (global toggle, disable this site, set threshold, show settings) — not the extension popup.
6. Test against `test/demo.html` using a **local static server** (default metadata is `@match *://*/*`).

### file:// testing for userscripts

Default `@match *://*/*` does **not** cover `file://` pages. For local file demos either:

- serve the demo over `http://localhost`, **or**
- temporarily add `// @match file:///*` to the userscript metadata (and allow Tampermonkey access to file URLs if the browser asks).

### Build / release notes (maintainers)

```bash
node scripts/build-userscript.mjs          # write dist/
node scripts/build-userscript.mjs --check  # fail if dist drifts from sources
```

- `manifest.json` `version` is the single source for userscript `@version`.
- Rebuild and commit `dist/chrome-list-locator.user.js` before release.
- Placeholder `@updateURL` / `@downloadURL` live in `scripts/build-userscript.mjs` until a canonical raw URL exists.

## Manual test checklist (`test/demo.html`)

### v1

1. **Long countries**: click select → type `ger` → **Germany** → `Enter` → log shows value + `change`/`input`; `data-cll-enhanced="1"`.
2. **Optgroups**: groups appear as labels; disabled Chicago and disabled Oceania group are skipped.
3. **Dynamic**: “Insert dynamic select” → enhanced without reload.
4. **Short colors**: native only (under threshold).
5. **Popup**: global off / site disable stops enhancement.
6. **Chinese pinyin select**: `deguo`/`dg` → 德国; `chongqing`/`zq` → 重庆; `cs` → 长沙; `xm`/`sm` → 厦门.

### v2 ARIA

1. **A1 Portal**: open → type `ger` → click Germany → trigger text updates, list closes, HUD gone.
2. **A2 Keyboard**: open A1 → type `tai` → Arrow/Enter → log shows a `click` in the event sequence.
3. **A3 aria-owns**: portal still enhanced.
4. **A4 Inline**: descendant listbox enhanced via focus path / controls.
5. **A5 Short**: no HUD, no `data-cll-aria-enhanced`.
6. **A6 Input autocomplete**: typing works natively; no HUD.
7. **A7 Multiselect**: not enhanced.
8. **A8 Virtual (`aria-setsize`)**: not enhanced.
9. **A9 Re-render**: rebuilds listbox DOM; filter/HUD recover; close leaves no residual styles.
10. **A10 Disabled options**: `aria-disabled` options excluded from match/Enter.
11. **A11 Chinese pinyin ARIA**: type `deguo` / `dg` / `zq` without focusing an extension input; HUD shows query; options filter.

## Settings storage

| Key | Area | Meaning |
|-----|------|---------|
| `enabled` | `sync` | Global on/off (default `true`) |
| `threshold` | `sync` | Min option count to enhance (default `10`) |
| `disabledHosts` | `sync` | Hostname list where enhancement is off |
| `lastHost` | `local` | Last page hostname seen by a content script (for popup “this site”) |

Permissions: **`storage` only** (Manifest V3).

## Project layout

```
manifest.json
content/
  pinyin-data.js            # generated 8105-char pinyin table
  fuzzy.js                  # fuzzy + pinyin scoring
  aria-listbox.js           # ARIA listbox enhancer
  overlay.js                # native select Shadow DOM panel
  settings-schema.js        # shared defaults / normalize
  settings-store-chrome.js  # chrome.storage backend
  settings-store-gm.js      # GM_* backend (userscript)
  content-core.js           # channel-agnostic runtime
  ext-bootstrap.js          # extension entry
  userscript-menu.js        # TM menu commands
  userscript-bootstrap.js   # userscript entry
scripts/
  generate-pinyin-data.mjs
  build-userscript.mjs
dist/
  chrome-list-locator.user.js   # generated userscript (tracked)
popup/
  popup.html
  popup.css
  popup.js
test/
  demo.html
docs/design/
  …
icons/
README.md
```

No build step is required to load the **extension** unpacked. The **userscript** is prebuilt in `dist/`; rebuild with `node scripts/build-userscript.mjs` after core changes.

## Known limitations

### v1

- **`multiple`** selects and `size > 1` listboxes are not enhanced.
- **Native picker race**: enhancement intercepts `mousedown` / open keys; some OS/browser accessibility paths may still surface the native UI.
- **Closed shadow DOM** cannot be inspected; only **open** shadow roots are walked.
- **Cross-origin iframes**: restricted frames may not receive content scripts.
- **Site toggle** uses the last hostname reported by a content script (`lastHost`).
- **Fuzzy match** is character-subsequence based, not linguistic beyond optional pinyin.

### v2 (ARIA) — intentional retreat

- **Virtualized lists** (`aria-setsize` / `aria-posinset` indicating off-screen total larger than rendered options, or high childList churn) are **not** enhanced.
- **Editable / autocomplete comboboxes** (`input`/`textarea`/`contenteditable`, or `aria-autocomplete` other than `none`) are **not** enhanced.
- **Multiselect** listboxes (`aria-multiselectable="true"`) are **not** enhanced.
- **Non-listbox popups** (`menu`, `tree`, `grid`, `dialog`, …) are ignored.
- **No unique trigger association** → no intervention.
- **Closed shadow roots** are invisible to the extension.
- **Synthetic click sequence** on Enter is not `isTrusted`; prefer mouse click on filtered options if a framework ignores synthetic events.

### v2.1 (pinyin)

- Not a full IME: queries are **Latin letters** (full pinyin / initials), not composed Chinese input.
- Coverage is **8105** common characters, not full Unihan.
- Polyphones use “any reading matches” with light variant penalties (no NLP disambiguation).
- `ü` is stored as `v`; `u` is accepted as a lower-scoring alias for those syllables.

## License

MIT (extension code). Pinyin table redistributes a compressed subset of [mozillazg/pinyin-data](https://github.com/mozillazg/pinyin-data) under the MIT License — see `content/pinyin-data.js` header.
