# TTJF iPad 打字适配 v3 · Before/After 证据索引（视图测试收口版）

- **基线版本（Before）**：`zhangjunjesse/TTJF@853cecc3fcf21cadfb5e71d2c224728e39fe6e5e`（tree `fc5e6bbf19e1349df198936c2a79d58dd434f34f`）
- **本版候选（After）**：`6ba32e7925c13a401b81da63d7897cfa586b1b60`（tree `d84ebefb04fa8bd2c740b281576e65b7cb94d7c3`）
- **上一候选**：`8e3388750cc3308c53a66dfcb9695edbaa2bb8e0`（`app.js` 与 `home-points.css` 与本版候选完全相同）
- **采集日期/时区**：2026-12-13（America/New_York）
- **环境**：macOS 12.7.6；Google Chrome 150.0.7871.187（headless，`BROWSER_PATH` 指定）；隔离临时 SQLite 与合成家庭，无真实家庭数据。
- **边界**：Chromium 视口与模拟 `visualViewport` 几何，不是实体 iPad/Safari 真机。本版只改 `test/device-home-browser.cjs`，产品 UI/样式与上一候选相同。

## 1. `pointRequest` 预设打开焦点（768×1024）

同一合成家庭、同一预设「独立阅读」、同一视口与模拟软键盘几何（`height=500, offsetTop=84`）。

| 状态 | Before（853cecc3） | After（6ba32e7） |
| --- | --- | --- |
| 打开后 `activeElement` | `INPUT[name=name]`（`nameFocused: true`） | `BUTTON[data-action=form-close]`（中性） |
| 打开时模拟键盘事件 | 0 | 0 |
| 打开时 `--app-height` | 1024px | 1024px |
| 模拟键盘后 `--app-height` | 500px | 500px |

| 文件 | 说明 |
| --- | --- |
| `screenshots/before-preset-open-768x1024.png` | Before：预设打开即聚焦名称输入 |
| `screenshots/after-preset-open-768x1024.png` | After：预设打开聚焦中性关闭按钮 |
| `screenshots/before-preset-keyboard-768x1024.png` | Before：模拟软键盘几何 |
| `screenshots/after-preset-keyboard-768x1024.png` | After：模拟软键盘几何（未主动点字段） |
| `screenshots/after-preset-name-tapped-keyboard-768x1024.png` | After：孩子主动点名称后才进入输入与键盘几何 |
| `screenshots/before-capture.json` / `after-capture.json` | 场景、焦点、几何与事件原始记录 |

## 2. 首页期间筛选 `.cat-period-btn`（36px → 48px）

同一合成账本、同一默认期间状态；Before 与 After 使用相同点击顺序（7 → 30 → 月）。

| 视口 | Before 高度 | After 高度 | Before `min-height` | After `min-height` | 趋势卡高度 | 横向溢出 |
| --- | --- | --- | --- | --- | --- | --- |
| 768×1024 | 4×36px | 4×48px | 36px | 48px | 388 → 400px | 无 |
| 1024×768 | 4×36px | 4×48px | 36px | 48px | 388 → 400px | 无 |
| 1440×1000（desktop-home） | 4×36px | 4×48px | 36px | 48px | 388 → 400px | 无 |

- `aria-checked` 在 7/30/月 三次切换中与 Before 一致；按钮 `data-id`、文本、宽度与选中态不变。
- 趋势卡高度仅由 388px 变为 400px（+12px），其他首页模块无重排、无裁切。
- `npm run test:browser` 的 5 个视口（desktop-home、ipad-landscape、ipad-portrait、phone、small-phone）同样报告 4×48px、`inViewport:true`、`reachable:true`、`problems:[]`。
- 原始数据见 `screenshots/before-home-period.json` / `after-home-period.json`。

| 文件 | 说明 |
| --- | --- |
| `screenshots/before-ipad-portrait-period-card.png` / `after-...` | 768×1024 趋势卡与四个期间按钮 |
| `screenshots/before-ipad-landscape-period-card.png` / `after-...` | 1024×768 |
| `screenshots/before-desktop-home-period-card.png` / `after-...` | 1440×1000 |
| `screenshots/before-ipad-portrait-home.png` / `after-...` 等 | 同场景首页整页截图 |
