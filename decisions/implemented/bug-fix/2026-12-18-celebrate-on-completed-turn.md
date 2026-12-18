# Decision: 只在用户可见主会话的完整回合成功结束时记任务并庆祝

Status: implemented

## Problem

宠物把**每个步骤级 job 的完成**都当成「用户完成了一轮任务」：`jobs.events` 的 `settled`（`completed`）直接 `recordTaskCompleted`（+10 XP、任务数、称号、回忆、会话记忆）并开 celebrate 窗口；`deriveActivity` 又把 job 的 `running→completed` 翻转或消失兜底派生成 celebrate。DSH 里前台 bash、后台任务、workflow 步骤都会注册成 job，于是一轮工作里每完成一个命令就欢呼一次、刷一次 XP 与任务数。

同一根因还带来一组边界错误：任何 `turn/end`（含 blocked/error/aborted/max-tokens/interrupted）都会刷新 `turnCompletedUntil`；`agent/created` 对 subagent 也按新会话/续接加 XP、触发挥手；失败事件只依赖轮询观察到 `running→failed`，毫秒级失败或迟到轮询会丢失或重复延长负面窗口；Web 客户端对 `celebrateUntil` 与旧本地值取 `Math.max`，服务端无法撤销或缩短已开的庆祝窗，同会话新回合或失败后仍会继续播到旧截止时间。

## Decision

- **严格成功判据**：`lib/src/session-events.mjs` 导出 `isCompletedTurnEnd(event)`——只有 `type === 'turn/end'` 且 `data.reason.kind === 'completed'` 才为真；其余结束原因、阻塞与结构缺失一律不算完成。
- **一次完整回合记一次**：`lib/index.mjs` 的 `session/event` 处理中，`turn/end` 先删除该会话旧庆祝窗；仅当 `isCompletedTurnEnd(event)`、会话为用户可见会话（`recallable(session.header)`，非 subagent）且该会话已无活跃 turn 时，调用一次 `recordTaskCompleted`（标签取会话标题或「本轮对话」）、发 `celebrate`/`levelUp` 信号、写成功会话记忆，并写入该会话的完成窗口 `{ celebrateUntil: now + celebrateMs, turnUntil: now + TURN_COMPLETED_MS }`。
- **按会话隔离且可撤销**：完成窗口存 `completionWindows: Map<sessionId, …>`，全局 `celebrateUntil`/`turnCompletedUntil` 取仍有有效窗口的会话最大值。同会话 `turn/start` 或任意 `turn/end` 立即撤销该会话窗口；其他会话的有效窗口不受影响。
- **job 只保留失败反馈与运行态**：`jobs.events` 的 `completed` 不再记任务、加 XP、庆祝或写成功记忆，仅广播刷新；`deriveActivity` 派生的 job celebrate 在本机宿主中一律忽略（只采纳 error burst）。`failed` 仍计 `stats.failures`、写失败记忆（owner 优先，缺省退回最近活跃用户会话），并立即打开 `error → disappointed` 窗口；同时把该 job 记为已知 `failed`，迟到轮询不会把同一次失败重新开窗延长。
- **error 绝对优先**：`deriveActivity` 同窗既有完成又有失败时输出 error；本轮有失败时不落入「工作停止」的 celebrate 兜底；`mergeCelebrate` 仍保证 error 不被更长的 celebrate 窗口覆盖。
- **只有用户会话计入会话资历**：`agent/created` 仅对 `recallable(header)` 的非 subagent 会话记新会话/续接 XP 与 welcome；subagent 照常登记记忆血缘，但不加 XP、不触发挥手。
- **客户端采用服务端权威窗口**：`lib/client/logic.mjs` 导出 `celebrateUntilFromActivity(activity, now)`；`lib/client/index.mjs` 用它直接赋值 `celebrateUntil`。合法正数 `turnCompletedUntil` 即权威（即使已过期也按 now 判定，不借旧布尔值续期）；只有缺有效数值截止时间且 `turnCompleted === true` 的旧宿主才退回固定 `TURN_COMPLETED_MS`。生成物 `lib/client.js` 由 `node scripts/build-client.mjs` 重建，不手改。

## 取代检查

