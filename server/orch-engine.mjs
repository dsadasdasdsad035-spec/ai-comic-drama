/**
 * Orchestration 五大原语持久状态机引擎：
 * 1. DAG Run & Task 状态机（createOrchRun / advanceOrchRun / listOrchRuns / getOrchRunDetail）
 * 2. Dispatch & Settle 幂等结算与熔断（dispatchOrchTask / settleOrchDispatch / retryOrchTask）
 * 3. Decision Gate 分支阻塞与超时升级（openOrchGate / resolveOrchGate）
 * 4. Heartbeat 心跳与超时告警（recordHeartbeat / checkStaleDispatchesAndEscalate）
 * 5. Inbox 收件箱与代际防脑裂（postOrchMessage / ackOrchMessage / bumpOrchRunGeneration）
 */
import crypto from 'node:crypto'
import {
  getBotDb,
  mapOrchGateRow,
  mapOrchMessageRow,
  mapOrchRunRow,
  mapOrchTaskRow,
  withBotDbTransaction,
} from './bot-db.mjs'

const VALID_RUN_STATUSES = new Set(['running', 'blocked', 'completed', 'failed', 'cancelled'])
const VALID_MESSAGE_TYPES = new Set([
  'worker_done',
  'heartbeat',
  'escalation',
  'question',
  'decision_gate',
  'status',
])
const VALID_PRIORITIES = new Set(['normal', 'high', 'urgent'])

function nowIso(now) {
  if (!now) return new Date().toISOString()
  if (now instanceof Date) return now.toISOString()
  const ms = typeof now === 'number' ? now : Date.parse(String(now))
  if (Number.isFinite(ms)) return new Date(ms).toISOString()
  return new Date().toISOString()
}

function toMs(val) {
  if (val == null || val === '') return NaN
  if (typeof val === 'number') return val
  if (val instanceof Date) return val.getTime()
  return Date.parse(String(val))
}

function genId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
}

function validateTaskDag(tasks) {
  const keySet = new Set()
  const depMap = new Map()

  for (const raw of tasks) {
    const key = String(raw?.taskKey ?? raw?.key ?? '').trim()
    if (!key) {
      throw new Error('Task 缺少 taskKey')
    }
    if (keySet.has(key)) {
      throw new Error(`重复的 taskKey: ${key}`)
    }
    keySet.add(key)
    const deps = Array.isArray(raw?.dependsOn)
      ? [...new Set(raw.dependsOn.map((d) => String(d || '').trim()).filter(Boolean))]
      : []
    depMap.set(key, deps)
  }

  for (const [key, deps] of depMap.entries()) {
    for (const dep of deps) {
      if (dep === key) {
        throw new Error(`检测到自依赖环: ${key} -> ${key}`)
      }
      if (!keySet.has(dep)) {
        throw new Error(`Task "${key}" 依赖了不存在的 taskKey: "${dep}"`)
      }
    }
  }

  // 三色 DFS 检测环依赖：0=未访问, 1=访问中, 2=已完成
  const state = new Map()
  const visit = (node, stack) => {
    const st = state.get(node) || 0
    if (st === 1) {
      const idx = stack.indexOf(node)
      const cycle = [...stack.slice(idx), node].join(' -> ')
      throw new Error(`检测到循环依赖: ${cycle}`)
    }
    if (st === 2) return
    state.set(node, 1)
    stack.push(node)
    for (const dep of depMap.get(node) || []) {
      visit(dep, stack)
    }
    stack.pop()
    state.set(node, 2)
  }

  for (const key of keySet) {
    if ((state.get(key) || 0) === 0) {
      visit(key, [])
    }
  }

  return depMap
}

