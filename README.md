# Chrome List Locator

Searchable fuzzy matching for long dropdowns: native `<select>` (v1) and non-editable ARIA combobox/listbox widgets (v2).

## Features (v1) — native `<select>`

- **Native `<select>` only** (single-select). Custom widgets that are not ARIA listboxes and `multiple` selects are not enhanced by this path.
- **Threshold**: only enhances lists with at least *N* options (default **10**, configurable). Short lists keep native behavior.
- **Fuzzy filter**: lightweight subsequence + prefix/continuous-run scoring. Works with general Unicode text (no pinyin dependency).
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

## Install (Load unpacked)

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked**
4. Select this repository folder (the one that contains `manifest.json`)
5. Open `test/demo.html` via a local static server, **or** via **file://** after enabling **Allow access to file URLs** on the extension’s details page
6. Try the long country **`<select>`** (`ger` → Germany) and the **v2 portal ARIA** combobox (A1)

> Tip: after code changes, click the refresh icon on the extension card, then reload the test page.

## Manual test checklist (`test/demo.html`)

### v1

1. **Long countries**: click select → type `ger` → **Germany** → `Enter` → log shows value + `change`/`input`; `data-cll-enhanced="1"`.
2. **Optgroups**: groups appear as labels; disabled Chicago and disabled Oceania group are skipped.
3. **Dynamic**: “Insert dynamic select” → enhanced without reload.
4. **Short colors**: native only (under threshold).
5. **Popup**: global off / site disable stops enhancement.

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
  fuzzy.js         # shared fuzzy score + filter
  aria-listbox.js  # v2 ARIA listbox enhancer
  overlay.js       # v1 Shadow DOM select panel
  content.js       # settings, v1 select, boots v2 controller
popup/
  popup.html
  popup.css
  popup.js
test/
  demo.html
docs/design/
  v2-aria-listbox.md
icons/
README.md
```

No build step — pure vanilla JS, load unpacked as-is.

## Known limitations

### v1

- **`multiple`** selects and `size > 1` listboxes are not enhanced.
- **Native picker race**: enhancement intercepts `mousedown` / open keys; some OS/browser accessibility paths may still surface the native UI.
- **Closed shadow DOM** cannot be inspected; only **open** shadow roots are walked.
- **Cross-origin iframes**: restricted frames may not receive content scripts.
- **Site toggle** uses the last hostname reported by a content script (`lastHost`).
- **Fuzzy match** is character-subsequence based, not linguistic (no pinyin / IME segmentation).

### v2 (ARIA) — intentional retreat

- **Virtualized lists** (`aria-setsize` / `aria-posinset` indicating off-screen total larger than rendered options, or high childList churn) are **not** enhanced — off-screen data cannot be searched.
- **Editable / autocomplete comboboxes** (`input`/`textarea`/`contenteditable`, or `aria-autocomplete` other than `none`) are **not** enhanced — they already own the keyboard.
- **Multiselect** listboxes (`aria-multiselectable="true"`) are **not** enhanced.
- **Non-listbox popups** (`menu`, `tree`, `grid`, `dialog`, …) are ignored.
- **No unique trigger association** (no controls/owns/focus/recent trigger) → no intervention.
- **Closed shadow roots** are invisible to the extension.
- **Synthetic click sequence** on Enter is not `isTrusted`; if a framework ignores it, click the filtered option with the mouse (preferred path).
- Does **not** search data that was never rendered into the DOM.

## License

MIT