- 部分取代 [2026-08-08-event-driven-celebrate.md](../feature/2026-08-08-event-driven-celebrate.md)：job completed 驱动账本与 celebrate、与轮询派生双源取 max 的机制由本记录的成功回合触发与单源窗口替代；事件窗口仍为内存态、页面关闭（进程存活）期间由事件写入的窗口重开后可见的取舍保持有效。
- 部分取代 [2026-08-08-accumulation-pet-model.md](../feature/2026-08-08-accumulation-pet-model.md)：任务完成 +XP/庆祝的事件源改由用户可见主会话完整成功回合驱动；零负反馈与积累模型其余部分不变。
- 部分取代 [2026-08-10-celebrate-turn-edge-detection.md](2026-08-10-celebrate-turn-edge-detection.md)：回合完成只认用户可见主会话的成功 completed 回合；子代理回合与会话 running 边沿不再驱动庆祝。
- 部分取代 [2026-08-10-session-state-node-aggregation.md](2026-08-10-session-state-node-aggregation.md)：`turn/end` 只在成功 completed 时开窗口且可撤销，子代理不参与。
- 部分取代 [2026-10-10-session-memory.md](../feature/2026-10-10-session-memory.md)：成功任务改由完整回合完成写入，job completed 不写记忆；子代理完成回合不记任务。

## Alternatives considered

**A：保留 job completed 记账，只过滤「最后一个 job」或按 job 类型过滤。** DSH 的 job 是执行步骤（前台 bash、后台任务、workflow 子步骤都会注册），宿主事件面没有「这是用户整轮任务」的标记；workflow 最后一步与普通中间命令形状相同，按类型/数量猜归属会继续漏记或误记——弃。

**B：任何 `turn/end` 都算完成，仅靠客户端不取 max 修正显示。** blocked/error/aborted/max-tokens/interrupted 都会被记成成功任务并刷 XP；账本污染不可由显示层修复——弃。

**C：保留轮询翻转作为庆祝第二源，只改事件路径。** 轮询看到 job `running→completed` 或列表消失时仍会把步骤完成派生成 celebrate；事件丢失场景无法区分整轮完成与单步完成——两源统一由 turn/end 事件驱动，轮询只保留 error 与运行态展示——弃。

**D：把完成窗口持久化到 `state.json`。** 会引入跨 web 重启的瞬发庆祝与过期判定，并混淆账本长期语义；窗口是内存态瞬发反馈，页面关闭但进程存活时的重开可见性已足够——弃。

**E：subagent 完成也单独记任务/庆祝。** 子代理会话对用户不可见且常与主会话并行，提前欢呼会与主会话真实完成混淆并虚增任务数与 XP；其失败作业记录仍保留在会话记忆中用于排障——弃。

## Consequences

- `tasksDone`、任务 XP、完成任务类回忆与「完成任务」会话记忆只由用户可见主会话的完整成功回合驱动，每回合最多一次；一轮内多个命令/作业只在该轮 `turn/end completed` 时记一个任务。
- 失败优先于完成：同轮并发完成与失败显示 error；失败事件本身即开 error 窗并进入 disappointed 尾段，迟到轮询不延长窗口；失败计数仍由 job failed 驱动，不扣 XP。
- 同会话新回合立即撤销上一轮庆祝；非成功收尾不沿用旧窗口；会话 B 的开始/失败不会误清会话 A 的窗口；Web 客户端直接跟随服务端 `turnCompletedUntil`，可被缩短到更早时间或清零。仅含旧字段 `turnCompleted` 的旧宿主仍有固定 4s 兼容兜底。
- subagent 的 spawn/resume 不再增加会话数/XP，也不触发挥手；其血缘登记、失败记录与独立淘汰预算保持不变。
- 兼容性边界：成功任务记账依赖宿主发出 `session/event` 且 `turn/end` 带 `reason.kind`；事件面缺席或会话对象无字符串 `id` 时不记完成任务（不再由 job completed 兜底），失败计数与 error 展示仍可用。真实 DSH 进程与桌面伴侣的集成需重装并重启 web 后实测；仓库内验证为 Node half 假宿主接线测试、纯逻辑单测与客户端打包一致性。
- 会话记忆写入点：成功任务按完成回合的会话归属，子代理成功回合不记任务；失败作业仍按 owner/最近活跃用户会话记录，子代理失败记录照常登记但不播报回读。升级/称号随成功回合记账解锁时共用该回合的 celebrate 窗口。