function insertMessageTx(
  db,
  {
    runId,
    taskId = null,
    dispatchId = null,
    type = 'status',
    priority = 'normal',
    senderBotId = '',
    recipientBotId = '',
    payload = {},
    consumerGeneration,
    createdAt,
  },
) {
  const msgType = VALID_MESSAGE_TYPES.has(type) ? type : 'status'
  const msgPriority = VALID_PRIORITIES.has(priority) ? priority : 'normal'
  let gen = consumerGeneration
  if (gen == null) {
    const runRow = db.prepare('SELECT consumer_generation FROM orch_runs WHERE id = ?').get(runId)
    gen = Number(runRow?.consumer_generation ?? 1)
  }
  const id = genId('omsg')
  const ts = nowIso(createdAt)
  const cleanPayload = payload && typeof payload === 'object' ? payload : { value: payload }
  db.prepare(
    `INSERT INTO orch_messages (
      id, run_id, task_id, dispatch_id, type, priority,
      sender_bot_id, recipient_bot_id, payload_json,
      delivery_status, consumer_generation, created_at, acked_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'outstanding', ?, ?, NULL)`,
  ).run(
    id,
    runId,
    taskId == null ? null : String(taskId),
    dispatchId == null ? null : String(dispatchId),
    msgType,
    msgPriority,
    String(senderBotId || ''),
    String(recipientBotId || ''),
    JSON.stringify(cleanPayload),
    Number(gen),
    ts,
  )
  const row = db.prepare('SELECT * FROM orch_messages WHERE id = ?').get(id)
  return mapOrchMessageRow(row)
}

function advanceOrchRunTx(db, runId, { now } = {}) {
  const runRow = db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(runId)
  if (!runRow) {
    throw new Error(`Run 不存在: ${runId}`)
  }
  const ts = nowIso(now)
  const nowMs = toMs(ts)

  // 1. 检查超期 pending Gate，自动置为 timeout 并写 escalation 消息
  const pendingGates = db
    .prepare("SELECT * FROM orch_gates WHERE run_id = ? AND status = 'pending'")
    .all(runId)
  const timedOutGates = []
  for (const g of pendingGates) {
    if (g.deadline_at && Number.isFinite(toMs(g.deadline_at)) && toMs(g.deadline_at) <= nowMs) {
      db.prepare("UPDATE orch_gates SET status = 'timeout', updated_at = ? WHERE id = ?").run(
        ts,
        g.id,
      )
      const updatedGate = mapOrchGateRow(
        db.prepare('SELECT * FROM orch_gates WHERE id = ?').get(g.id),
      )
      timedOutGates.push(updatedGate)
      insertMessageTx(db, {
        runId,
        taskId: g.task_id,
        type: 'escalation',
        priority: 'high',
        senderBotId: 'system',
        recipientBotId: String(runRow.coordinator_bot_id || ''),
        payload: {
          reason: 'gate_timeout',
          gateId: g.id,
          title: String(g.title || ''),
          deadlineAt: g.deadline_at,
        },
        consumerGeneration: Number(runRow.consumer_generation ?? 1),
        createdAt: ts,
      })
    }
  }

  // 2. 扫描所有 pending Task：若 dependsOn 中所有上游 taskKey 均已 completed，自动推进为 ready
  const allTaskRows = db
    .prepare('SELECT * FROM orch_tasks WHERE run_id = ? ORDER BY created_at ASC')
    .all(runId)
  const allTasks = allTaskRows.map(mapOrchTaskRow)
  const completedKeys = new Set(
    allTasks.filter((t) => t.status === 'completed').map((t) => t.taskKey),
  )

  const newlyReadyTasks = []
  for (const t of allTasks) {
    if (t.status !== 'pending') continue
    const allDepsDone = t.dependsOn.every((depKey) => completedKeys.has(depKey))
    if (allDepsDone) {
      db.prepare("UPDATE orch_tasks SET status = 'ready', updated_at = ? WHERE id = ?").run(
        ts,
        t.id,
      )
      const updatedTask = mapOrchTaskRow(
        db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(t.id),
      )
      newlyReadyTasks.push(updatedTask)
      t.status = 'ready'
    }
  }

  // 3. 汇总更新 Run 状态
  const remainingPendingGates = db
    .prepare("SELECT COUNT(*) AS cnt FROM orch_gates WHERE run_id = ? AND status = 'pending'")
    .get(runId)
  const hasPendingGate = Number(remainingPendingGates?.cnt || 0) > 0

  let nextRunStatus = String(runRow.status || 'running')
  if (nextRunStatus !== 'cancelled') {
    const total = allTasks.length
    const completedCount = allTasks.filter((t) => t.status === 'completed').length
    const activeCount = allTasks.filter(
      (t) => t.status === 'ready' || t.status === 'dispatched',
    ).length
    const blockedCount = allTasks.filter((t) => t.status === 'blocked').length
    const failedCount = allTasks.filter(
      (t) => t.status === 'failed' || t.status === 'circuit_broken',
    ).length

    if (total > 0 && completedCount === total) {
      nextRunStatus = 'completed'
    } else if ((blockedCount > 0 || hasPendingGate) && activeCount === 0) {
      nextRunStatus = 'blocked'
    } else if (failedCount > 0 && activeCount === 0) {
      nextRunStatus = 'failed'
    } else {
      nextRunStatus = 'running'
    }
  }

  db.prepare('UPDATE orch_runs SET status = ?, updated_at = ? WHERE id = ?').run(
    nextRunStatus,
    ts,
    runId,
  )
  const updatedRun = mapOrchRunRow(db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(runId))

  return {
    run: updatedRun,
    newlyReadyTasks,
    timedOutGates,
  }
}

