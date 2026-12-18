/**
 * Orchestration 五大原语持久状态机底座验证脚本（零外部依赖，使用临时 SQLite 库）。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-engine-verify-'))
process.env.SB_STATE_ROOT = tmpRoot

const { closeBotDb } = await import('./server/bot-db.mjs')
const {
  createOrchRun,
  listOrchRuns,
  getOrchRunDetail,
  advanceOrchRun,
  dispatchOrchTask,
  settleOrchDispatch,
  retryOrchTask,
  openOrchGate,
  resolveOrchGate,
  postOrchMessage,
  ackOrchMessage,
  bumpOrchRunGeneration,
  recordHeartbeat,
  checkStaleDispatchesAndEscalate,
} = await import('./server/orch-engine.mjs')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

try {
  console.log('Running verify-orch-engine.mjs ...')

  // 1. DAG 校验：缺失依赖与环依赖
  test('DAG 环依赖与缺失依赖检测', () => {
    assert.throws(
      () =>
        createOrchRun({
          objective: 'missing dep',
          tasks: [{ taskKey: 'a', dependsOn: ['nonexistent'] }],
        }),
      /不存在的 taskKey/,
    )
    assert.throws(
      () =>
        createOrchRun({
          objective: 'self cycle',
          tasks: [{ taskKey: 'a', dependsOn: ['a'] }],
        }),
      /自依赖环/,
    )
    assert.throws(
      () =>
        createOrchRun({
          objective: 'cycle',
          tasks: [
            { taskKey: 'a', dependsOn: ['b'] },
            { taskKey: 'b', dependsOn: ['a'] },
          ],
        }),
      /循环依赖/,
    )
  })

  // 2. 创建多分支 DAG Run + 派发结算 + stale_dispatch 拦截 + 自动解锁下游
  test('多分支 DAG 创建、派发、stale_dispatch 拦截与下游解锁', () => {
    const { run, tasks } = createOrchRun({
      itemId: 42,
      groupId: 'grp-alpha',
      coordinatorBotId: 'bot-coord',
      objective: '多分支并行交付',
      tasks: [
        { taskKey: 'branch_a', title: '分支A', botId: 'bot-a', prompt: 'do A' },
        { taskKey: 'branch_b', title: '分支B', botId: 'bot-b', prompt: 'do B' },
        {
          taskKey: 'merge',
          title: '汇总',
          botId: 'bot-c',
          prompt: 'merge A+B',
          dependsOn: ['branch_a', 'branch_b'],
        },
      ],
    })

    assert.equal(run.status, 'running')
    assert.equal(run.itemId, 42)
    assert.equal(run.groupId, 'grp-alpha')
    assert.equal(run.coordinatorBotId, 'bot-coord')
    assert.equal(run.consumerGeneration, 1)

    const taskA = tasks.find((t) => t.taskKey === 'branch_a')
    const taskB = tasks.find((t) => t.taskKey === 'branch_b')
    const taskMerge = tasks.find((t) => t.taskKey === 'merge')
    assert.equal(taskA.status, 'ready')
    assert.equal(taskB.status, 'ready')
    assert.equal(taskMerge.status, 'pending')

    // 派发 A
    const dispA = dispatchOrchTask(taskA.id, { dispatchId: 'disp-a-1' })
    assert.equal(dispA.status, 'dispatched')
    assert.equal(dispA.activeDispatchId, 'disp-a-1')
    assert.equal(dispA.attemptCount, 1)
    assert.ok(dispA.lastHeartbeatAt)

    // stale_dispatch 拦截，不破坏状态
    const staleRes = settleOrchDispatch(taskA.id, {
      dispatchId: 'disp-wrong',
      ok: true,
      result: 'should ignore',
    })
    assert.equal(staleRes.ok, false)
    assert.equal(staleRes.stale, true)
    assert.equal(staleRes.reason, 'stale_dispatch')
    assert.equal(staleRes.task.status, 'dispatched')
    assert.equal(staleRes.task.activeDispatchId, 'disp-a-1')

    // 正常结算 A，merge 仍需等待 B
    const settleA = settleOrchDispatch(taskA.id, {
      dispatchId: 'disp-a-1',
      ok: true,
      result: 'A done',
    })
    assert.equal(settleA.ok, true)
    assert.equal(settleA.task.status, 'completed')
    assert.equal(settleA.newlyReadyTasks.length, 0)
    assert.equal(settleA.run.status, 'running')

    // 派发并结算 B，自动解锁 merge
    dispatchOrchTask(taskB.id, { dispatchId: 'disp-b-1' })
    const settleB = settleOrchDispatch(taskB.id, {
      dispatchId: 'disp-b-1',
      ok: true,
      result: 'B done',
    })
    assert.equal(settleB.newlyReadyTasks.length, 1)
    assert.equal(settleB.newlyReadyTasks[0].taskKey, 'merge')
    assert.equal(settleB.newlyReadyTasks[0].status, 'ready')

    // 派发并结算 merge，整个 Run 变为 completed
    dispatchOrchTask(taskMerge.id, { dispatchId: 'disp-m-1' })
    const settleM = settleOrchDispatch(taskMerge.id, {
      dispatchId: 'disp-m-1',
      ok: true,
      result: 'all done',
    })
    assert.equal(settleM.run.status, 'completed')

    const detail = getOrchRunDetail(run.id)
    assert.equal(detail.tasks.length, 3)
    const doneMsgs = detail.messages.filter((m) => m.type === 'worker_done')
    assert.equal(doneMsgs.length, 3)
  })

  // 3. 连续失败触发 circuit_broken 熔断与 urgent escalation，以及 retryOrchTask 恢复
  test('连续失败触发熔断与 urgent escalation，retryOrchTask 恢复 ready', () => {
    const { run, tasks } = createOrchRun({
      coordinatorBotId: 'bot-coord',
      objective: '熔断与重试',
      tasks: [{ taskKey: 'flaky', botId: 'bot-w', maxAttempts: 2 }],
    })
    const task = tasks[0]

    // 第 1 次失败 -> failed
    dispatchOrchTask(task.id, { dispatchId: 'd1' })
    const r1 = settleOrchDispatch(task.id, { dispatchId: 'd1', ok: false, error: 'err1' })
    assert.equal(r1.circuitBroken, false)
    assert.equal(r1.task.status, 'failed')
    assert.equal(r1.run.status, 'failed')

    // 重试 -> ready
    const retry1 = retryOrchTask(task.id)
    assert.equal(retry1.task.status, 'ready')
    assert.equal(retry1.task.maxAttempts, 2)
    assert.equal(retry1.run.status, 'running')

    // 第 2 次失败 -> 达到 maxAttempts=2，触发 circuit_broken + urgent escalation
    dispatchOrchTask(task.id, { dispatchId: 'd2' })
    const r2 = settleOrchDispatch(task.id, { dispatchId: 'd2', ok: false, error: 'err2' })
    assert.equal(r2.circuitBroken, true)
    assert.equal(r2.task.status, 'circuit_broken')
    assert.equal(r2.run.status, 'failed')

    const detail = getOrchRunDetail(run.id)
    const escalations = detail.messages.filter(
      (m) => m.type === 'escalation' && m.priority === 'urgent',
    )
    assert.equal(escalations.length, 1)
    assert.equal(escalations[0].payload.reason, 'circuit_broken')

    // 人工重试 circuit_broken -> 自动 maxAttempts + 1 并恢复 ready
    const retry2 = retryOrchTask(task.id)
    assert.equal(retry2.task.status, 'ready')
    assert.equal(retry2.task.maxAttempts, 3)
    assert.equal(retry2.task.error, '')
    assert.equal(retry2.run.status, 'running')
  })

  // 4. Decision Gate：精准阻塞当前分支不影响并行分支；resolve 解锁下游；超期自动 timeout
  test('Decision Gate 分支阻塞、解决解锁下游与超期 timeout', () => {
    const { run, tasks } = createOrchRun({
      coordinatorBotId: 'bot-coord',
      objective: 'Gate 测试',
      tasks: [
        { taskKey: 'gated', botId: 'bot-1' },
        { taskKey: 'parallel', botId: 'bot-2' },
        { taskKey: 'after_gated', botId: 'bot-3', dependsOn: ['gated'] },
      ],
    })
    const gated = tasks.find((t) => t.taskKey === 'gated')
    const parallel = tasks.find((t) => t.taskKey === 'parallel')

    // 在 gated 上开启 Gate，parallel 仍为 ready，Run 保持 running
    const opened = openOrchGate({
      runId: run.id,
      taskId: gated.id,
      title: '确认方案',
      question: '选 A 还是 B？',
      options: ['A', 'B'],
      deadlineAt: '2026-12-18T12:00:00.000Z',
    })
    assert.equal(opened.gate.status, 'pending')
    assert.equal(opened.task.status, 'blocked')
    assert.equal(opened.run.status, 'running')

    // parallel 分支不受影响，可正常派发并完成
    dispatchOrchTask(parallel.id, { dispatchId: 'p1' })
    const pDone = settleOrchDispatch(parallel.id, { dispatchId: 'p1', ok: true, result: 'ok' })
    // parallel 完成后，只剩 blocked 的 gated 和 pending 的 after_gated -> Run 变为 blocked
    assert.equal(pDone.run.status, 'blocked')

    // 解决 Gate 并直接置为 completed -> 自动解锁 after_gated
    const resolved = resolveOrchGate(opened.gate.id, {
      resolution: '选 A',
      resolvedBy: 'owner',
      nextTaskStatus: 'completed',
    })
    assert.equal(resolved.gate.status, 'resolved')
    assert.equal(resolved.gate.resolvedBy, 'owner')
    assert.equal(resolved.task.status, 'completed')
    assert.equal(resolved.newlyReadyTasks.length, 1)
    assert.equal(resolved.newlyReadyTasks[0].taskKey, 'after_gated')
    assert.equal(resolved.run.status, 'running')

    // 单独测试超期 Gate 自动 timeout
    const afterGated = tasks.find((t) => t.taskKey === 'after_gated')
    const g2 = openOrchGate({
      runId: run.id,
      taskId: afterGated.id,
      title: '会超期的门',
      deadlineAt: '2026-12-18T12:00:00.000Z',
      now: '2026-12-18T11:00:00.000Z',
    })
    const adv = advanceOrchRun(run.id, { now: '2026-12-18T12:05:00.000Z' })
    assert.equal(adv.timedOutGates.length, 1)
    assert.equal(adv.timedOutGates[0].id, g2.gate.id)
    assert.equal(adv.timedOutGates[0].status, 'timeout')

    const detail = getOrchRunDetail(run.id)
    const timeoutEsc = detail.messages.filter(
      (m) => m.type === 'escalation' && m.payload.reason === 'gate_timeout',
    )
    assert.equal(timeoutEsc.length, 1)
  })

  // 5. 心跳与超时升级（含防重复刷屏）
  test('recordHeartbeat 与 checkStaleDispatchesAndEscalate 超时升级与防刷屏', () => {
    const { run, tasks } = createOrchRun({
      coordinatorBotId: 'bot-coord',
      objective: '心跳测试',
      tasks: [{ taskKey: 'worker1', botId: 'bot-w1' }],
    })
    const t1 = tasks[0]
    const t0 = '2026-12-18T10:00:00.000Z'
    dispatchOrchTask(t1.id, { dispatchId: 'hb-disp-1', now: t0 })

    // 错误 dispatchId 心跳被拦截
    const badHb = recordHeartbeat(t1.id, { dispatchId: 'wrong', note: 'hi', now: t0 })
    assert.equal(badHb.ok, false)
    assert.equal(badHb.stale, true)

    // 正常心跳
    const t1Iso = '2026-12-18T10:01:00.000Z'
    const goodHb = recordHeartbeat(t1.id, { dispatchId: 'hb-disp-1', note: 'step 1', now: t1Iso })
    assert.equal(goodHb.ok, true)
    assert.equal(goodHb.task.lastHeartbeatAt, t1Iso)
    assert.equal(goodHb.message.type, 'heartbeat')

    // 未超时不告警
    const check1 = checkStaleDispatchesAndEscalate({
      runId: run.id,
      timeoutMs: 120_000,
      now: '2026-12-18T10:02:00.000Z',
    })
    assert.equal(check1.staleTasks.length, 0)
    assert.equal(check1.escalatedMessages.length, 0)

    // 超时 3 分钟触发告警
    const check2 = checkStaleDispatchesAndEscalate({
      runId: run.id,
      timeoutMs: 120_000,
      now: '2026-12-18T10:04:00.000Z',
    })
    assert.equal(check2.staleTasks.length, 1)
    assert.equal(check2.escalatedMessages.length, 1)
    assert.equal(check2.escalatedMessages[0].type, 'escalation')

    // 再次扫描不重复刷屏
    const check3 = checkStaleDispatchesAndEscalate({
      runId: run.id,
      timeoutMs: 120_000,
      now: '2026-12-18T10:06:00.000Z',
    })
    assert.equal(check3.staleTasks.length, 1)
    assert.equal(check3.escalatedMessages.length, 0)
  })

  // 6. 收件箱代际防脑裂
  test('bumpOrchRunGeneration 将旧代际 outstanding 消息置为 fenced', () => {
    const { run } = createOrchRun({
      coordinatorBotId: 'bot-coord',
      objective: '代际防脑裂',
      tasks: [{ taskKey: 't1', botId: 'bot-1' }],
    })

    const m1 = postOrchMessage({ runId: run.id, type: 'status', payload: { seq: 1 } })
    const m2 = postOrchMessage({ runId: run.id, type: 'question', priority: 'high', payload: { seq: 2 } })
    assert.equal(m1.consumerGeneration, 1)
    assert.equal(m1.deliveryStatus, 'outstanding')

    // 先 ack m1
    const ack1 = ackOrchMessage(m1.id, { consumerGeneration: 1 })
    assert.equal(ack1.ok, true)
    assert.equal(ack1.message.deliveryStatus, 'acknowledged')
    assert.ok(ack1.message.ackedAt)

    // 递增代际 -> m2 (outstanding) 被标为 fenced，m1 (acknowledged) 保持不变
    const bumped = bumpOrchRunGeneration(run.id)
    assert.equal(bumped.run.consumerGeneration, 2)
    assert.equal(bumped.fencedCount, 1)

    // 尝试 ack 已被 fenced 的 m2 -> 拒绝
    const ack2 = ackOrchMessage(m2.id, { consumerGeneration: 1 })
    assert.equal(ack2.ok, false)
    assert.equal(ack2.fenced, true)

    // 新代际消息正常投递与 ack
    const m3 = postOrchMessage({ runId: run.id, type: 'status', payload: { seq: 3 } })
    assert.equal(m3.consumerGeneration, 2)
    const ack3 = ackOrchMessage(m3.id, { consumerGeneration: 2 })
    assert.equal(ack3.ok, true)
    assert.equal(ack3.message.deliveryStatus, 'acknowledged')

    // listOrchRuns 摘要验证
    const runs = listOrchRuns({ limit: 20 })
    assert.ok(runs.length >= 5)
    assert.ok(runs[0].taskSummary && typeof runs[0].taskSummary.total === 'number')
  })

  // 7. 编排器集成：runBotDag 落库 orch_runs/orch_tasks + 巡检 + StudioToolBridge + REST API 契约
  await test('runBotDag 持久编排、巡检、工具桥与 4 个 REST 契约', async () => {
    const { runBotDag, runOrchPatrolOnce, startOrchPatrol, stopOrchPatrol } = await import(
      './server/bot-orchestrator.mjs'
    )
    const { subscribeBotEvents } = await import('./server/bot-event-bus.mjs')
    const { createBotItem } = await import('./server/bot-db.mjs')
    const { listAllExperts } = await import('./server/experts.mjs')
    const { StudioToolBridge } = await import('./server/studio-tool-bridge.mjs')
    const botId = listAllExperts()[0]?.id || 'expert-omni'
    const testItem = createBotItem({ title: '轨道 2 端到端 DAG 测试工单', ownerBotId: botId })

    const orchEvents = []
    const unsub = subscribeBotEvents((ev) => {
      if (ev.eventType === 'orch.updated') orchEvents.push(ev)
    })

    let dagRes
    try {
      dagRes = await runBotDag({
        itemId: testItem.id,
        objective: '轨道 2 端到端 DAG 测试',
        tasks: [
          { id: 'step_a', botId, task: '执行 A' },
          { id: 'step_b', botId, task: '执行 B', dependsOn: ['step_a'] },
        ],
        runTurn: async ({ task }) => ({
          ok: true,
          output: `完成:${task}`,
        }),
      })
    } finally {
      unsub()
    }

    assert.equal(dagRes.ok, true)
    assert.ok(dagRes.runId)
    assert.ok(orchEvents.length >= 2, 'runBotDag 应广播 orch.updated SSE')

    const dagDetail = getOrchRunDetail(dagRes.runId)
    assert.equal(dagDetail.run.status, 'completed')
    assert.equal(dagDetail.run.itemId, testItem.id)
    assert.equal(dagDetail.tasks.length, 2)
    assert.ok(dagDetail.tasks.every((t) => t.status === 'completed'))

    // StudioToolBridge: open_decision_gate & post_orch_message
    const { run: gateRun, tasks: gateTasks } = createOrchRun({
      itemId: 888,
      coordinatorBotId: botId,
      objective: '工具桥与 REST 测试',
      tasks: [
        { taskKey: 't_gate', botId, prompt: '等待拍板' },
        { taskKey: 't_fail', botId, prompt: '失败重试' },
      ],
    })
    const bridge = new StudioToolBridge({
      root: process.cwd(),
      baseUrl: 'http://127.0.0.1:0',
      internalToken: 'tok',
    })
    const gateEvents = []
    const unsubGate = subscribeBotEvents((ev) => {
      if (ev.eventType === 'orch.updated') gateEvents.push(ev)
    })
    let openedGateId = ''
    try {
      const openRes = await bridge.invoke(
        'open_decision_gate',
        {
          runId: gateRun.id,
          taskId: gateTasks[0].id,
          title: '确认导出格式',
          question: '导出 MP4 还是 MOV？',
          options: ['MP4', 'MOV'],
          deadlineMs: 60_000,
        },
        { sessionId: 'sess-bridge-test' },
      )
      assert.equal(openRes.ok, true)
      assert.equal(openRes.gate.status, 'pending')
      assert.equal(openRes.task.status, 'blocked')
      openedGateId = openRes.gate.id

      const postRes = await bridge.invoke(
        'post_orch_message',
        {
          runId: gateRun.id,
          taskId: gateTasks[0].id,
          type: 'question',
          priority: 'high',
          content: '请确认导出码率',
        },
        { sessionId: 'sess-bridge-test' },
      )
      assert.equal(postRes.ok, true)
      assert.equal(postRes.message.type, 'question')
      assert.equal(postRes.message.payload.content, '请确认导出码率')
    } finally {
      unsubGate()
    }
    assert.ok(gateEvents.length >= 2, 'open_decision_gate 与 post_orch_message 应广播 orch.updated SSE')

    // 让 t_fail 失败一次，便于测试 retry 接口
    dispatchOrchTask(gateTasks[1].id, { dispatchId: 'disp-fail-1' })
    settleOrchDispatch(gateTasks[1].id, { dispatchId: 'disp-fail-1', ok: false, error: 'mock err' })

    // 巡检定时器启停与单次巡检
    const stopPatrol = startOrchPatrol({ intervalMs: 60_000 })
    const patrolRes = runOrchPatrolOnce({ timeoutMs: 120_000 })
    assert.equal(patrolRes.ok, true)
    stopPatrol()
    stopOrchPatrol()

    // 若 server-build/app.mjs 已构建，直接起临时 HTTP 服务验证 4 个 REST 契约
    const appBundlePath = path.resolve('./server-build/app.mjs')
    if (fs.existsSync(appBundlePath)) {
      const { createAppHandler } = await import(appBundlePath)
      const handler = createAppHandler({ root: process.cwd() })
      const srv = http.createServer((req, res) => {
        handler(req, res, () => {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, message: 'not found' }))
        })
      })
      await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve))
      const base = `http://127.0.0.1:${srv.address().port}`
      try {
        // 1. GET /api/bots/orch/runs?itemId=888
        const r1 = await fetch(`${base}/api/bots/orch/runs?itemId=888`)
        assert.equal(r1.status, 200)
        const d1 = await r1.json()
        assert.equal(d1.ok, true)
        assert.ok(Array.isArray(d1.runs) && d1.runs.some((r) => r.id === gateRun.id))

        // 2. GET /api/bots/orch/runs/:runId & 404
        const r2 = await fetch(`${base}/api/bots/orch/runs/${gateRun.id}`)
        assert.equal(r2.status, 200)
        const d2 = await r2.json()
        assert.equal(d2.ok, true)
        assert.equal(d2.run.id, gateRun.id)
        assert.equal(d2.tasks.length, 2)
        assert.equal(d2.gates.length, 1)
        assert.ok(d2.messages.length >= 2)

        const r404 = await fetch(`${base}/api/bots/orch/runs/orun_not_exists`)
        assert.equal(r404.status, 404)

        // 3. POST /api/bots/orch/gates/:gateId/resolve
        const r3 = await fetch(`${base}/api/bots/orch/gates/${openedGateId}/resolve`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ resolution: 'MP4', resolvedBy: 'owner', nextTaskStatus: 'completed' }),
        })
        assert.equal(r3.status, 200)
        const d3 = await r3.json()
        assert.equal(d3.ok, true)
        assert.equal(d3.gate.status, 'resolved')
        assert.equal(d3.gate.resolution, 'MP4')
        assert.equal(d3.run.id, gateRun.id)

        // 4. POST /api/bots/orch/tasks/:taskId/retry
        const r4 = await fetch(`${base}/api/bots/orch/tasks/${gateTasks[1].id}/retry`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
        assert.equal(r4.status, 200)
        const d4 = await r4.json()
        assert.equal(d4.ok, true)
        assert.equal(d4.task.id, gateTasks[1].id)
        assert.equal(d4.run.id, gateRun.id)
      } finally {
        await new Promise((resolve) => srv.close(resolve))
      }
    }
  })

  console.log(`\nALL ${passed} TESTS PASSED.`)
} finally {
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
