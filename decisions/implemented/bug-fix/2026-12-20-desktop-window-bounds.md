# Decision: Electron 桌面壳的透明窗口拖动改用显式 setBounds，阻断高 DPI 尺寸漂移

Status: implemented

## Problem

Electron 的透明无框窗口在 Windows 高 DPI 下反复调用 `win.setPosition()` 会累积放大实际外框。
2026-12-04 在 Electron 45.6.1、125% 缩放下实测窗口从 `240×260` 涨到 `1332×908`；2026-12-20 用
Electron 45.1.0、强制 125% 缩放的隐藏窗口探针复现：初始 `240×262`，同坐标 `setPosition` 20 次后
`240×264`，递增 `setPosition` 20 次后 `260×284`；同样 20 次带显式宽高的 `setBounds` 保持 `240×260`。

`desktop/lib/render/window.mjs` 的 `createWindow` 创建 `150×150` 透明窗，`wg:drag-window` 处理器
只做 `win.setPosition(x + dx, y + dy)`，没有尺寸校正。宠物画布 `renderer.js` 固定 `110×110` 并
居中，窗口被撑大后看上去就是“宠物很小、透明框占了半个屏幕甚至更大”，还会挡住大片桌面点击。

## Decision

- 新增纯函数模块 `desktop/lib/render/bounds.mjs`（不依赖 Electron，可单测）：
  - `windowTargetSize(zoom, base)`：目标宽高 = `ceil(base × zoom)`，基础壳 `BASE_WINDOW = 150×150`。
  - `sizeMismatch(actual, target, tolerance = 2)`：实际尺寸偏离目标超过 2 DIP 才需校正。
  - `dragBounds(position, target, delta, {workArea, marginX})`：返回始终带目标宽高的 bounds；
    提供 `workArea` 时夹取位置，宽高不随窗口读数变化。
- `desktop/lib/render/window.mjs`：
  - `createWindow` 改为显式 `DEFAULT_WINDOW = { width: DEFAULT_SIZE + 40, height: DEFAULT_SIZE + 40 }`。
  - `wg:drag-window` 每次拖动先用 `windowTargetSize(zoom)` 校正已漂移的尺寸（`setBounds` 显式
    宽高），再用 `dragBounds` 的结果 `setBounds` 移动；不再调用 `setPosition()`。
- 新增 `tests/desktop-window-bounds.test.mjs`（6 项）：纯函数公式/非法输入/夹取/漂移公差，以及
  基础壳源码静态不变量（`setBounds` + `dragBounds` + `windowTargetSize` + `sizeMismatch`，禁止
  `setPosition`）。先红后绿：实现前因 `bounds.mjs` 不存在失败，实现后 6/6 通过；根测试
  `node --test 'tests/*.test.mjs'` 全量通过。
- 取代检查：无重叠。既有 `decisions/implemented/bug-fix/2026-08-08-client-half-interaction-fixes.md`
  处理页面内指针捕获/拖拽交互，不涉及 Electron 窗口 bounds。

## Alternatives considered

**只升级 Electron。** 45.1.0 与 45.6.1 都复现了同类漂移，且用户安装的运行时版本不在此仓库控制内。

**只缩小窗口或依赖点击穿透。** 改的是可见尺寸或命中测试；外框仍会累积漂移，无法阻止。

**每步读取 `getSize()` 后仍用 `setPosition` 夹取。** 已经漂移的窗口会把错误尺寸当作目标，
可移动范围越拖越小；必须用独立的目标尺寸公式与带显式宽高的 `setBounds`。

## Consequences

- Electron 桌面壳拖动不会再让透明外框越变越大；外框尺寸恒为
  `ceil(150×zoom) × ceil(150×zoom)` DIP。宠物仍比窗口小（透明边距是设计的一部分），
  高缩放下视觉占比大属于正常尺寸，可自行调小系统缩放/窗口尺寸。
- 只影响 Electron 渲染路径；Tauri 桌面壳由 Rust 侧创建窗口，不经过此模块。
- 本仓没有自动化 Electron 窗口集成测试；本次用隐藏窗口探针在 125% 缩放复现与验证 setBounds
  稳定性。升级 Electron/改动窗口参数后建议重跑同类探针。