export function createOrchRun({
  itemId = null,
  groupId = '',
  coordinatorBotId = '',
  objective = '',
  tasks = [],
} = {}) {
  if (!Array.isArray(tasks)) {
    throw new Error('tasks 必须是数组')
  }
  const depMap = validateTaskDag(tasks)

  return withBotDbTransaction((db) => {
    const runId = genId('orun')
    const ts = nowIso()
    db.prepare(
      `INSERT INTO orch_runs (
        id, item_id, group_id, coordinator_bot_id, objective,
        status, consumer_generation, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'running', 1, ?, ?)`,
    ).run(
      runId,
      itemId == null ? null : Number(itemId),
      String(groupId || ''),
      String(coordinatorBotId || ''),
      String(objective || ''),
      ts,
      ts,
    )

    const createdTasks = []
    const insertTaskStmt = db.prepare(
      `INSERT INTO orch_tasks (
        id, run_id, task_key, title, bot_id, prompt,
        depends_on_json, status, active_dispatch_id,
        attempt_count, max_attempts, result, error,
        last_heartbeat_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, '', '', NULL, ?, ?)`,
    )

    for (const raw of tasks) {
      const taskKey = String(raw.taskKey ?? raw.key).trim()
      const deps = depMap.get(taskKey) || []
      const initialStatus = deps.length === 0 ? 'ready' : 'pending'
      const maxAttempts = Math.max(1, Number(raw.maxAttempts ?? 3) || 3)
      const taskId = genId('otask')
      insertTaskStmt.run(
        taskId,
        runId,
        taskKey,
        String(raw.title || taskKey),
        String(raw.botId || ''),
        String(raw.prompt || ''),
        JSON.stringify(deps),
        initialStatus,
        maxAttempts,
        ts,
        ts,
      )
      const row = db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(taskId)
      createdTasks.push(mapOrchTaskRow(row))
    }

    const run = mapOrchRunRow(db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(runId))
    return { run, tasks: createdTasks }
  })
}

