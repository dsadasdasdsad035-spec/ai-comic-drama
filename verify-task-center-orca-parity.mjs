/**
 * 任务中心 Orca Parity（P0 + P1 + P2）全量端到端验证脚本：
 * 1. P0：groupId / botId / keyword / cursor 分页筛选 + 群消息转 Item 来源字段写入
 * 2. P0：PATCH done/cancelled 409 item_has_open_work 拦截与 force+reason 强制关闭
 * 3. P1：links 持久化（PATCH 与 POST /links 增删改）
 * 4. P1：评论 attachments 持久化与详情流返回
 * 5. P1：POST /reassign 转派 + 系统时间线评论 + SSE item.updated
 * 6. P1：waiting 状态超时且无活跃 Wait 自动生成 check-back 巡检建议
 * 7. P2：同 Item 多并行 Needs you 问题（全部 delegations 排序返回 + 全部回答后才推进）
 * 8. P2：POST /seen 标记已读（hasUnread 置为 false + SSE item.updated）
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-task-center-parity-'))
process.env.SB_STATE_ROOT = tmpRoot

const { createAppHandler } = await import('./server-build/app.mjs')
const {
  closeBotDb,
  createBotDelegation,
  createBotGroupRow,
  insertBotGroupMessage,
  insertBotJob,
  listBotEventsAfter,
  upsertBotTriggerRow,
} = await import('./server/bot-db.mjs')
const { promoteGroupMessageToItem } = await import('./server/bot-group-chat.mjs')
const { replyToDelegatedTask } = await import('./server/bot-orchestrator.mjs')
const { runLookAroundNow, updateLookAroundConfig } = await import('./server/bot-look-around.mjs')

const app = createAppHandler({ root: process.cwd() })
const server = http.createServer(app)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const baseUrl = `http://127.0.0.1:${port}`

async function api(method, pathname, body) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  return { status: res.status, data }
}

function getLatestEventSeq() {
  const evs = listBotEventsAfter(0, { limit: 1000 })
  return evs.length ? evs[evs.length - 1].seq : 0
}

try {
  // 1. 群消息转 Item 自动写入 sourceGroupId & sourceSessionId
  const group = createBotGroupRow({
    id: 'grp-parity-1',
    name: '任务中心联调群',
    memberBotIds: ['director', 'editor'],
    defaultBotId: 'director',
    sessionId: 'group:grp-parity-1',
  })
  const gmsg = insertBotGroupMessage({
    groupId: group.id,
    senderKind: 'owner',
    senderId: 'owner',
    senderName: '主人',
    content: '请帮我把首页 Banner 优化一下，关键词 AlphaParity',
  })
  const promoted = promoteGroupMessageToItem({
    groupId: group.id,
    messageId: gmsg.id,
    ownerBotId: 'director',
  })
  assert.equal(promoted.ok, true)
  assert.equal(promoted.item.sourceGroupId, 'grp-parity-1')
  assert.equal(promoted.item.sourceSessionId, 'group:grp-parity-1')
  assert.equal(promoted.item.hasUnread, true)

  // 创建多条不同 bot / keyword 的 Item 用于筛选与游标分页
  const createdIds = [promoted.item.id]
  for (let i = 1; i <= 4; i++) {
    const r = await api('POST', '/api/bots/items', {
      title: `分页测试工单-${i} ${i % 2 === 0 ? 'AlphaParity' : 'BetaOther'}`,
      description: `描述 ${i}`,
      ownerBotId: i % 2 === 0 ? 'editor' : 'director',
      sourceGroupId: i === 2 ? 'grp-parity-1' : 'grp-other',
      sourceSessionId: i === 2 ? 'group:grp-parity-1' : 'group:grp-other',
    })
    assert.equal(r.status, 201)
    createdIds.push(r.data.item.id)
  }

  // 1.1 按 groupId 筛选
  const byGroup = await api('GET', '/api/bots/items?groupId=grp-parity-1')
  assert.equal(byGroup.status, 200)
  assert.equal(byGroup.data.total, 2)
  assert.equal(byGroup.data.items.length, 2)

  // 1.2 按 botId 筛选
  const byBot = await api('GET', '/api/bots/items?botId=editor')
  assert.equal(byBot.status, 200)
  assert.equal(byBot.data.total, 2)
  assert.ok(byBot.data.items.every((it) => it.ownerBotId === 'editor'))

  // 1.3 按 keyword 筛选
  const byKw = await api('GET', '/api/bots/items?keyword=alphaparity')
  assert.equal(byKw.status, 200)
  assert.equal(byKw.data.total, 3)

  // 1.4 cursor 分页
  const page1 = await api('GET', '/api/bots/items?limit=2')
  assert.equal(page1.status, 200)
  assert.equal(page1.data.items.length, 2)
  assert.equal(page1.data.hasMore, true)
  assert.ok(page1.data.nextCursor)
  const page2 = await api('GET', `/api/bots/items?limit=2&cursor=${encodeURIComponent(page1.data.nextCursor)}`)
  assert.equal(page2.status, 200)
  assert.equal(page2.data.items.length, 2)
  assert.equal(page2.data.hasMore, true)
  const page3 = await api('GET', `/api/bots/items?limit=2&cursor=${encodeURIComponent(page2.data.nextCursor)}`)
  assert.equal(page3.status, 200)
  assert.equal(page3.data.items.length, 1)
  assert.equal(page3.data.hasMore, false)
  assert.equal(page3.data.nextCursor, null)
  const allPagedIds = new Set([
    ...page1.data.items.map((x) => x.id),
    ...page2.data.items.map((x) => x.id),
    ...page3.data.items.map((x) => x.id),
  ])
  assert.equal(allPagedIds.size, 5, '游标分页应无重复无遗漏')
  console.log('PASS 1: groupId/botId/keyword/cursor 分页筛选与来源字段')

  // 2. 409 item_has_open_work 拦截与 force+reason 强制关闭
  const targetId = promoted.item.id
  insertBotJob({
    jobId: 'job-open-1',
    itemId: targetId,
    botId: 'director',
    task: '运行中的子任务',
    status: 'running',
  })
  createBotDelegation({
    taskId: 'del-open-1',
    jobId: 'job-open-1',
    itemId: targetId,
    botId: 'director',
    task: '追问任务',
    question: '是否确认发布？',
    options: ['确认', '取消'],
  })

  // 检查列表返回 openJobsCount / openDelegationsCount
  const listCheck = await api('GET', '/api/bots/items?groupId=grp-parity-1')
  const matchedItem = listCheck.data.items.find((x) => x.id === targetId)
  assert.equal(matchedItem.openJobsCount, 1)
  assert.equal(matchedItem.openDelegationsCount, 1)

  // PATCH done -> 409
  const blockDone = await api('PATCH', `/api/bots/items/${targetId}`, { status: 'done' })
  assert.equal(blockDone.status, 409)
  assert.equal(blockDone.data.error, 'item_has_open_work')
  assert.equal(blockDone.data.openJobs.length, 1)
  assert.equal(blockDone.data.openDelegations.length, 1)

  // PATCH cancelled -> 409
  const blockCancel = await api('PATCH', `/api/bots/items/${targetId}`, { status: 'cancelled' })
  assert.equal(blockCancel.status, 409)
  assert.equal(blockCancel.data.error, 'item_has_open_work')

  // force: true + reason -> 200 并写入系统评论
  const forceClose = await api('PATCH', `/api/bots/items/${targetId}`, {
    status: 'cancelled',
    force: true,
    reason: '需求已变更，主人决定提前终止',
  })
  assert.equal(forceClose.status, 200)
  assert.equal(forceClose.data.item.status, 'cancelled')
  const afterCloseDetail = await api('GET', `/api/bots/items/${targetId}`)
  assert.ok(
    afterCloseDetail.data.comments.some(
      (c) => c.authorKind === 'system' && c.body.includes('需求已变更，主人决定提前终止'),
    ),
    '强制关闭应写入系统评论记录原因',
  )
  console.log('PASS 2: 409 item_has_open_work 拦截与 force+reason 强制关闭')

  // 3. links 持久化（PATCH 与 POST /links）
  const linkItemId = createdIds[1]
  const patchLinks = await api('PATCH', `/api/bots/items/${linkItemId}`, {
    links: [
      { id: 'lnk-1', kind: 'artifact', label: '设计稿', target: 'art-001', status: 'ready' },
    ],
  })
  assert.equal(patchLinks.status, 200)
  assert.equal(patchLinks.data.item.links.length, 1)
  assert.equal(patchLinks.data.item.links[0].kind, 'artifact')

  const addLink = await api('POST', `/api/bots/items/${linkItemId}/links`, {
    add: { id: 'lnk-2', kind: 'url', label: 'PR #42', target: 'https://example.com/pr/42' },
  })
  assert.equal(addLink.status, 200)
  assert.equal(addLink.data.item.links.length, 2)

  const rmLink = await api('POST', `/api/bots/items/${linkItemId}/links`, {
    removeIds: ['lnk-1'],
  })
  assert.equal(rmLink.status, 200)
  assert.equal(rmLink.data.item.links.length, 1)
  assert.equal(rmLink.data.item.links[0].id, 'lnk-2')
  console.log('PASS 3: links 持久化与 POST /links 增删改')

  // 4. 评论 attachments
  const postComment = await api('POST', `/api/bots/items/${linkItemId}/comments`, {
    authorKind: 'owner',
    authorId: 'owner',
    body: '附上验收截图',
    attachments: [
      {
        id: 'att-1',
        filename: 'preview.png',
        mimeType: 'image/png',
        url: '/project-assets/demo/preview.png',
        sizeBytes: 20480,
      },
    ],
  })
  assert.equal(postComment.status, 201)
  assert.equal(postComment.data.comment.attachments.length, 1)
  assert.equal(postComment.data.comment.attachments[0].filename, 'preview.png')
  const detailWithAtt = await api('GET', `/api/bots/items/${linkItemId}`)
  assert.equal(detailWithAtt.data.comments[0].attachments[0].id, 'att-1')
  console.log('PASS 4: 评论 attachments 持久化与详情返回')

  // 5. POST /reassign 转派
  const beforeReassignSeq = getLatestEventSeq()
  const reassigned = await api('POST', `/api/bots/items/${linkItemId}/reassign`, {
    botId: 'qa-bot',
    reason: '交由 QA 复核',
  })
  assert.equal(reassigned.status, 200)
  assert.equal(reassigned.data.item.ownerBotId, 'qa-bot')
  assert.ok(reassigned.data.comment.body.includes('交由 QA 复核'))
  assert.ok(
    listBotEventsAfter(beforeReassignSeq, { limit: 50 }).some(
      (e) => e.eventType === 'item.updated' && e.itemId === linkItemId,
    ),
    '转派应推送 SSE item.updated',
  )
  console.log('PASS 5: POST /reassign 转派与系统评论、SSE 推送')

  // 6. waiting 状态超时 check-back 巡检
  const waitingNoTriggerRes = await api('POST', '/api/bots/items', {
    title: '等待外部接口联调',
    ownerBotId: 'director',
    status: 'waiting',
    waitingNote: '等第三方回调',
  })
  const waitingWithTriggerRes = await api('POST', '/api/bots/items', {
    title: '等待定时唤醒的工单',
    ownerBotId: 'director',
    status: 'waiting',
  })
  const waitItemNoTrig = waitingNoTriggerRes.data.item
  const waitItemWithTrig = waitingWithTriggerRes.data.item
  upsertBotTriggerRow({
    id: 'trig-wait-active-1',
    botId: 'director',
    itemId: waitItemWithTrig.id,
    name: '活跃 Wait',
    kind: 'wait',
    prompt: '唤醒继续',
    enabled: true,
  })
  updateLookAroundConfig({ waitingCheckbackMinutes: 1 })
  const futureNow = new Date(Date.now() + 5 * 60_000)
  const lookRes = runLookAroundNow({ now: futureNow })
  const checkbacks = lookRes.suggestions.filter((s) => s.fingerprint?.startsWith('item:waiting_checkback:'))
  assert.equal(checkbacks.length, 1, '仅无活跃 Wait 的 waiting 超时工单应生成 check-back 建议')
  assert.equal(checkbacks[0].relatedItemId, waitItemNoTrig.id)
  console.log('PASS 6: waiting 超时无活跃 Wait 自动生成 check-back 巡检建议')

  // 7. 同 Item 多并行 Needs you 问题
  const multiItemRes = await api('POST', '/api/bots/items', {
    title: '多问题并行决策工单',
    ownerBotId: 'director',
    status: 'needs_you',
  })
  const multiItemId = multiItemRes.data.item.id
  createBotDelegation({
    taskId: 'del-multi-1',
    itemId: multiItemId,
    botId: 'director',
    task: '子任务 A',
    question: '问题 1：选哪套配色？',
    options: ['亮色', '暗色'],
  })
  createBotDelegation({
    taskId: 'del-multi-2',
    itemId: multiItemId,
    botId: 'editor',
    task: '子任务 B',
    question: '问题 2：是否加字幕？',
    options: ['加', '不加'],
  })

  // 回答第一个问题：还有 del-multi-2 为 pending，应保持 needs_you
  await replyToDelegatedTask({
    taskId: 'del-multi-1',
    reply: '选暗色',
    runTurn: async () => ({ content: '收到暗色' }),
  })
  const midDetail = await api('GET', `/api/bots/items/${multiItemId}`)
  assert.equal(midDetail.data.item.status, 'needs_you', '仍有 pending 问题时应保持 needs_you')
  assert.equal(midDetail.data.delegations.length, 2, '详情应同时返回 answered 与 pending 的全部 delegations')
  assert.equal(midDetail.data.delegations[0].taskId, 'del-multi-1')
  assert.equal(midDetail.data.delegations[0].status, 'answered')
  assert.equal(midDetail.data.delegations[1].taskId, 'del-multi-2')
  assert.equal(midDetail.data.delegations[1].status, 'pending')

  // 回答第二个问题：全部 pending 已答，应推进为 in_progress（最终完成后可能变 done，但回答瞬间推进）
  await replyToDelegatedTask({
    taskId: 'del-multi-2',
    reply: '加字幕',
    runTurn: async () => ({ content: '收到加字幕' }),
  })
  const finalDetail = await api('GET', `/api/bots/items/${multiItemId}`)
  assert.notEqual(finalDetail.data.item.status, 'needs_you', '所有 pending 问题均已回答后应从 needs_you 推进')
  assert.equal(finalDetail.data.delegations.filter((d) => d.status === 'answered').length, 2)
  console.log('PASS 7: 同 Item 多并行 Needs you 问题与全部回答后推进')

  // 8. POST /seen 标记已读
  const beforeSeenSeq = getLatestEventSeq()
  assert.equal(finalDetail.data.item.hasUnread, true)
  const seenRes = await api('POST', `/api/bots/items/${multiItemId}/seen`)
  assert.equal(seenRes.status, 200)
  assert.equal(seenRes.data.item.hasUnread, false)
  assert.ok(seenRes.data.item.seenAt)
  assert.ok(
    listBotEventsAfter(beforeSeenSeq, { limit: 50 }).some(
      (e) => e.eventType === 'item.updated' && e.itemId === multiItemId,
    ),
    'POST /seen 应推送 SSE item.updated',
  )
  console.log('PASS 8: POST /seen 标记已读与 SSE 推送')

  // 9. planned 状态支持：创建、筛选（status=planned / status=active）、PATCH 流转与乐观锁校验
  const createPlanned = await api('POST', '/api/bots/items', {
    title: '规划中的任务单',
    doneMeans: '全部验收项通过',
    ownerBotId: 'bot-planner',
    status: 'planned',
  })
  assert.equal(createPlanned.status, 201)
  const plannedItem = createPlanned.data.item
  assert.equal(plannedItem.status, 'planned', '应支持以 planned 状态创建 Item')

  const listPlanned = await api('GET', '/api/bots/items?status=planned&botId=bot-planner')
  assert.equal(listPlanned.status, 200)
  assert.ok(listPlanned.data.items.some((i) => i.id === plannedItem.id), 'status=planned 筛选应包含该 Item')

  const listActive = await api('GET', '/api/bots/items?status=active&botId=bot-planner')
  assert.equal(listActive.status, 200)
  assert.ok(listActive.data.items.some((i) => i.id === plannedItem.id), 'status=active 筛选应包含 planned 状态的 Item')

  const patchConflict = await api('PATCH', `/api/bots/items/${plannedItem.id}`, {
    status: 'in_progress',
    expectedVersion: plannedItem.version + 99,
  })
  assert.equal(patchConflict.status, 409, '版本号不匹配应返回 409 VERSION_CONFLICT')

  const patchInProgress = await api('PATCH', `/api/bots/items/${plannedItem.id}`, {
    status: 'in_progress',
    expectedVersion: plannedItem.version,
  })
  assert.equal(patchInProgress.status, 200)
  assert.equal(patchInProgress.data.item.status, 'in_progress')
  assert.equal(patchInProgress.data.item.version, plannedItem.version + 1)
  console.log('PASS 9: planned 状态创建、筛选（planned/active）、PATCH 流转与乐观锁校验')

  // 10. 4 个 Bot 自主管单工具（create_item / list_my_items / update_item_status / comment_item）回归
  const { StudioToolBridge } = await import('./server/studio-tool-bridge.mjs')
  const toolBridge = new StudioToolBridge({ root: process.cwd(), baseUrl, internalToken: 'test-token' })
  const executeStudioTool = ({ name, args, sessionId }) => toolBridge.invoke(name, args, { sessionId })

  const beforeToolSeq = getLatestEventSeq()
  const toolCreated = await executeStudioTool({
    name: 'create_item',
    args: {
      title: 'Bot 自主建单测试',
      doneMeans: '输出最终报告',
      status: 'planned',
      description: '由群聊会话触发',
      links: [{ kind: 'doc', label: '需求文档', url: 'https://example.com/spec' }],
    },
    sessionId: 'group:grp-auto-1:bot:bot-auto',
  })
  assert.equal(toolCreated.ok, true, 'create_item 应成功')
  const autoItem = toolCreated.item
  assert.equal(autoItem.status, 'planned')
  assert.equal(autoItem.ownerBotId, 'bot-auto', '应从 group:<gid>:bot:<bid> 自动解析 ownerBotId')
  assert.equal(autoItem.sourceGroupId, 'grp-auto-1', '应自动关联 sourceGroupId')
  assert.equal(autoItem.sourceSessionId, 'group:grp-auto-1:bot:bot-auto')
  assert.ok(
    listBotEventsAfter(beforeToolSeq, { limit: 50 }).some(
      (e) => e.eventType === 'item.created' && e.itemId === autoItem.id,
    ),
    'create_item 应广播 item.created SSE',
  )

  const toolListed = await executeStudioTool({
    name: 'list_my_items',
    args: {},
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.equal(toolListed.ok, true)
  assert.ok(toolListed.items.some((i) => i.id === autoItem.id && i.status === 'planned'), 'list_my_items 应返回活跃 Item')

  // 禁止手动设 needs_you
  const forbidNeedsYou = await executeStudioTool({
    name: 'update_item_status',
    args: { itemId: autoItem.id, status: 'needs_you' },
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.equal(forbidNeedsYou.ok, false)
  assert.equal(forbidNeedsYou.code, 'FORBIDDEN_STATUS', 'update_item_status 应禁止手动设为 needs_you')

  // 推进状态到 waiting 并带 waitingNote
  const toWaiting = await executeStudioTool({
    name: 'update_item_status',
    args: { itemId: autoItem.id, status: 'waiting', waitingNote: '等待上游接口', expectedVersion: autoItem.version },
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.equal(toWaiting.ok, true)
  assert.equal(toWaiting.item.status, 'waiting')
  assert.equal(toWaiting.item.waitingNote, '等待上游接口')

  // 挂载未完成 Job，校验防误关 409 item_has_open_work 及 force+reason 强关
  insertBotJob({
    jobId: 'job-open-guard-1',
    itemId: autoItem.id,
    kind: 'single',
    botId: 'bot-auto',
    task: '后台执行中',
    status: 'running',
  })
  const blockedClose = await executeStudioTool({
    name: 'update_item_status',
    args: { itemId: autoItem.id, status: 'done', expectedVersion: toWaiting.item.version },
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.equal(blockedClose.ok, false)
  assert.equal(blockedClose.status, 409)
  assert.equal(blockedClose.error, 'item_has_open_work')

  // comment_item 追加评论并持久化 links
  const beforeCommentSeq = getLatestEventSeq()
  const commented = await executeStudioTool({
    name: 'comment_item',
    args: {
      itemId: autoItem.id,
      content: '已完成阶段 1 产出',
      links: [{ kind: 'artifact', label: '阶段报告', url: 'https://example.com/report' }],
    },
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.equal(commented.ok, true)
  assert.equal(commented.comment.body, '已完成阶段 1 产出')
  assert.ok(commented.item.links.some((l) => l.target === 'https://example.com/report'), 'comment_item 应持久化 links')
  assert.ok(
    listBotEventsAfter(beforeCommentSeq, { limit: 50 }).some(
      (e) => e.eventType === 'item.commented' && e.itemId === autoItem.id,
    ),
    'comment_item 应广播 item.commented SSE',
  )

  // force + reason 强关为 done
  const forcedDone = await executeStudioTool({
    name: 'update_item_status',
    args: { itemId: autoItem.id, status: 'done', force: true, reason: '人工确认收口' },
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.equal(forcedDone.ok, true)
  assert.equal(forcedDone.item.status, 'done')

  // 默认 list_my_items 不含已关闭，includeClosed=true 包含
  const activeAfterDone = await executeStudioTool({
    name: 'list_my_items',
    args: {},
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.ok(!activeAfterDone.items.some((i) => i.id === autoItem.id), '默认 list_my_items 不应包含已关闭 Item')
  const allAfterDone = await executeStudioTool({
    name: 'list_my_items',
    args: { includeClosed: true },
    sessionId: 'home:bot-auto:sess-1',
  })
  assert.ok(allAfterDone.items.some((i) => i.id === autoItem.id && i.status === 'done'), 'includeClosed=true 应包含已关闭 Item')
  console.log('PASS 10: 4 个 Bot 自主管单工具（create_item/list_my_items/update_item_status/comment_item）全链路回归')

  console.log('ALL PASS: verify-task-center-orca-parity.mjs')
} finally {
  server.close()
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
