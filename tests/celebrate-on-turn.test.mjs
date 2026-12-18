// 回归测试：宠物只在「用户可见会话的一轮完整工作成功结束」时欢呼、记任务。
// 直接加载仓库内的 whale-girl Node half（lib/index.mjs 与其真实依赖），通过它真实的
// HTTP /state 路由观察结果；只替换宿主服务（jobs / agents / sessions / webServer），不复制被测逻辑。
// 归属：lib/index.mjs 的回合完成记账/庆祝接线、src/activity.mjs 的 burst 优先级、
// src/session-events.mjs 的完成判据、client/logic.mjs 的庆祝窗解析改动跑本文件。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const PLUGIN_DIR = join(import.meta.dirname, '..')
const INDEX_URL = pathToFileURL(join(PLUGIN_DIR, 'lib/index.mjs')).href
const { deriveActivity, BURST_MS } = await import(pathToFileURL(join(PLUGIN_DIR, 'lib/src/activity.mjs')).href)
const webLogic = await import(pathToFileURL(join(PLUGIN_DIR, 'lib/client/logic.mjs')).href)
let launchSeq = 0

async function launch(overrides = {}) {
  const home = mkdtempSync(join(tmpdir(), 'whale-girl-celebrate-'))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  let mod
  try {
    mod = await import(`${INDEX_URL}?regression=${++launchSeq}`)
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }

  const routes = new Map()
  const handlers = new Map()
  const jobs = new Map()
  const sessions = new Map()
  const jobSubscribers = new Set()
  const provided = new Map()
  const disposers = []
  const signals = []

  const services = {
    sessions: { list: () => [...sessions.values()] },
    webServer: {
      register(route) {
        routes.set(route.path, route)
        return () => { if (routes.get(route.path) === route) routes.delete(route.path) }
      },
    },
  }
  const ctx = {
    jobs: {
      events: {
        subscribe(_options, fn) {
          jobSubscribers.add(fn)
          return () => jobSubscribers.delete(fn)
        },
      },
      list(owner) {
        return [...jobs.values()]
          .filter((job) => owner === undefined || job.owner === owner)
          .map((job) => ({ ...job }))
      },
    },
    agents: { list: () => [{ id: 'main' }] },
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return () => dispose?.()
    },
    on(name, fn) {
      handlers.set(name, fn)
      return () => handlers.delete(name)
    },
    get(name) {
      return services[name]
    },
    provide(name, service) {
      provided.set(name, service)
      return () => provided.delete(name)
    },
  }

  mod.apply(ctx, {
    celebrateMs: 6000,
    errorMs: 4000,
    disappointedMs: 6000,
    sessionMemory: true,
    ...overrides,
  })
  const petService = provided.get('whale-girl.pet')
  assert.ok(petService, '插件应提供 whale-girl.pet 只读服务')
  petService.onSignal((signal, payload) => signals.push({ signal, payload }))

  function addSession(id, { title, origin, parentSession, createdAt = Date.now() } = {}) {
    const header = {
      createdAt,
      ...(origin === undefined ? {} : { origin }),
      ...(parentSession === undefined ? {} : { parentSession }),
    }
    const session = { id, header, events: [] }
    sessions.set(id, session)
    if (title !== undefined) {
      emitSession(id, 'session/title', { title })
    }
    return session
  }

  let seq = 0
  function emitSession(id, type, data = {}) {
    const session = sessions.get(id)
    assert.ok(session, `未知测试会话 ${id}`)
    const event = { type, seq: ++seq, time: Date.now(), data }
    session.events.push(event)
    const handler = handlers.get('session/event')
    assert.ok(handler, '插件应订阅 session/event')
    handler(session, event)
  }

  function startJob(id, label, { owner = 'main', emit = true } = {}) {
    jobs.set(id, { id, label, owner, status: 'running' })
    if (emit) emitJob('registered', id)
  }

  function emitJob(type, id) {
    const job = { ...jobs.get(id) }
    for (const fn of [...jobSubscribers]) fn({ type, job })
  }

  function finishJob(id, status = 'completed', { emit = true } = {}) {
    jobs.get(id).status = status
    if (emit) emitJob('settled', id)
  }

  function emitAgentCreated(id, { source = 'startup', ...header } = {}) {
    let session = sessions.get(id)
    if (session === undefined) session = addSession(id, header)
    const handler = handlers.get('agent/created')
    assert.ok(handler, '插件应订阅 agent/created')
    handler({ agent: { session }, source })
  }

  async function getState() {
    const route = routes.get('/whale-girl/state')
    assert.ok(route, '插件应注册 /whale-girl/state 路由')
    let status = 0
    let raw = ''
    const res = {
      writeHead(code) { status = code },
      end(chunk) { raw += chunk ?? '' },
    }
    await route.handler({ method: 'GET', headers: { host: '127.0.0.1:12345' }, url: route.path }, res)
    assert.equal(status, 200)
    return JSON.parse(raw)
  }

  function celebrateCount() {
    return signals.filter((item) => item.signal === 'celebrate').length
  }

  function cleanup() {
    while (disposers.length > 0) {
      const dispose = disposers.pop()
      if (typeof dispose === 'function') dispose()
    }
  }

  return {
    home, addSession, emitSession, startJob, finishJob, emitJob,
    emitAgentCreated, getState, signals, celebrateCount, cleanup,
  }
}

