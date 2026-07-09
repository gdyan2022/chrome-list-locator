# Chrome List Locator v2 ARIA Listbox Design

## 目标

v2 在保留 v1 原生 `select` 增强的前提下，通用支持非可编辑的 ARIA combobox/listbox 下拉：

- 触发器形态：`[role="combobox"][aria-haspopup="listbox"]`，常见于 Material / MUI / Ant Design 等组件。
- 弹层形态：打开后出现 `[role="listbox"]`，包含全量渲染的 `[role="option"]`。
- 选中方式：不直接改框架状态，不写组件私有字段，只对真实 option DOM 派发用户操作事件序列，让组件自己的 handler 完成选中和关闭。
- 退让优先：检测到输入型 combobox、多选、虚拟滚动、非 listbox 菜单/tree/grid、低置信关联时不介入。

非目标：逐站点适配、支持虚拟滚动列表的离屏数据搜索、支持自带输入框的 autocomplete/search combobox。

## 架构与模块划分

建议保持 v1 `select` 路径稳定，新增一个独立 ARIA listbox enhancer。v1 的 `SelectOverlay` 不复用为 ARIA 的主 UI，因为 v1 overlay 复制 option 并自行渲染列表，而 ARIA 组件必须保留原组件的 option DOM 与事件 handler。

未来实现文件清单：

- `manifest.json`
  - 在 `content/fuzzy.js` 之后加载 `content/aria-listbox.js`，再加载 `content/content.js`。
- `content/fuzzy.js`
  - 原样复用 `globalThis.ListLocatorFuzzy.fuzzyFilter()`。
- `content/content.js`
  - 继续负责 settings、host disable、v1 select enhancer boot。
  - 在 `boot()` 后初始化 `globalThis.ListLocatorAriaListbox.init(ctx)`。
  - 在 settings 变化和 `refreshAll()` 中通知 ARIA controller 刷新/关闭。
- `content/aria-listbox.js`
  - 新模块，负责 ARIA listbox 的检测、关联触发器、搜索 HUD、过滤、选中、恢复。
- `test/demo.html`
  - 新增手写 ARIA combobox/listbox demo 用例。

建议模块 API：

```js
globalThis.ListLocatorAriaListbox = {
  init({
    getSettings,        // () => settings
    isGloballyActive,   // () => boolean
    getThreshold,       // () => number
  }) {
    return new AriaListboxController(...).start();
  },
};
```

`content/content.js` 只需要保存 controller：

```js
let ariaListboxController = null;

async function boot() {
  await loadSettings();
  publishHost();
  scanRoot(document);
  observe(document.documentElement || document);
  if (globalThis.ListLocatorAriaListbox) {
    ariaListboxController = globalThis.ListLocatorAriaListbox.init({
      getSettings: () => settings,
      isGloballyActive,
      getThreshold: () => settings.threshold,
    });
  }
}

function refreshAll() {
  if (overlay && overlay.isOpen && !isGloballyActive()) overlay.close({ silent: true });
  scanRoot(document);
  if (ariaListboxController) ariaListboxController.refreshSettings();
}
```

## 运行时流程

1. `AriaListboxController` 在 capture 阶段记录最近的 ARIA combobox 触发器操作：`pointerdown`、打开键 `Enter/Space/ArrowDown/F4`、`focusin`。
2. 根 `MutationObserver` 监听新增节点和关键属性变化，发现可见的 `[role="listbox"]` 后排队扫描。
3. 对每个 listbox 做关联：优先用 `aria-controls` / `aria-owns`，再用当前焦点的 composed closest combobox，最后用最近触发器时间窗。
4. 通过阈值与退让判定后，创建 `AriaListboxSession`。
5. Session 挂载独立搜索 HUD，保持焦点留在原组件上；用 document capture `keydown` 收集查询文本并过滤原 option DOM。
6. 点击页面上的 option 时组件自然处理；查询模式下按 Enter 时，session 对当前匹配 option 派发 pointer/mouse/click 序列。
7. listbox 被移除、隐藏、`aria-expanded=false`、settings 禁用、或选中后弹层关闭时，session 恢复所有 inline 样式并移除 HUD/listeners。