export function listOrchRuns({ itemId, groupId, status, limit = 50 } = {}) {
  const db = getBotDb()
  const where = []
  const params = []

  if (itemId !== undefined && itemId !== null && itemId !== '') {
    where.push('item_id = ?')
    params.push(Number(itemId))
  }
  if (groupId !== undefined && groupId !== null && String(groupId).trim() !== '') {
    where.push('group_id = ?')
    params.push(String(groupId).trim())
  }
  if (status !== undefined && status !== null && VALID_RUN_STATUSES.has(String(status))) {
    where.push('status = ?')
    params.push(String(status))
  }

  const lim = Math.max(1, Math.min(500, Number(limit) || 50))
  const sql = `SELECT * FROM orch_runs${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT ?`
  const runRows = db.prepare(sql).all(...params, lim)

  const taskStatsStmt = db.prepare(
    'SELECT status, COUNT(*) AS cnt FROM orch_tasks WHERE run_id = ? GROUP BY status',
  )
  const pendingGateStmt = db.prepare(
    "SELECT COUNT(*) AS cnt FROM orch_gates WHERE run_id = ? AND status = 'pending'",
  )

  return runRows.map((row) => {
    const run = mapOrchRunRow(row)
    const statRows = taskStatsStmt.all(run.id)
    const counts = {
      total: 0,
      pending: 0,
      ready: 0,
      dispatched: 0,
      blocked: 0,
      completed: 0,
      failed: 0,
      circuitBroken: 0,
    }
    for (const s of statRows) {
      const cnt = Number(s.cnt || 0)
      counts.total += cnt
      if (s.status === 'circuit_broken') {
        counts.circuitBroken += cnt
      } else if (s.status in counts) {
        counts[s.status] += cnt
      }
    }
    const gateRow = pendingGateStmt.get(run.id)
    return {
      ...run,
      taskSummary: counts,
      pendingGates: Number(gateRow?.cnt || 0),
    }
  })
}

export function getOrchRunDetail(runId) {
  const rid = String(runId || '').trim()
  if (!rid) return null
  const db = getBotDb()
  const runRow = db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(rid)
  if (!runRow) return null
  const tasks = db
    .prepare('SELECT * FROM orch_tasks WHERE run_id = ? ORDER BY created_at ASC')
    .all(rid)
    .map(mapOrchTaskRow)
  const gates = db
    .prepare('SELECT * FROM orch_gates WHERE run_id = ? ORDER BY created_at ASC')
    .all(rid)
    .map(mapOrchGateRow)
  const messages = db
    .prepare('SELECT * FROM orch_messages WHERE run_id = ? ORDER BY created_at ASC')
    .all(rid)
    .map(mapOrchMessageRow)
  return {
    run: mapOrchRunRow(runRow),
    tasks,
    gates,
    messages,
  }
}

export function advanceOrchRun(runId, { now } = {}) {
  return withBotDbTransaction((db) => advanceOrchRunTx(db, String(runId || '').trim(), { now }))
}

