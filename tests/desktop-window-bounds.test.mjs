// 桌宠窗口尺寸守卫：Windows 高 DPI 下透明无框窗口反复 setPosition 会累积放大。
// 锁住目标尺寸公式、显式 setBounds 的移动方式，以及基础 Electron 壳不再用 setPosition 移动窗口。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { BASE_WINDOW, dragBounds, sizeMismatch, windowTargetSize } from '../desktop/lib/render/bounds.mjs'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8')

test('windowTargetSize: 150 基准按 zoom 放大并向上取整', () => {
  assert.deepEqual(BASE_WINDOW, { width: 150, height: 150 })
  assert.deepEqual(windowTargetSize(1), { width: 150, height: 150 })
  assert.deepEqual(windowTargetSize(1.25), { width: 188, height: 188 })
  assert.deepEqual(windowTargetSize(2), { width: 300, height: 300 })
  assert.deepEqual(windowTargetSize(1, { width: 240, height: 260 }), { width: 240, height: 260 })
  assert.deepEqual(windowTargetSize(140 / 110, { width: 240, height: 260 }), { width: 306, height: 331 })
})

test('windowTargetSize: 非法 zoom / base 回退到安全值', () => {
  assert.deepEqual(windowTargetSize(0), { width: 150, height: 150 })
  assert.deepEqual(windowTargetSize(NaN), { width: 150, height: 150 })
  assert.deepEqual(windowTargetSize(-1), { width: 150, height: 150 })
  assert.deepEqual(windowTargetSize(1, { width: 0, height: -1 }), { width: 150, height: 150 })
})

test('dragBounds: 平移时始终带显式目标宽高', () => {
  assert.deepEqual(
    dragBounds({ x: 200, y: 200 }, { width: 150, height: 150 }, { dx: 10, dy: -5 }),
    { x: 210, y: 195, width: 150, height: 150 },
  )
  // dx/dy 非数字按 0 处理
  assert.deepEqual(
    dragBounds({ x: 200, y: 200 }, { width: 150, height: 150 }, { dx: 'x', dy: null }),
    { x: 200, y: 200, width: 150, height: 150 },
  )
})

test('dragBounds: 工作区内夹取，宽高始终为目标值（漂移不能借机长回来）', () => {
  const workArea = { x: 0, y: 0, width: 1536, height: 912 }
  assert.deepEqual(
    dragBounds({ x: 1400, y: 800 }, { width: 150, height: 150 }, { dx: 100, dy: 100 }, { workArea }),
    { x: 1386, y: 762, width: 150, height: 150 },
  )
  assert.deepEqual(
    dragBounds({ x: 10, y: 10 }, { width: 150, height: 150 }, { dx: -100, dy: -100 }, { workArea }),
    { x: 0, y: 0, width: 150, height: 150 },
  )
})

test('sizeMismatch: 超过 2 DIP 公差才判定漂移', () => {
  const target = { width: 150, height: 150 }
  assert.equal(sizeMismatch({ width: 150, height: 150 }, target), false)
  assert.equal(sizeMismatch({ width: 152, height: 152 }, target), false)
  assert.equal(sizeMismatch({ width: 153, height: 150 }, target), true)
  assert.equal(sizeMismatch({ width: 150, height: 153 }, target), true)
  assert.equal(sizeMismatch(null, target), true)
})

test('基础 Electron 桌面壳：拖动使用 setBounds + 目标尺寸校正，不再 setPosition', () => {
  const src = read('desktop/lib/render/window.mjs')
  assert.match(src, /width:\s*DEFAULT_WINDOW\.width/)
  assert.match(src, /height:\s*DEFAULT_WINDOW\.height/)
  assert.match(src, /windowTargetSize\(/)
  assert.match(src, /sizeMismatch\(/)
  assert.match(src, /setBounds\(\{/)
  assert.match(src, /dragBounds\(/)
  assert.doesNotMatch(src, /\.setPosition\(/, '透明无框窗口不能再用 setPosition 移动')
})