## 检测与关联

### Listbox 候选

候选只接受真实 ARIA listbox：

- `getRole(el) === "listbox"`。
- 元素可见：`isConnected`，无 `hidden`，`aria-hidden !== "true"`，`display !== "none"`，`visibility !== "hidden"`，`getClientRects().length > 0`。
- 包含当前渲染的 `[role="option"]`，排除嵌套 listbox 内 option。
- 可选 option 数量 `>= settings.threshold`。
- 未被本扩展处理过：无 `data-cll-aria-enhanced="1"`，且不在 v1 overlay host 内。

### 触发器关联

portal 到 `body` 的弹层不依赖 DOM 父子关系，按下列顺序关联：

1. 如果 listbox 有 `id`，查找打开的 combobox：
   - `[role="combobox"][aria-controls~="<id>"]`
   - `[role="combobox"][aria-owns~="<id>"]`
   - 要求 `aria-expanded="true"` 或该 combobox 是当前/最近焦点路径中的元素。
2. 从 `document.activeElement` 走 composed path / `closest()`，找最近的 `[role="combobox"]`，要求它声明 `aria-haspopup="listbox"` 或 controls/owns 指向该 listbox。
3. 使用最近 1500ms 内记录的 `lastTrigger`，要求它仍 connected、expanded，且和 listbox 的 bounding rect 有合理位置关系。
4. 如果仍无法唯一关联，退让，不介入。

关键伪代码：

```js
function maybeAttachListbox(listbox) {
  if (!isGloballyActive()) return;
  if (!isVisible(listbox) || getRole(listbox) !== "listbox") return;

  const trigger = findTriggerForListbox(listbox);
  const candidate = evaluateCandidate(listbox, trigger);
  if (!candidate.ok) return;

  startSession(candidate);
}

function findTriggerForListbox(listbox) {
  const id = listbox.id;
  if (id) {
    const linked = findExpandedComboboxByIdRef(id);
    if (linked) return linked;
  }

  const focused = composedClosest(document.activeElement, '[role="combobox"]');
  if (focused && pointsToOrLooksLikeTrigger(focused, listbox)) return focused;

  if (lastTrigger && performance.now() - lastTrigger.time < 1500) {
    if (pointsToOrLooksLikeTrigger(lastTrigger.el, listbox)) return lastTrigger.el;
  }

  return null;
}
```

### 记录触发器

不需要预绑定每个 combobox，直接在 document capture 记录：

```js
function onGlobalPointerDown(e) {
  const trigger = composedClosest(e.target, '[role="combobox"]');
  if (trigger && isComboboxListboxTrigger(trigger)) {
    lastTrigger = { el: trigger, time: performance.now(), type: "pointer" };
  }
}

function onGlobalKeyDown(e) {
  const opens = e.key === "Enter" || e.key === " " || e.key === "ArrowDown" || e.key === "F4";
  if (!opens) return;
  const trigger = composedClosest(e.target, '[role="combobox"]');
  if (trigger && isComboboxListboxTrigger(trigger)) {
    lastTrigger = { el: trigger, time: performance.now(), type: "key" };
  }
}
```

## 搜索 HUD 与焦点管理

不要把搜索框作为 `ul[role=listbox]` 的子节点插入。原因：

- listbox 子节点语义上应是 option/group，插入 input/div 容易破坏组件的 option 查询、键盘索引、`aria-activedescendant`。
- 很多框架在 blur 后关闭弹层；把焦点移到扩展 input 可能触发关闭。
- focus trap 可能拒绝或夺回外部 focus。

推荐实现：独立 Shadow DOM 搜索 HUD。