export function dispatchOrchTask(taskId, { dispatchId, now } = {}) {
  const tid = String(taskId || '').trim()
  if (!tid) throw new Error('缺少 taskId')

  return withBotDbTransaction((db) => {
    const row = db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid)
    if (!row) throw new Error(`Task 不存在: ${tid}`)
    if (row.status !== 'ready') {
      throw new Error(`仅允许派发 ready 状态的 Task，当前状态为: ${row.status}`)
    }
    const did = String(dispatchId || '').trim() || genId('disp')
    const ts = nowIso(now)
    db.prepare(
      `UPDATE orch_tasks
       SET status = 'dispatched',
           active_dispatch_id = ?,
           attempt_count = attempt_count + 1,
           error = '',
           last_heartbeat_at = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(did, ts, ts, tid)

    db.prepare(
      "UPDATE orch_runs SET status = 'running', updated_at = ? WHERE id = ? AND status != 'cancelled'",
    ).run(ts, row.run_id)

    return mapOrchTaskRow(db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid))
  })
}

export function settleOrchDispatch(taskId, { dispatchId, ok, result = '', error = '', now } = {}) {
  const tid = String(taskId || '').trim()
  const did = String(dispatchId || '').trim()
  if (!tid) throw new Error('缺少 taskId')
  if (!did) throw new Error('缺少 dispatchId')

  return withBotDbTransaction((db) => {
    const row = db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid)
    if (!row) throw new Error(`Task 不存在: ${tid}`)

    // 强校验 active_dispatch_id === dispatchId，不匹配直接拒绝且绝不修改状态
    if (row.status !== 'dispatched' || row.active_dispatch_id !== did) {
      return {
        ok: false,
        stale: true,
        reason: 'stale_dispatch',
        task: mapOrchTaskRow(row),
      }
    }

    const runRow = db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(row.run_id)
    const ts = nowIso(now)

    if (ok) {
      db.prepare(
        `UPDATE orch_tasks
         SET status = 'completed',
             active_dispatch_id = NULL,
             result = ?,
             error = '',
             updated_at = ?
         WHERE id = ?`,
      ).run(String(result ?? ''), ts, tid)

      insertMessageTx(db, {
        runId: row.run_id,
        taskId: tid,
        dispatchId: did,
        type: 'worker_done',
        priority: 'normal',
        senderBotId: String(row.bot_id || ''),
        recipientBotId: String(runRow?.coordinator_bot_id || ''),
        payload: {
          taskKey: String(row.task_key),
          result: String(result ?? ''),
        },
        consumerGeneration: Number(runRow?.consumer_generation ?? 1),
        createdAt: ts,
      })

      const advanced = advanceOrchRunTx(db, row.run_id, { now: ts })
      const updatedTask = mapOrchTaskRow(db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid))
      return {
        ok: true,
        stale: false,
        circuitBroken: false,
        task: updatedTask,
        ...advanced,
      }
    }

    // 失败分支：检查是否达到 max_attempts 触发熔断
    const attemptCount = Number(row.attempt_count ?? 0)
    const maxAttempts = Number(row.max_attempts ?? 3)
    const circuitBroken = attemptCount >= maxAttempts
    const nextStatus = circuitBroken ? 'circuit_broken' : 'failed'
    const errText = String(error || 'dispatch_failed')

    db.prepare(
      `UPDATE orch_tasks
       SET status = ?,
           active_dispatch_id = NULL,
           error = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(nextStatus, errText, ts, tid)

    if (circuitBroken) {
      insertMessageTx(db, {
        runId: row.run_id,
        taskId: tid,
        dispatchId: did,
        type: 'escalation',
        priority: 'urgent',
        senderBotId: String(row.bot_id || 'system'),
        recipientBotId: String(runRow?.coordinator_bot_id || ''),
        payload: {
          reason: 'circuit_broken',
          taskKey: String(row.task_key),
          attemptCount,
          maxAttempts,
          error: errText,
        },
        consumerGeneration: Number(runRow?.consumer_generation ?? 1),
        createdAt: ts,
      })
    }

    const advanced = advanceOrchRunTx(db, row.run_id, { now: ts })
    const updatedTask = mapOrchTaskRow(db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid))
    return {
      ok: true,
      stale: false,
      circuitBroken,
      task: updatedTask,
      ...advanced,
    }
  })
}

