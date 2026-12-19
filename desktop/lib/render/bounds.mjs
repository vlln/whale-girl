// 纯函数：桌宠窗口的目标尺寸、漂移检测与拖动 bounds（不依赖 Electron，便于单测）。
//
// Windows 高 DPI 下，透明无框窗口反复 `setPosition()` 会让实际外框累积变大；
// 所有移动都必须带显式宽高的 `setBounds({ x, y, width, height })`，宽高来自
// `windowTargetSize()`，不能把 `getSize()` 的读数当目标（它可能已经被撑大）。
export const PET_BASE = 110
// 基础 Electron 桌面壳（desktop/lib/render/window.mjs）创建的窗口：DEFAULT_SIZE + 40。
export const BASE_WINDOW = Object.freeze({ width: 150, height: 150 })
// Harness 集成运行时（runtime-overrides）的窗口：上方菜单/气泡 + 下方状态卡的透明边距。
export const PET_WINDOW = Object.freeze({ width: 240, height: 260 })

const isFiniteNumber = (v) => typeof v === 'number' && Number.isFinite(v)

/**
 * 目标窗口尺寸（DIP）：基准宽高 × zoom，向上取整。
 * @param {number} [zoom]
 * @param {{width:number,height:number}} [base]
 * @returns {{width:number,height:number}}
 */
export function windowTargetSize(zoom = 1, base = BASE_WINDOW) {
  const z = isFiniteNumber(zoom) && zoom > 0 ? zoom : 1
  const b =
    base && isFiniteNumber(base.width) && base.width > 0 && isFiniteNumber(base.height) && base.height > 0
      ? base
      : BASE_WINDOW
  return { width: Math.ceil(b.width * z), height: Math.ceil(b.height * z) }
}

/**
 * 实际尺寸是否偏离目标（超过 tolerance DIP 才需校正）。
 * @param {{width:number,height:number}|null|undefined} actual
 * @param {{width:number,height:number}|null|undefined} target
 * @param {number} [tolerance]
 */
export function sizeMismatch(actual, target, tolerance = 2) {
  if (!actual || !target) return true
  if (!isFiniteNumber(actual.width) || !isFiniteNumber(actual.height)) return true
  if (!isFiniteNumber(target.width) || !isFiniteNumber(target.height)) return true
  return Math.abs(actual.width - target.width) > tolerance || Math.abs(actual.height - target.height) > tolerance
}

/**
 * 拖动一步的目标 bounds：位置按增量移动，可选夹取到工作区；宽高恒为目标尺寸。
 * `options.marginX` 允许透明边距伸出工作区左右两侧（集成运行时贴边语义）。
 * @param {{x:number,y:number}} position
 * @param {{width:number,height:number}} target
 * @param {{dx?:number,dy?:number}} [delta]
 * @param {{workArea?:{x:number,y:number,width:number,height:number}, marginX?:number}} [options]
 * @returns {{x:number,y:number,width:number,height:number}}
 */
export function dragBounds(position, target, delta = {}, options = {}) {
  const width = target && isFiniteNumber(target.width) && target.width > 0 ? target.width : BASE_WINDOW.width
  const height = target && isFiniteNumber(target.height) && target.height > 0 ? target.height : BASE_WINDOW.height
  const dx = delta && isFiniteNumber(delta.dx) ? Math.round(delta.dx) : 0
  const dy = delta && isFiniteNumber(delta.dy) ? Math.round(delta.dy) : 0
  const base = position && isFiniteNumber(position.x) && isFiniteNumber(position.y) ? position : { x: 0, y: 0 }
  let x = base.x + dx
  let y = base.y + dy
  const area = options && options.workArea
  if (area && isFiniteNumber(area.x) && isFiniteNumber(area.y) && area.width > 0 && area.height > 0) {
    const marginX = options && isFiniteNumber(options.marginX) ? Math.max(0, Math.floor(options.marginX)) : 0
    const minX = area.x - marginX
    const maxX = Math.max(minX, area.x + area.width - width + marginX)
    const minY = area.y
    const maxY = Math.max(minY, area.y + area.height - height)
    x = Math.min(Math.max(x, minX), maxX)
    y = Math.min(Math.max(y, minY), maxY)
  }
  return { x, y, width, height }
}