async function withApp(t, overrides) {
  const app = await launch(overrides)
  t.after(() => {
    app.cleanup()
    rmSync(app.home, { recursive: true, force: true })
  })
  return app
}

test('主会话完整回合成功结束：只记一次任务，并进入服务端 celebrate 窗口', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '调试任务' })
  app.emitSession('main', 'turn/start', { turn: 1 })

  let state = await app.getState()
  assert.equal(state.activity.sessionThink, true)
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.pet.stats.tasksDone, 0)

  const before = Date.now()
  app.emitSession('main', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  const after = Date.now()
  state = await app.getState()

  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(state.pet.xp, 10)
  assert.equal(state.pet.stats.failures, 0)
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.ok(state.activity.until >= before + 6000 && state.activity.until <= after + 6000)
  assert.ok(state.activity.turnCompletedUntil >= before + 4000 && state.activity.turnCompletedUntil <= after + 4000)
  assert.equal(app.celebrateCount(), 1)
  assert.deepEqual(app.signals.find((item) => item.signal === 'celebrate')?.payload, {
    label: '调试任务',
    level: state.pet.level,
  })
  assert.equal(app.signals.filter((item) => item.signal === 'levelUp').length, 0)
  const completedMemory = state.pet.memory.filter((line) => line.includes('完成任务'))
  assert.equal(completedMemory.length, 1)
  assert.match(completedMemory[0], /完成任务「调试任务」（第 1 个）/)

  // 重复读 /state 只读快照，不重复记账或重复发信号。
  state = await app.getState()
  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(state.pet.xp, 10)
  assert.equal(app.celebrateCount(), 1)

  // 下一轮再成功结束，才再记一次。
  app.emitSession('main', 'turn/start', { turn: 2 })
  app.emitSession('main', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  state = await app.getState()
  assert.equal(state.pet.stats.tasksDone, 2)
  assert.equal(state.pet.xp, 20)
  assert.equal(app.celebrateCount(), 2)

  app.cleanup()
  const sessionsFile = JSON.parse(readFileSync(join(app.home, 'data', 'whale-girl', 'sessions.json'), 'utf8'))
  assert.deepEqual(sessionsFile.sessions.main.tasks.map((task) => ({ label: task.label, ok: task.ok })), [
    { label: '调试任务', ok: true },
    { label: '调试任务', ok: true },
  ])
})