export function retryOrchTask(taskId, { now } = {}) {
  const tid = String(taskId || '').trim()
  if (!tid) throw new Error('缺少 taskId')

  return withBotDbTransaction((db) => {
    const row = db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid)
    if (!row) throw new Error(`Task 不存在: ${tid}`)
    if (row.status !== 'failed' && row.status !== 'circuit_broken') {
      throw new Error(`仅允许重试 failed 或 circuit_broken 状态的 Task，当前状态为: ${row.status}`)
    }

    const attemptCount = Number(row.attempt_count ?? 0)
    let maxAttempts = Number(row.max_attempts ?? 3)
    if (attemptCount >= maxAttempts) {
      maxAttempts = attemptCount + 1
    }

    const ts = nowIso(now)
    db.prepare(
      `UPDATE orch_tasks
       SET status = 'ready',
           active_dispatch_id = NULL,
           error = '',
           last_heartbeat_at = NULL,
           max_attempts = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(maxAttempts, ts, tid)

    db.prepare(
      "UPDATE orch_runs SET status = 'running', updated_at = ? WHERE id = ? AND status != 'cancelled'",
    ).run(ts, row.run_id)

    const task = mapOrchTaskRow(db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid))
    const run = mapOrchRunRow(db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(row.run_id))
    return { task, run }
  })
}

export function openOrchGate({
  runId,
  taskId,
  title = '',
  question = '',
  options = [],
  deadlineAt = null,
  senderBotId = '',
  now,
} = {}) {
  const tid = String(taskId || '').trim()
  if (!tid) throw new Error('缺少 taskId')

  return withBotDbTransaction((db) => {
    const taskRow = db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid)
    if (!taskRow) throw new Error(`Task 不存在: ${tid}`)
    const rid = String(runId || taskRow.run_id || '').trim()
    if (rid !== taskRow.run_id) {
      throw new Error(`Task ${tid} 不属于 Run ${rid}`)
    }
    const runRow = db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(rid)
    if (!runRow) throw new Error(`Run 不存在: ${rid}`)

    const gateId = genId('ogate')
    const ts = nowIso(now)
    const cleanOptions = Array.isArray(options) ? options : []
    const cleanDeadline = deadlineAt == null || deadlineAt === '' ? null : nowIso(deadlineAt)

    db.prepare(
      `INSERT INTO orch_gates (
        id, run_id, task_id, title, question, options_json,
        status, resolution, resolved_by, deadline_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', '', '', ?, ?, ?)`,
    ).run(
      gateId,
      rid,
      tid,
      String(title || ''),
      String(question || ''),
      JSON.stringify(cleanOptions),
      cleanDeadline,
      ts,
      ts,
    )

    // 精准阻塞当前 Task 分支，不影响其他并行分支
    db.prepare("UPDATE orch_tasks SET status = 'blocked', updated_at = ? WHERE id = ?").run(ts, tid)

    insertMessageTx(db, {
      runId: rid,
      taskId: tid,
      dispatchId: taskRow.active_dispatch_id || null,
      type: 'decision_gate',
      priority: 'high',
      senderBotId: String(senderBotId || taskRow.bot_id || ''),
      recipientBotId: String(runRow.coordinator_bot_id || ''),
      payload: {
        gateId,
        title: String(title || ''),
        question: String(question || ''),
        options: cleanOptions,
        deadlineAt: cleanDeadline,
      },
      consumerGeneration: Number(runRow.consumer_generation ?? 1),
      createdAt: ts,
    })

    const advanced = advanceOrchRunTx(db, rid, { now: ts })
    const gate = mapOrchGateRow(db.prepare('SELECT * FROM orch_gates WHERE id = ?').get(gateId))
    const task = mapOrchTaskRow(db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid))
    return {
      gate,
      task,
      run: advanced.run,
    }
  })
}

export function resolveOrchGate(
  gateId,
  { resolution = '', resolvedBy = '', nextTaskStatus = 'ready', now } = {},
) {
  const gid = String(gateId || '').trim()
  if (!gid) throw new Error('缺少 gateId')

  return withBotDbTransaction((db) => {
    const gateRow = db.prepare('SELECT * FROM orch_gates WHERE id = ?').get(gid)
    if (!gateRow) throw new Error(`Gate 不存在: ${gid}`)
    if (gateRow.status === 'resolved') {
      throw new Error(`Gate 已解决: ${gid}`)
    }

    const ts = nowIso(now)
    db.prepare(
      `UPDATE orch_gates
       SET status = 'resolved',
           resolution = ?,
           resolved_by = ?,
           updated_at = ?
       WHERE id = ?`,
    ).run(String(resolution ?? ''), String(resolvedBy || ''), ts, gid)

    // 若该 Task 没有其他 pending Gate，则解除 blocked 状态
    const otherPending = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM orch_gates WHERE task_id = ? AND status = 'pending' AND id != ?",
      )
      .get(gateRow.task_id, gid)

    const targetStatus = nextTaskStatus === 'completed' ? 'completed' : 'ready'
    if (Number(otherPending?.cnt || 0) === 0) {
      if (targetStatus === 'completed') {
        db.prepare(
          `UPDATE orch_tasks
           SET status = 'completed',
               active_dispatch_id = NULL,
               result = CASE WHEN result = '' THEN ? ELSE result END,
               updated_at = ?
           WHERE id = ?`,
        ).run(String(resolution ?? ''), ts, gateRow.task_id)
      } else {
        db.prepare(
          `UPDATE orch_tasks
           SET status = 'ready',
               active_dispatch_id = NULL,
               updated_at = ?
           WHERE id = ?`,
        ).run(ts, gateRow.task_id)
      }
    }

    const runRow = db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(gateRow.run_id)
    insertMessageTx(db, {
      runId: gateRow.run_id,
      taskId: gateRow.task_id,
      type: 'decision_gate',
      priority: 'normal',
      senderBotId: String(resolvedBy || 'owner'),
      recipientBotId: String(runRow?.coordinator_bot_id || ''),
      payload: {
        action: 'resolved',
        gateId: gid,
        resolution: String(resolution ?? ''),
        resolvedBy: String(resolvedBy || ''),
        nextTaskStatus: targetStatus,
      },
      consumerGeneration: Number(runRow?.consumer_generation ?? 1),
      createdAt: ts,
    })

    const advanced = advanceOrchRunTx(db, gateRow.run_id, { now: ts })
    const gate = mapOrchGateRow(db.prepare('SELECT * FROM orch_gates WHERE id = ?').get(gid))
    const task = mapOrchTaskRow(
      db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(gateRow.task_id),
    )
    return {
      gate,
      task,
      run: advanced.run,
      newlyReadyTasks: advanced.newlyReadyTasks,
    }
  })
}