- host 挂到 `document.documentElement`，`position: fixed`，根据 listbox rect 定位。
- 视觉上像搜索框，但内部 input 使用 `tabIndex=-1`，不主动 focus；也可用普通 div 展示 query。
- `pointer-events: none`，不抢点击；用户仍可直接点击原 option。
- document capture `keydown` 在 session 激活期间收集 printable key、Backspace、Delete。
- 焦点始终留给原 combobox/listbox，组件自身的 focus trap、`aria-activedescendant`、blur-close 逻辑继续工作。

定位策略：

- 优先放在 listbox 上方，如果上方空间不足，则覆盖 listbox 顶部 34px。
- 覆盖顶部时 HUD 只做视觉提示，不接收 pointer；过滤后首个匹配项调用 `scrollIntoView({ block: "nearest" })`，减少被 HUD 遮挡的概率。
- `scroll` / `resize` / listbox rect 变化时 `requestAnimationFrame` 重新定位。

HUD API：

```js
class SearchHud {
  mount() {}
  updatePosition(listbox) {}
  setQuery(query, visibleCount, totalCount) {}
  destroy() {}
}
```

## 过滤策略

过滤必须作用在原 option DOM 上，而不是复制列表：

- `collectOptions(listbox)` 返回当前渲染、可选的 `[role="option"]`。
- label 来源顺序：`aria-label` -> `textContent.trim()`。
- 排除 `aria-disabled="true"`、`disabled`、不可见、嵌套 listbox 的 option。
- 使用 `globalThis.ListLocatorFuzzy.fuzzyFilter(query, optionRecords, r => r.label)`。
- 隐藏不匹配 option：保存原 inline `display` 与 priority，然后 `option.style.setProperty("display", "none", "important")`。
- 恢复时精确还原原 inline style；不要移出 DOM，不要设置 `hidden`，不要改组件状态。

不推荐 `hidden` 或移出 DOM：

- `hidden` 可能被框架观察到并触发重渲染，也会改变 ARIA 状态。
- 移出 DOM 会破坏 React/Vue/Angular 的节点所有权和事件委托。
- `display:none !important` 是最小 DOM 变更，且 `offsetParent` / layout 能让组件自然跳过隐藏项。

查询模式键盘：

- query 为空：不要拦截 Arrow/Enter/Escape，让原组件保持原生行为。
- query 非空：拦截 ArrowUp/ArrowDown/Home/End 维护 session 自己的 `activeIndex`，给 active option 设置 `data-cll-aria-active="1"`，并尝试派发 `mousemove` 帮助 MUI 等组件同步 hover/active。
- query 非空且 Enter：阻止默认，调用 `selectOption(activeOption)`。
- Backspace/Delete 只在 query 非空时拦截并更新 query。
- Escape 建议不拦截，让组件关闭弹层；session 在关闭/移除时恢复过滤。

核心伪代码：

```js
class AriaListboxSession {
  setQuery(nextQuery) {
    this.query = nextQuery;
    this.refreshOptions();
    this.applyFilter();
    this.hud.setQuery(this.query, this.visibleOptions.length, this.options.length);
  }

  applyFilter() {
    const visible = this.query
      ? ListLocatorFuzzy.fuzzyFilter(this.query, this.options, (o) => o.label)
      : this.options.slice();
    const visibleSet = new Set(visible.map((o) => o.el));

    for (const opt of this.options) {
      if (visibleSet.has(opt.el)) restoreDisplay(opt.el);
      else hideOption(opt.el);
    }

    this.visibleOptions = visible;
    this.activeIndex = visible.length ? Math.min(this.activeIndex, visible.length - 1) : -1;
    this.updateActiveVisual();
  }

  handleKeyDown(e) {
    if (isPrintableKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      this.setQuery(this.query + e.key);
      return;
    }
    if (this.query && e.key === "Backspace") {
      e.preventDefault();
      e.stopPropagation();
      this.setQuery(this.query.slice(0, -1));
      return;
    }
    if (this.query && e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      this.moveActive(1);
      return;
    }
    if (this.query && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      this.chooseActive();
    }
  }
}
```