test('同一轮内多个 bash 作业依次完成：不欢呼、不提前增加任务数或 XP', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '整轮任务' })
  app.emitSession('main', 'turn/start', { turn: 1 })

  app.startJob('job-1', 'ls -la')
  let state = await app.getState()
  assert.equal(state.activity.name, 'working')
  assert.equal(state.pet.stats.tasksDone, 0)

  app.finishJob('job-1', 'completed')
  state = await app.getState()
  assert.notEqual(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.activity.turnCompletedUntil, 0)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(app.celebrateCount(), 0)
  assert.equal(state.activity.sessionThink, true)

  app.startJob('job-2', 'pwd')
  await app.getState()
  app.finishJob('job-2', 'completed')
  state = await app.getState()
  assert.notEqual(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(app.celebrateCount(), 0)

  // 直到这一整轮真的完成，才庆祝一次并记一个任务。
  app.emitSession('main', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  state = await app.getState()
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(state.pet.xp, 10)
  assert.equal(app.celebrateCount(), 1)
  assert.deepEqual(app.signals.find((item) => item.signal === 'celebrate')?.payload, {
    label: '整轮任务',
    level: state.pet.level,
  })
  assert.deepEqual(
    state.pet.memory.filter((line) => line.includes('完成任务')),
    state.pet.memory.filter((line) => line.includes('完成任务「整轮任务」')),
  )
})

test('仅轮询看到作业从 running 变成 completed：也不把作业当成任务庆祝', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '轮询场景' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.startJob('job-poll', 'echo hi')

  let state = await app.getState()
  assert.equal(state.activity.name, 'working')

  // 模拟事件路径缺席（例如事件丢失），只能靠下一次 /state 轮询的翻转检测。
  app.finishJob('job-poll', 'completed', { emit: false })
  state = await app.getState()
  assert.notEqual(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.activity.turnCompletedUntil, 0)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(app.celebrateCount(), 0)
})

for (const kind of ['blocked', 'error', 'aborted', 'max-tokens', 'interrupted']) {
  test(`主会话回合以 ${kind} 结束：不算完成，不欢呼不记账`, async (t) => {
    const app = await withApp(t)
    app.addSession('main', { title: '未成功回合' })
    app.emitSession('main', 'turn/start', { turn: 1 })
    await app.getState()

    app.emitSession('main', 'turn/end', { turn: 1, reason: { kind } })
    const state = await app.getState()
    assert.equal(state.pet.stats.tasksDone, 0)
    assert.equal(state.pet.xp, 0)
    assert.equal(state.activity.name === 'celebrate', false)
    assert.equal(state.activity.turnCompleted, false)
    assert.equal(state.activity.turnCompletedUntil, 0)
    assert.equal(app.celebrateCount(), 0)
    assert.equal(state.activity.sessionWait, kind === 'blocked')
    assert.equal(state.pet.memory.some((line) => line.includes('完成任务')), false)
  })
}

test('子代理会话成功结束：不替主会话提前欢呼，也不单独记任务', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '主任务' })
  app.addSession('sub', { title: '子任务', origin: 'subagent', parentSession: 'main' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.emitSession('sub', 'turn/start', { turn: 1 })
  await app.getState()

  app.emitSession('sub', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  let state = await app.getState()
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(state.activity.name, 'idle')
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.activity.turnCompletedUntil, 0)
  assert.equal(state.activity.sessionThink, true)
  assert.equal(app.celebrateCount(), 0)

  app.emitSession('main', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  state = await app.getState()
  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(state.pet.xp, 10)
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.equal(app.celebrateCount(), 1)
  assert.deepEqual(app.signals.find((item) => item.signal === 'celebrate')?.payload, {
    label: '主任务',
    level: state.pet.level,
  })
})

test('作业失败仍走 error/失败反馈：不误记成完成任务或庆祝', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '失败反馈场景' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.startJob('job-fail', 'broken-command')
  let state = await app.getState()
  assert.equal(state.activity.name, 'working')

  const before = Date.now()
  app.finishJob('job-fail', 'failed')
  state = await app.getState()
  const after = Date.now()
  assert.equal(state.activity.name, 'error')
  assert.ok(state.activity.until >= before + 4000 && state.activity.until <= after + 4000)
  assert.equal(state.pet.stats.failures, 1)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(app.signals.filter((item) => item.signal === 'failure').length, 1)
  assert.equal(app.celebrateCount(), 0)
})