export function postOrchMessage({
  runId,
  taskId = null,
  dispatchId = null,
  type = 'status',
  priority = 'normal',
  senderBotId = '',
  recipientBotId = '',
  payload = {},
  consumerGeneration,
  now,
} = {}) {
  const rid = String(runId || '').trim()
  if (!rid) throw new Error('缺少 runId')
  return withBotDbTransaction((db) => {
    const runRow = db.prepare('SELECT id, consumer_generation FROM orch_runs WHERE id = ?').get(rid)
    if (!runRow) throw new Error(`Run 不存在: ${rid}`)
    return insertMessageTx(db, {
      runId: rid,
      taskId,
      dispatchId,
      type,
      priority,
      senderBotId,
      recipientBotId,
      payload,
      consumerGeneration:
        consumerGeneration == null ? Number(runRow.consumer_generation ?? 1) : Number(consumerGeneration),
      createdAt: now,
    })
  })
}

export function ackOrchMessage(messageId, { consumerGeneration, now } = {}) {
  const mid = String(messageId || '').trim()
  if (!mid) throw new Error('缺少 messageId')

  return withBotDbTransaction((db) => {
    const row = db.prepare('SELECT * FROM orch_messages WHERE id = ?').get(mid)
    if (!row) throw new Error(`Message 不存在: ${mid}`)

    if (row.delivery_status === 'fenced') {
      return {
        ok: false,
        fenced: true,
        reason: 'message_fenced',
        message: mapOrchMessageRow(row),
      }
    }

    if (
      consumerGeneration !== undefined &&
      consumerGeneration !== null &&
      Number(consumerGeneration) !== Number(row.consumer_generation)
    ) {
      return {
        ok: false,
        fenced: true,
        reason: 'generation_mismatch',
        message: mapOrchMessageRow(row),
      }
    }

    const ts = nowIso(now)
    db.prepare(
      "UPDATE orch_messages SET delivery_status = 'acknowledged', acked_at = ? WHERE id = ?",
    ).run(ts, mid)
    return {
      ok: true,
      fenced: false,
      message: mapOrchMessageRow(db.prepare('SELECT * FROM orch_messages WHERE id = ?').get(mid)),
    }
  })
}

export function bumpOrchRunGeneration(runId, { now } = {}) {
  const rid = String(runId || '').trim()
  if (!rid) throw new Error('缺少 runId')

  return withBotDbTransaction((db) => {
    const runRow = db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(rid)
    if (!runRow) throw new Error(`Run 不存在: ${rid}`)

    const nextGen = Number(runRow.consumer_generation ?? 1) + 1
    const ts = nowIso(now)
    db.prepare(
      'UPDATE orch_runs SET consumer_generation = ?, updated_at = ? WHERE id = ?',
    ).run(nextGen, ts, rid)

    const info = db
      .prepare(
        `UPDATE orch_messages
         SET delivery_status = 'fenced'
         WHERE run_id = ?
           AND delivery_status = 'outstanding'
           AND consumer_generation < ?`,
      )
      .run(rid, nextGen)

    const run = mapOrchRunRow(db.prepare('SELECT * FROM orch_runs WHERE id = ?').get(rid))
    return {
      run,
      fencedCount: Number(info.changes || 0),
    }
  })
}

