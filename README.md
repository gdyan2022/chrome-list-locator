# Chrome List Locator

Searchable fuzzy-match panel for long native `<select>` dropdowns. When a page has a large single-select list (countries, codes, etc.), open a filterable overlay instead of scrolling the native picker.

## Features (v1)

- **Native `<select>` only** (single-select). Custom widgets (react-select, etc.) and `multiple` selects are not enhanced.
- **Threshold**: only enhances lists with at least *N* options (default **10**, configurable). Short lists keep native behavior.
- **Fuzzy filter**: lightweight subsequence + prefix/continuous-run scoring. Works with general Unicode text (no pinyin dependency).
- **Keyboard**: `↑` / `↓` move highlight, `Enter` selects, `Esc` closes.
- **`<optgroup>`** labels shown as group headers; **disabled** options skipped.
- **Framework-friendly value sync**: sets value via `HTMLSelectElement.prototype` value setter, then dispatches bubbling `input` and `change` events (React-controlled compatible).
- **Shadow DOM** panel styles (no host-page CSS leakage).
- **Dynamic DOM**: `MutationObserver` + light rescans; best-effort open shadow roots.
- **Popup settings**: global on/off, disable current site (by hostname), option threshold.

## Install (Load unpacked)

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select this repository folder (the one that contains `manifest.json`)
5. Open `test/demo.html` via a local static server, **or** via **file://** after enabling **Allow access to file URLs** on the extension’s details page
6. Try the long country list: type `ger` → select **Germany** → confirm value/`change`

> Tip: after code changes, click the refresh icon on the extension card, then reload the test page.

## Manual test checklist (`test/demo.html`)

1. **Long countries**: click select → type `ger` → **Germany** ranks highly → `Enter` → log shows `value: "Germany"` and `change`/`input` events; `data-cll-enhanced="1"`.
2. **Optgroups**: groups appear as labels; disabled “Chicago” is not listed.
3. **Dynamic**: “Insert dynamic select” → new long select is enhanced without reload.
4. **Short colors**: native dropdown only (no `data-cll-enhanced` when under threshold).
5. **Popup**: turn off global switch or “Disable on this site” → long select returns to native; re-enable restores overlay.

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
  fuzzy.js      # fuzzy score + filter
  overlay.js    # Shadow DOM panel UI
  content.js    # detection, observers, value sync
popup/
  popup.html
  popup.css
  popup.js
test/
  demo.html
icons/
README.md
```

No build step — pure vanilla JS, load unpacked as-is.

## Known limitations

- **Custom dropdowns** (div/listbox widgets, react-select, Element UI, etc.) are out of scope.
- **`multiple`** selects and `size > 1` listboxes are not enhanced.
- **Closed shadow DOM** cannot be inspected; only **open** shadow roots are walked.
- **Native picker race**: enhancement intercepts `mousedown` / open keys; some OS/browser accessibility paths may still surface the native UI.
- **Cross-origin iframes**: content scripts run in all frames where Chrome injects them; restricted frames (e.g. some sandboxed iframes) may be skipped by the browser.
- **Site toggle** uses the last hostname reported by a content script (`lastHost`). Open/focus the target page once before using the popup toggle.
- **Fuzzy match** is character-subsequence based, not linguistic (no pinyin / IME segmentation).

## License

MIT