// ---- EGM 复核发现 1：并发完成 + 失败时 error 必须绝对优先 ----

for (const [label, tasks, errorMs] of [
  ['完成在前、失败在后（默认 errorMs < BURST_MS）', [
    { id: 'ok', status: 'completed' },
    { id: 'bad', status: 'failed' },
  ], 4000],
  ['失败在前、完成在后（默认 errorMs < BURST_MS）', [
    { id: 'bad', status: 'failed' },
    { id: 'ok', status: 'completed' },
  ], 4000],
  ['errorMs 大于 BURST_MS 时也保持 error', [
    { id: 'bad', status: 'failed' },
    { id: 'ok', status: 'completed' },
  ], 9000],
]) {
  test(`deriveActivity 同一窗口既有完成又有失败：${label}`, () => {
    const nowMs = 1_000_000
    const known = new Map([['ok', 'running'], ['bad', 'running']])
    const result = deriveActivity({ tasks, nowMs, known, wasWorking: true, errorMs })
    assert.deepEqual(result.completed, ['ok'])
    assert.deepEqual(result.failed, ['bad'])
    assert.equal(result.working, false)
    assert.deepEqual(result.burst, { name: 'error', until: nowMs + errorMs })
    assert.ok(BURST_MS > 4000, '默认测试前提：庆祝窗口比 error 窗口更长')
  })
}

test('一个 job 完成、另一个 job 失败同时发生：显示 error，不庆祝也不记任务', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '并发作业' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.startJob('job-ok', 'true')
  app.startJob('job-bad', 'broken')
  let state = await app.getState()
  assert.equal(state.activity.name, 'working')

  app.finishJob('job-ok', 'completed')
  const before = Date.now()
  app.finishJob('job-bad', 'failed')
  state = await app.getState()
  const after = Date.now()
  assert.equal(state.activity.name, 'error')
  assert.ok(state.activity.until >= before + 4000 && state.activity.until <= after + 4000)
  assert.equal(state.pet.stats.failures, 1)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(app.signals.filter((item) => item.signal === 'failure').length, 1)
  assert.equal(app.celebrateCount(), 0)
})

// ---- EGM 复核发现 2：首次轮询前已失败的 job 也要立即出现 error，随后进入 disappointed ----