export function recordHeartbeat(taskId, { dispatchId, note = '', now } = {}) {
  const tid = String(taskId || '').trim()
  const did = String(dispatchId || '').trim()
  if (!tid) throw new Error('缺少 taskId')
  if (!did) throw new Error('缺少 dispatchId')

  return withBotDbTransaction((db) => {
    const row = db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid)
    if (!row) throw new Error(`Task 不存在: ${tid}`)

    if (row.status !== 'dispatched' || row.active_dispatch_id !== did) {
      return {
        ok: false,
        stale: true,
        reason: 'stale_dispatch',
        task: mapOrchTaskRow(row),
      }
    }

    const ts = nowIso(now)
    db.prepare('UPDATE orch_tasks SET last_heartbeat_at = ?, updated_at = ? WHERE id = ?').run(
      ts,
      ts,
      tid,
    )

    const runRow = db.prepare('SELECT coordinator_bot_id, consumer_generation FROM orch_runs WHERE id = ?').get(row.run_id)
    const message = insertMessageTx(db, {
      runId: row.run_id,
      taskId: tid,
      dispatchId: did,
      type: 'heartbeat',
      priority: 'normal',
      senderBotId: String(row.bot_id || ''),
      recipientBotId: String(runRow?.coordinator_bot_id || ''),
      payload: {
        taskKey: String(row.task_key),
        note: String(note || ''),
      },
      consumerGeneration: Number(runRow?.consumer_generation ?? 1),
      createdAt: ts,
    })

    const task = mapOrchTaskRow(db.prepare('SELECT * FROM orch_tasks WHERE id = ?').get(tid))
    return {
      ok: true,
      stale: false,
      task,
      message,
    }
  })
}

export function checkStaleDispatchesAndEscalate({ timeoutMs = 120000, now, runId } = {}) {
  const ts = nowIso(now)
  const nowMs = toMs(ts)
  const threshold = Math.max(1, Number(timeoutMs) || 120000)

  return withBotDbTransaction((db) => {
    const rows = runId
      ? db
          .prepare("SELECT * FROM orch_tasks WHERE status = 'dispatched' AND run_id = ?")
          .all(String(runId).trim())
      : db.prepare("SELECT * FROM orch_tasks WHERE status = 'dispatched'").all()

    const staleTasks = []
    const escalatedMessages = []

    const checkExistingStmt = db.prepare(
      `SELECT id FROM orch_messages
       WHERE task_id = ?
         AND dispatch_id = ?
         AND type = 'escalation'
         AND payload_json LIKE '%"reason":"heartbeat_timeout"%'
       LIMIT 1`,
    )

    for (const row of rows) {
      const refTime = row.last_heartbeat_at || row.updated_at || row.created_at
      const refMs = toMs(refTime)
      if (!Number.isFinite(refMs)) continue
      const elapsedMs = nowMs - refMs
      if (elapsedMs < threshold) continue

      const task = mapOrchTaskRow(row)
      staleTasks.push({ task, elapsedMs })

      const existing = checkExistingStmt.get(row.id, row.active_dispatch_id || '')
      if (existing) continue

      const runRow = db
        .prepare('SELECT coordinator_bot_id, consumer_generation FROM orch_runs WHERE id = ?')
        .get(row.run_id)
      const msg = insertMessageTx(db, {
        runId: row.run_id,
        taskId: row.id,
        dispatchId: row.active_dispatch_id || null,
        type: 'escalation',
        priority: 'high',
        senderBotId: 'system',
        recipientBotId: String(runRow?.coordinator_bot_id || ''),
        payload: {
          reason: 'heartbeat_timeout',
          taskKey: String(row.task_key),
          lastHeartbeatAt: row.last_heartbeat_at,
          elapsedMs,
          timeoutMs: threshold,
        },
        consumerGeneration: Number(runRow?.consumer_generation ?? 1),
        createdAt: ts,
      })
      escalatedMessages.push(msg)
    }

    return {
      staleTasks,
      escalatedMessages,
    }
  })
}
