# Chrome List Locator

给网页里的超长下拉框（国家列表、城市选择等）加上可搜索的过滤面板，用关键词快速定位选项。

---

## 中文

### 痛点

原生长下拉只能滚动、肉眼扫几百行，找一个国名或城市费时又容易看花眼。本扩展在保持页面原有组件行为的前提下，叠一层轻量搜索，让选择变成「输入 → 过滤 → 确认」。

### 功能

- 支持原生 `<select>`，以及常见 ARIA listbox（如 Google 等站点的自定义下拉）
- 模糊匹配，并支持中文拼音：全拼 `deguo`、首字母 `dg`、多音字如 `zq` → 重庆
- 纯键盘流：输入过滤、↑↓ 高亮、Enter 选中、Esc 关闭
- 明暗色自适应磨砂玻璃 UI；选项数未达阈值的短列表保持原生，不打扰
- 零数据收集、运行时零网络请求、无第三方运行时依赖

### 安装

**Tampermonkey（用户脚本）**

1. 安装 [Tampermonkey](https://www.tampermonkey.net/)
2. 用 GitHub raw 直装：  
   https://raw.githubusercontent.com/gdyan2022/chrome-list-locator/main/dist/chrome-list-locator.user.js  
   或从 [Greasy Fork](https://greasyfork.org/zh-CN/scripts/586426-chrome-list-locator) 安装（推荐，自动更新）
3. Chrome 用户需在扩展详情中开启 **「允许用户脚本」**（Allow User Scripts）

**Chrome 扩展（未打包）**

1. `git clone https://github.com/gdyan2022/chrome-list-locator.git`
2. 打开 `chrome://extensions`，开启开发者模式
3. 「加载已解压的扩展程序」并选择本仓库根目录

请勿在同一浏览器配置下同时启用扩展与用户脚本。

### 已知限制

- 虚拟滚动列表（仅渲染可见行）不增强——无法搜索未进 DOM 的选项
- closed shadow DOM 内的组件无法检测
- 已自带输入搜索的 autocomplete 下拉不介入（避免抢键盘）
- 多选 listbox 不在当前范围

### Development

构建用户脚本：`node scripts/build-userscript.mjs`（`--check` 校验 dist 无漂移）。发布时请 bump `manifest.json` 的 `version`。设计与实现说明见 `docs/design/`。本项目以 MIT 许可发布。

---

## English

Adds a searchable filter panel to long webpage dropdowns (country lists, city pickers, and the like) so you can jump to an option with a few keystrokes.

### The problem

Native long selects force you to scroll and hunt by eye through hundreds of rows. This project keeps the host page’s own controls, and layers on a light search so choosing becomes type → filter → confirm.

### Features

- Works with native `<select>` and common ARIA listboxes (including custom dropdowns on sites like Google)
- Fuzzy match plus Chinese pinyin: full spellings (`deguo`), initials (`dg`), polyphones such as `zq` → 重庆
- Keyboard-first: type to filter, ↑↓ to highlight, Enter to select, Esc to dismiss
- Adaptive light/dark frosted UI; short lists under the option threshold stay native
- No data collection, no runtime network calls, no third-party runtime dependencies

### Install

**Tampermonkey (userscript)**

1. Install [Tampermonkey](https://www.tampermonkey.net/)
2. Install from GitHub raw:  
   https://raw.githubusercontent.com/gdyan2022/chrome-list-locator/main/dist/chrome-list-locator.user.js  
   or install from [Greasy Fork](https://greasyfork.org/en/scripts/586426-chrome-list-locator) (recommended, auto-updates)
3. On Chrome, enable **Allow User Scripts** on the Tampermonkey extension details page

**Chrome extension (unpacked)**

1. `git clone https://github.com/gdyan2022/chrome-list-locator.git`
2. Open `chrome://extensions` and turn on Developer mode
3. Load unpacked and select this repository root

Do not run the extension and the userscript on the same browser profile at once.

### Known limitations

- Virtualized lists (only visible rows rendered) are not enhanced—off-DOM data cannot be searched
- Components inside closed shadow roots are not detectable
- Autocomplete dropdowns that already own typing are left alone (by design)
- Multiselect listboxes are out of scope for now

### Development

Build the userscript with `node scripts/build-userscript.mjs` (`--check` verifies dist has not drifted). Bump `manifest.json` `version` when releasing. Design notes live under `docs/design/`. Released under the MIT License.