## 选中策略

选中时只对 option DOM 派发事件，不改框架状态：

```js
function selectOption(optionEl) {
  optionEl.scrollIntoView({ block: "nearest" });
  dispatchMouseSequence(optionEl);
}

function dispatchMouseSequence(el) {
  const init = { bubbles: true, cancelable: true, composed: true, button: 0 };
  try {
    el.dispatchEvent(new PointerEvent("pointerdown", {
      ...init,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      buttons: 1,
    }));
  } catch (_) {
    // Older browsers may not construct PointerEvent.
  }
  el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }));
  try {
    el.dispatchEvent(new PointerEvent("pointerup", {
      ...init,
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      buttons: 0,
    }));
  } catch (_) {
    // ignore
  }
  el.dispatchEvent(new MouseEvent("mouseup", { ...init, buttons: 0 }));
  el.dispatchEvent(new MouseEvent("click", init));
}
```

说明：

- JS 无法制造 `isTrusted=true` 事件；这里的目标是复现浏览器事件顺序，而不是绕过组件状态。
- React/MUI/AntD 的委托 click handler 通常会响应这些事件。
- 派发后不要强行关闭弹层；等组件自身关闭。若 500ms 后 listbox 仍可见，session 清空 query 并恢复所有 option，避免 UI 卡在过滤态。

## 退让判定表

| 场景 | 检测方式 | 动作 | 原因 |
| --- | --- | --- | --- |
| 全局关闭或当前 host disabled | `!isGloballyActive()` | 不介入并销毁 active session | 复用 v1 设置语义 |
| 原生 `select` | `tagName === "SELECT"` | 交给 v1 | 避免双重增强 |
| 非 listbox popup | role 为 `menu` / `tree` / `grid` / `dialog` 等 | 不介入 | 交互模型不同 |
| listbox option 数低于阈值 | `options.length < settings.threshold` | 不介入 | 复用 v1 阈值 |
| 无法唯一关联 trigger | controls/owns/focus/lastTrigger 均失败 | 不介入 | 避免改错弹层 |
| 触发器是输入框 | `input`, `textarea`, `contenteditable`, 或 combobox 内有可见 editable/input | 不介入 | 组件已有输入过滤，抢键盘会冲突 |
| autocomplete combobox | `aria-autocomplete` 存在且不为 `none` | 不介入 | 通常自带搜索 |
| 多选 listbox | `aria-multiselectable="true"` 或触发器/option 显示多选语义 | 不介入 | 选中模型不同 |
| 虚拟滚动 | `aria-setsize > renderedOptions.length`，或 option `aria-posinset`/`aria-setsize` 表示离屏总量，或滚动时 childList 持续替换 option | 不介入/销毁 | 无法搜索未渲染数据 |
| `aria-busy="true"` | listbox 或 popup ancestor busy | 延迟到下一帧重试 | 等框架完成渲染 |
| option 标签为空 | 多数 option label 为空 | 不介入 | 搜索质量不可控 |
| closed shadow root 内组件 | 无法观察到 listbox | 不介入 | 浏览器隔离限制 |
| 已被扩展处理 | `data-cll-aria-enhanced="1"` | 跳过 | 防重复 session |

虚拟滚动要保守：只要检测到总量大于当前渲染量，就不要介入。Google Workspace 这类 200+ 全量渲染列表会通过，因为实际 option 数已达到阈值且不需要离屏数据。

## 鲁棒性设计

### Re-render 恢复

每个 session 对 listbox 额外挂一个局部 `MutationObserver`：