test('job 在首次 /state 前就失败：事件本身打开 error -> disappointed 窗口', async (t) => {
  const app = await withApp(t, { errorMs: 100, disappointedMs: 400 })
  app.addSession('main', { title: '快速失败' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.startJob('job-fast-fail', 'broken', { emit: false })
  // 关键：不先 getState()，known 中从未出现 running。
  const before = Date.now()
  app.finishJob('job-fast-fail', 'failed')
  const after = Date.now()

  let state = await app.getState()
  assert.equal(state.activity.name, 'error')
  assert.ok(state.activity.until >= before + 100 && state.activity.until <= after + 100)
  assert.equal(state.pet.stats.failures, 1)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(state.pet.xp, 0)
  assert.equal(app.signals.filter((item) => item.signal === 'failure').length, 1)
  assert.equal(app.celebrateCount(), 0)

  await new Promise((resolve) => setTimeout(resolve, 160))
  state = await app.getState()
  assert.equal(state.activity.name, 'disappointed')
  assert.ok(state.activity.until >= before + 500 && state.activity.until <= after + 500)
  assert.equal(state.pet.stats.failures, 1)
  assert.equal(app.celebrateCount(), 0)
})

test('已观察过 running 的失败 job：迟到轮询不得把事件开启的窗口再延长一轮', async (t) => {
  const app = await withApp(t, { errorMs: 100, disappointedMs: 400 })
  app.addSession('main', { title: '延迟轮询' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.startJob('job-delayed', 'broken')
  let state = await app.getState()
  assert.equal(state.activity.name, 'working')

  const before = Date.now()
  app.finishJob('job-delayed', 'failed')
  const after = Date.now()
  // 模拟 SSE 断开/轮询迟到：等事件窗口 error(100ms) 已过，再让 /state 看到终态。
  await new Promise((resolve) => setTimeout(resolve, 160))
  state = await app.getState()
  // 事件时刻的 error 已结束，应进入事件时刻决定的 disappointed（截止 event+500），
  // 而不是被这次迟到轮询重新打开 error（pollNow+100）并把尾窗延到 pollNow+500。
  assert.equal(state.activity.name, 'disappointed')
  assert.ok(state.activity.until >= before + 500 && state.activity.until <= after + 500)
  assert.equal(state.pet.stats.failures, 1)
  assert.equal(state.pet.stats.tasksDone, 0)
  assert.equal(app.signals.filter((item) => item.signal === 'failure').length, 1)
  assert.equal(app.celebrateCount(), 0)
})

// ---- EGM 复核发现 3：子代理启动不能被算成新用户会话/welcome；用户会话与血缘登记保持 ----

for (const source of ['startup', 'resume']) {
  test(`子代理 agent/created（${source}）不记会话/XP、不触发挥手，但保留记忆血缘`, async (t) => {
    const app = await withApp(t)
    app.addSession('root', { title: '根会话' })
    app.addSession('sub', { origin: 'subagent', parentSession: 'root' })
    app.emitAgentCreated('sub', { source })
    let state = await app.getState()
    assert.equal(state.pet.stats.sessions, 0)
    assert.equal(state.pet.stats.tasksDone, 0)
    assert.equal(state.pet.xp, 0)
    assert.equal(state.pet.level, 1)
    assert.equal(state.activity.name === 'welcome', false)
    assert.equal(app.signals.filter((item) => item.signal === 'session').length, 0)
    assert.equal(app.signals.filter((item) => item.signal === 'celebrate').length, 0)

    app.cleanup()
    const memory = JSON.parse(readFileSync(join(app.home, 'data', 'whale-girl', 'sessions.json'), 'utf8'))
    assert.equal(memory.sessions.sub.subagent, true)
    assert.equal(memory.sessions.sub.parent, 'root')
    assert.deepEqual(memory.sessions.sub.tasks, [])
  })
}

test('普通用户会话的 startup/resume 仍按原规则加会话经验与信号', async (t) => {
  const app = await withApp(t)
  app.addSession('root', { title: '普通会话' })
  app.emitAgentCreated('root', { source: 'startup' })
  let state = await app.getState()
  assert.equal(state.pet.stats.sessions, 1)
  assert.equal(state.pet.xp, 5)
  assert.equal(state.activity.name, 'welcome')
  assert.deepEqual(app.signals.filter((item) => item.signal === 'session').map((item) => item.payload.kind), ['new'])

  app.emitAgentCreated('root', { source: 'resume' })
  state = await app.getState()
  assert.equal(state.pet.stats.sessions, 1)
  assert.equal(state.pet.xp, 7)
  assert.deepEqual(app.signals.filter((item) => item.signal === 'session').map((item) => item.payload.kind), ['new', 'resume'])
  assert.equal(app.celebrateCount(), 0)
})

// ---- EGM 复核发现 4：同会话新回合或非成功收尾必须撤掉上一轮庆祝窗；别的会话不受误伤 ----

test('成功后同会话立即开新回合：上一轮庆祝窗失效；新回合成功再重新庆祝并各记一次', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '连续回合' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.emitSession('main', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  let state = await app.getState()
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.equal(state.pet.stats.tasksDone, 1)

  app.emitSession('main', 'turn/start', { turn: 2 })
  state = await app.getState()
  assert.notEqual(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.activity.turnCompletedUntil, 0)
  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(app.celebrateCount(), 1)

  app.emitSession('main', 'turn/end', { turn: 2, reason: { kind: 'completed' } })
  state = await app.getState()
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.equal(state.pet.stats.tasksDone, 2)
  assert.equal(state.pet.xp, 20)
  assert.equal(app.celebrateCount(), 2)
})

test('成功后同会话下一回合非成功结束：旧窗口已被撤掉，不显示庆祝', async (t) => {
  const app = await withApp(t)
  app.addSession('main', { title: '第二轮中止' })
  app.emitSession('main', 'turn/start', { turn: 1 })
  app.emitSession('main', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  await app.getState()

  app.emitSession('main', 'turn/start', { turn: 2 })
  app.emitSession('main', 'turn/end', { turn: 2, reason: { kind: 'aborted' } })
  const state = await app.getState()
  assert.notEqual(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, false)
  assert.equal(state.activity.turnCompletedUntil, 0)
  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(state.pet.xp, 10)
  assert.equal(app.celebrateCount(), 1)
})

test('会话 B 开始或失败不会误清会话 A 仍在有效期内的庆祝窗口', async (t) => {
  const app = await withApp(t)
  app.addSession('a', { title: '会话 A' })
  app.addSession('b', { title: '会话 B' })
  app.emitSession('a', 'turn/start', { turn: 1 })
  app.emitSession('b', 'turn/start', { turn: 1 })
  await app.getState()

  app.emitSession('a', 'turn/end', { turn: 1, reason: { kind: 'completed' } })
  let state = await app.getState()
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.equal(state.pet.stats.tasksDone, 1)

  // B 开新一轮（重复 start）：不能清掉 A 的窗口。
  app.emitSession('b', 'turn/start', { turn: 2 })
  state = await app.getState()
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.equal(state.pet.stats.tasksDone, 1)

  // B 非成功收尾：仍然不能清掉 A 的窗口，也不新增任务。
  app.emitSession('b', 'turn/end', { turn: 2, reason: { kind: 'aborted' } })
  state = await app.getState()
  assert.equal(state.activity.name, 'celebrate')
  assert.equal(state.activity.turnCompleted, true)
  assert.equal(state.pet.stats.tasksDone, 1)
  assert.equal(app.celebrateCount(), 1)
})

// ---- 客户端配合：Web 宠物的本地庆祝窗必须跟随服务端快照，能被缩短/清空 ----

test('Web 客户端庆祝窗由服务端快照直接决定，可撤销而不是只增不减', () => {
  assert.equal(typeof webLogic.celebrateUntilFromActivity, 'function', 'logic.mjs 应导出庆祝窗解析纯函数')
  const now = 1_000_000
  // 活跃的绝对截止时间：直接采用服务端值（包括比此前更早的合法截止时间）。
  assert.equal(webLogic.celebrateUntilFromActivity({ turnCompleted: true, turnCompletedUntil: now + 4000 }, now), now + 4000)
  assert.equal(webLogic.celebrateUntilFromActivity({ turnCompleted: true, turnCompletedUntil: now + 900 }, now), now + 900)
  // 服务端撤销窗口：不再庆祝，不能用旧本地值续命。
  assert.equal(webLogic.celebrateUntilFromActivity({ turnCompleted: false, turnCompletedUntil: 0 }, now), 0)
  // 已过期截止时间且非完成态：直接返回已过期值（调用方按 > now 判定不庆祝），不重置为 now+时长。
  assert.equal(webLogic.celebrateUntilFromActivity({ turnCompleted: false, turnCompletedUntil: now - 1 }, now), now - 1)
  // 兼容旧宿主：只有 turnCompleted=true 布尔值、没有可用截止时间时，用固定回合庆祝窗。
  assert.equal(
    webLogic.celebrateUntilFromActivity({ turnCompleted: true }, now),
    now + webLogic.ROUND_CELEBRATE_MS,
  )
  // 数值截止时间存在且为正数时是权威：即使已过期也直接返回它（表示窗口已结束），不得借旧布尔值续期。
  assert.equal(
    webLogic.celebrateUntilFromActivity({ turnCompleted: true, turnCompletedUntil: now - 1 }, now),
    now - 1,
  )
})