- `childList` 变化：`requestAnimationFrame(refreshOptionsAndApplyFilter)`。
- option `aria-disabled` / `aria-selected` / `style` / `class` 变化：刷新 option snapshot。
- listbox 被替换：如果原 listbox disconnected，但 trigger 的 `aria-controls` 指向新 listbox，则把 query 迁移到新 session；否则 destroy。
- HUD host 被页面删除：下一帧重新 mount。

### 关闭检测

session 在以下任一条件成立时销毁：

- listbox disconnected。
- listbox 不可见或 `aria-hidden="true"`。
- 关联 trigger disconnected。
- trigger `aria-expanded="false"`。
- document `pointerdown` 发生在 listbox/trigger 外部后，下一帧 listbox 不可见。
- settings 变为 disabled。

销毁步骤必须按顺序执行：

1. 停止 session observer 和 document listeners。
2. 恢复所有 option 的 display / active marker。
3. 移除 `data-cll-aria-enhanced`。
4. 销毁 HUD。

### 与 v1 关系

- v1 select enhancer 继续使用 `content/overlay.js` 和 `content/content.js` 的 select 逻辑。
- ARIA enhancer 不调用 `SelectOverlay.open()`，避免复制 listbox option 后丢失框架 click handler。
- 两者共享 settings 与 fuzzy matcher，但生命周期独立。
- 如果同一页面同时有 native select 和 ARIA listbox，两者互不影响。

## 函数级实现轮廓

```js
class AriaListboxController {
  start() {
    document.addEventListener("pointerdown", this.onPointerDown, true);
    document.addEventListener("keydown", this.onKeyDown, true);
    document.addEventListener("focusin", this.onFocusIn, true);
    this.rootObserver = observeDocument(this.onMutations);
    this.scanRoot(document);
    return this;
  }

  refreshSettings() {
    if (!this.ctx.isGloballyActive()) this.destroyActiveSessions();
    else this.scanRoot(document);
  }

  scanRoot(root) {
    for (const listbox of queryRole(root, "listbox")) this.maybeAttachListbox(listbox);
  }

  maybeAttachListbox(listbox) {
    const trigger = findTriggerForListbox(listbox);
    const result = evaluateCandidate({ listbox, trigger, threshold: this.ctx.getThreshold() });
    if (!result.ok) return;
    this.sessions.set(listbox, new AriaListboxSession(this, result).mount());
  }
}

function evaluateCandidate({ listbox, trigger, threshold }) {
  if (!trigger) return reject("no-trigger");
  if (isEditableTrigger(trigger)) return reject("editable-trigger");
  if (isMultiSelectable(listbox)) return reject("multiselect");
  const options = collectOptions(listbox);
  if (options.length < threshold) return reject("below-threshold");
  if (looksVirtualized(listbox, options)) return reject("virtualized");
  return accept({ listbox, trigger, options });
}
```

```js
function collectOptions(listbox) {
  return Array.from(listbox.querySelectorAll('[role="option"]'))
    .filter((el) => nearestRole(el, "listbox") === listbox)
    .filter((el) => !isDisabledOption(el))
    .filter((el) => isVisible(el))
    .map((el, index) => ({ el, index, label: getOptionLabel(el) }))
    .filter((record) => record.label);
}

function looksVirtualized(listbox, options) {
  const declared = maxNumber([
    parseInt(listbox.getAttribute("aria-setsize"), 10),
    ...options.map((o) => parseInt(o.el.getAttribute("aria-setsize"), 10)),
  ]);
  if (declared && declared > options.length) return true;
  const maxPos = maxNumber(options.map((o) => parseInt(o.el.getAttribute("aria-posinset"), 10)));
  if (declared && maxPos && declared > options.length && maxPos <= declared) return true;
  return false;
}
```

## 风险清单

| 风险 | 概率 | 影响 | 排序 | 缓解 |
| --- | --- | --- | --- | --- |
| 组件在按键期间重渲染，过滤样式丢失或 session 指向旧节点 | 高 | 中 | 1 | session observer 每帧刷新 options；listbox 替换时按 trigger controls/owns 迁移 query |
| 虚拟滚动误判为全量列表，搜索只覆盖当前窗口 | 中 | 高 | 2 | `aria-setsize > rendered` 直接退让；滚动 child churn 后立即销毁并恢复 |
| 独立 HUD 覆盖 listbox 顶部 option | 中 | 中 | 3 | 优先放在上方；覆盖时 pointer-events none，active option `scrollIntoView` |
| Enter 查询模式选择与框架 active descendant 不一致 | 中 | 中 | 4 | query 非空时拦截 Enter，对扩展 active option 派发完整 mouse/pointer/click 序列 |
| 某些框架忽略非 trusted 事件 | 低-中 | 高 | 5 | 优先让用户直接点击过滤后的原 option；键盘 Enter 失败时恢复列表，不直接写状态 |
| 错误关联到页面另一个 listbox | 低 | 高 | 6 | 必须有 controls/owns、focus path 或最近触发器；多候选不唯一时退让 |
| 输入型 autocomplete 被误增强 | 低 | 中 | 7 | `input`/editable/`aria-autocomplete` 明确退让 |
| 隐藏 option 破坏组件内部索引 | 中 | 低-中 | 8 | 不移除 DOM；只在 query 非空时拦截 Enter/Arrow；关闭时恢复样式 |

## Demo 测试用例清单

`test/demo.html` 建议新增一组手写最小 ARIA 组件，不依赖框架：

1. **Portal ARIA combobox/listbox**
   - `div role="combobox" aria-haspopup="listbox" aria-expanded aria-controls="countries-listbox"`。
   - 点击后把 `ul role="listbox"` append 到 `body`。
   - 200+ `li role="option"` 全量渲染。
   - 验证：输入 `ger` 后只显示匹配项，点击 Germany 更新 trigger 文本并关闭。
2. **Keyboard Enter 选择**
   - 同一 portal 组件，打开后键入 `tai`，按 ArrowDown/Enter。
   - 验证：组件自己的 click/select handler 被触发，log 记录 pointer/mouse/click 顺序中的 click。
3. **`aria-owns` 关联**
   - 触发器不用 `aria-controls`，改用 `aria-owns`。
   - 验证：portal listbox 仍能关联并增强。
4. **Inline popup**
   - listbox 是 combobox 容器的后代，不 portal。
   - 验证：focus path 关联可用。
5. **阈值退让**
   - 只有 5 个 option 的 ARIA listbox。
   - 验证：不出现 HUD，不设置 `data-cll-aria-enhanced`。
6. **输入型 combobox 退让**
   - `input role="combobox" aria-autocomplete="list"`，自带过滤。
   - 验证：扩展不拦截输入，不出现 HUD。
7. **多选退让**
   - `ul role="listbox" aria-multiselectable="true"`。
   - 验证：不增强。
8. **虚拟滚动退让**
   - 只渲染 20 个 option，每个 option 带 `aria-setsize="1000"` / `aria-posinset`。
   - 验证：不增强；滚动替换 child 时也不介入。
9. **Re-render 鲁棒性**
   - 每次 keydown 后重建 listbox DOM，但保留相同 `aria-controls`。
   - 验证：HUD 恢复，query 继续生效，关闭后样式无残留。
10. **禁用项**
    - 若干 `li role="option" aria-disabled="true"`。
    - 验证：禁用项不参与匹配和 Enter 选择。

## 实施顺序建议

1. 先实现 `content/aria-listbox.js` 的检测、退让、session 生命周期，只做打开后 HUD 出现/关闭恢复。
2. 接入 fuzzy 过滤和 style 保存/恢复。
3. 接入 query 模式键盘与 Enter 事件序列。
4. 增加 demo 用例并手测 portal、input 退让、多选退让、虚拟退让、re-render。
5. 最后再调 UI 细节和 z-index/定位。
