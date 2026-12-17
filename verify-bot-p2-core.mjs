/**
 * P2 核心能力回归测试（verify-bot-p2-core.mjs）：
 * 1. Artifact CRUD、关联 Item/Session/Group、大小与 MIME/JSON 安全校验、预览读取；
 * 2. Connector 凭据 AES-256-GCM 加密存储与严格脱敏、连通性测试、通知发送、
 *    外部事件归一化写入 EventBus 驱动 Wait Trigger、外部审批回调唤醒挂起 Delegation；
 * 3. Look-around 配置持久化、只读巡检扫描（待决策 Item / 失败 Job / 外部事件）、
 *    fingerprint 去重、采纳一键转 Item 与忽略操作。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

// 使用独立临时状态目录，避免污染本机状态
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-p2-verify-'))
process.env.SB_STATE_ROOT = tmpRoot

const { saveCustomExperts } = await import('./server/experts.mjs')
saveCustomExperts([{ id: 'writer-bot', name: '编剧 Bot', soul: '负责剧本与评审' }])

const { closeBotDb, createBotItem, getBotItem, insertBotJob, updateBotItem } = await import('./server/bot-db.mjs')
const {
  createBotArtifact,
  deleteBotArtifact,
  getBotArtifact,
  getBotArtifactPreview,
  listBotArtifacts,
  MAX_ARTIFACT_BYTES,
  updateBotArtifact,
} = await import('./server/bot-artifacts.mjs')
const { replayBotEvents } = await import('./server/bot-event-bus.mjs')
const { createAppHandler } = await import('./server-build/app.mjs')
const {
  createConnectorOAuthUrl,
  deleteBotConnector,
  getBotConnector,
  getConnectorOAuthUrl,
  handleBotConnectorEvent,
  handleFeishuOAuthCallback,
  listBotConnectors,
  listConnectorProviders,
  sendBotConnectorNotification,
  testBotConnectorConnection,
  upsertBotConnector,
} = await import('./server/bot-connectors.mjs')
const {
  clearFeishuMessageDedup,
  getFeishuWsStatus,
  handleFeishuIncomingMessage,
  parseFeishuMessageEvent,
  reconnectFeishuWsBridge,
  startFeishuWsBridge,
  stopFeishuWsBridge,
} = await import('./server/feishu-ws-bridge.mjs')
const {
  acceptLookAroundSuggestion,
  dismissLookAroundSuggestion,
  getLookAroundConfig,
  listLookAroundSuggestions,
  runLookAroundNow,
  stopLookAroundScheduler,
  updateLookAroundConfig,
} = await import('./server/bot-look-around.mjs')
const { delegateToBot } = await import('./server/bot-orchestrator.mjs')
const { startBotScheduler, stopBotScheduler } = await import('./server/bot-scheduler.mjs')
const { upsertBotTrigger } = await import('./server/bot-triggers.mjs')

let passed = 0
function ok(label) {
  passed += 1
  console.log(`  ✓ ${label}`)
}

async function run() {
  console.log('=== P2 核心能力验证 (verify-bot-p2-core.mjs) ===')

  // --------------------------------------------------------------------------
  // 1. Artifact CRUD、关联与安全校验
  // --------------------------------------------------------------------------
  const baseItem = createBotItem({
    title: 'P2 验收工单',
    description: '用于验证 Artifact 关联与巡检',
    doneMeans: '所有断言通过',
    ownerBotId: 'writer-bot',
    sessionId: 'sess-p2-01',
  })

  const mdArt = createBotArtifact({
    title: '角色设定文档',
    kind: 'markdown',
    content: '# 主角设定\n\n赛博朋克风格少年。',
    itemId: baseItem.id,
    sessionId: 'sess-p2-01',
    groupId: 'grp-p2-01',
    createdBy: 'writer-bot',
  })
  assert.ok(mdArt.id.startsWith('art-'))
  assert.equal(mdArt.itemId, baseItem.id)
  assert.equal(mdArt.sessionId, 'sess-p2-01')
  assert.equal(mdArt.groupId, 'grp-p2-01')
  ok('Artifact 创建与 Item/Session/Group 关联成功')

  const tableArt = createBotArtifact({
    title: '分镜预算表',
    kind: 'json_table',
    content: { columns: ['镜头', '预算'], rows: [['S01', 120], ['S02', 200]] },
    itemId: baseItem.id,
  })
  const chartArt = createBotArtifact({
    title: '成本分布图',
    kind: 'chart',
    content: { type: 'bar', data: [10, 20, 30] },
    itemId: baseItem.id,
  })
  const htmlArt = createBotArtifact({
    title: '交付物预览页',
    kind: 'html',
    content: '<div><h1>Hello Artifact</h1></div>',
    itemId: baseItem.id,
  })

  const byItem = listBotArtifacts({ itemId: baseItem.id })
  assert.equal(byItem.length, 4)
  const byKind = listBotArtifacts({ kind: 'chart', itemId: baseItem.id })
  assert.equal(byKind.length, 1)
  assert.equal(byKind[0].id, chartArt.id)
  ok('Artifact 列表与多维度筛选正常')

  const tablePreview = getBotArtifactPreview(tableArt.id)
  assert.deepEqual(tablePreview.parsed.columns, ['镜头', '预算'])
  const htmlPreview = getBotArtifactPreview(htmlArt.id)
  assert.equal(htmlPreview.sandbox, 'allow-scripts')
  assert.equal(htmlPreview.sandbox.includes('allow-same-origin'), false)
  ok('Artifact 预览读取（JSON 自动解析 & HTML 沙箱提示）正常')

  const updatedMd = updateBotArtifact(mdArt.id, { title: '角色设定文档 v2', content: '# v2' })
  assert.equal(updatedMd.title, '角色设定文档 v2')
  assert.equal(getBotArtifact(mdArt.id).content, '# v2')
  assert.equal(deleteBotArtifact(htmlArt.id), true)
  assert.equal(getBotArtifact(htmlArt.id), null)
  ok('Artifact 更新与删除正常')

  assert.throws(
    () => createBotArtifact({ title: '坏 MIME', kind: 'markdown', mimeType: 'application/pdf', content: 'x' }),
    /不匹配/,
  )
  assert.throws(
    () => createBotArtifact({ title: '坏 JSON', kind: 'json_table', content: '{invalid' }),
    /合法 JSON/,
  )
  assert.throws(
    () => createBotArtifact({ title: '超限', kind: 'text', content: 'a'.repeat(MAX_ARTIFACT_BYTES + 10) }),
    /大小限制/,
  )
  ok('Artifact MIME/JSON/大小安全校验生效')

  // 一键清空全部 Artifact：清理托管文件、保留外部引用文件、推送 SSE artifact.cleared
  const tmpExternalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-p2-ext-'))
  const extFilePath = path.join(tmpExternalDir, 'project-keep.txt')
  fs.writeFileSync(extFilePath, 'external project file content', 'utf8')
  const managedArt = createBotArtifact({
    title: '托管交付物',
    kind: 'markdown',
    content: '# managed',
    itemId: baseItem.id,
  })
  const externalArt = createBotArtifact({
    title: '外部引用交付物',
    kind: 'file',
    metadata: { filePath: extFilePath },
    itemId: baseItem.id,
  })
  assert.equal(fs.existsSync(managedArt.filePath), true)
  assert.equal(fs.existsSync(extFilePath), true)
  assert.equal(externalArt.filePath, extFilePath)

  const beforeEvents = replayBotEvents(0, { limit: 500 })
  const lastSeqBeforeClear = beforeEvents.length > 0 ? beforeEvents[beforeEvents.length - 1].seq : 0

  const middleware = createAppHandler({ root: process.cwd() })
  const server = http.createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404
      res.end('not found')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`
  try {
    const clearResp = await fetch(`${baseUrl}/api/bots/artifacts`, { method: 'DELETE' })
    assert.equal(clearResp.status, 200)
    const clearJson = await clearResp.json()
    assert.equal(clearJson.ok, true)
    assert.ok(clearJson.clearedCount >= 2, `期望至少清空 2 条记录，实际 ${clearJson.clearedCount}`)

    assert.equal(listBotArtifacts().length, 0)
    assert.equal(fs.existsSync(managedArt.filePath), false)
    assert.equal(fs.existsSync(extFilePath), true)
    assert.equal(fs.readFileSync(extFilePath, 'utf8'), 'external project file content')

    const afterEvents = replayBotEvents(lastSeqBeforeClear, { limit: 100 })
    const clearedEv = afterEvents.find((ev) => ev.eventType === 'artifact.cleared')
    assert.ok(clearedEv, '应发出 SSE artifact.cleared 事件')
    assert.equal(clearedEv.payload?.clearedCount, clearJson.clearedCount)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(tmpExternalDir, { recursive: true, force: true })
  }
  ok('DELETE /api/bots/artifacts 一键清空、SSE artifact.cleared 推送与外部文件保护正常')

  // --------------------------------------------------------------------------
  // 2. Connector 凭据脱敏、连通性测试、事件归一化与外部审批回调
  // --------------------------------------------------------------------------
  const providers = listConnectorProviders()
  const providerIds = providers.map((p) => p.id)
  assert.ok(providerIds.includes('github'))
  assert.ok(providerIds.includes('feishu'))
  assert.ok(providerIds.includes('slack'))
  ok('内置 GitHub / Feishu / Slack Provider 注册完整')

  const ghConn = upsertBotConnector({
    id: 'conn-gh-1',
    provider: 'github',
    name: '主仓库 GitHub',
    authMode: 'oauth',
    config: { repo: 'acme/demo', oauthClientId: 'cid-123', oauthRedirectUri: 'http://localhost/cb' },
    credentials: { accessToken: 'gho_super_secret_token_9876', webhookSecret: 'whsec_test_12345' },
  })
  assert.equal(ghConn.hasCredentials, true)
  assert.equal('credentialsEnc' in ghConn, false)
  assert.equal(ghConn.credentialsMasked.accessToken, 'gho****9876')
  assert.equal(ghConn.credentialsMasked.webhookSecret, 'whs****2345')
  assert.ok(getConnectorOAuthUrl('conn-gh-1', { state: 'st1' }).includes('client_id=cid-123'))
  assert.equal(listBotConnectors({ provider: 'github' }).length, 1)
  ok('Connector 凭据加密存储与严格脱敏、OAuth 授权地址生成正常')

  const mockFetchOk = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ login: 'octocat', id: 99, html_url: 'https://github.com/acme/demo/issues/99', ok: true, ts: '123.45' }),
  })
  const testRes = await testBotConnectorConnection('conn-gh-1', { fetchImpl: mockFetchOk })
  assert.equal(testRes.ok, true)
  assert.equal(testRes.connector.status, 'connected')
  const notifyRes = await sendBotConnectorNotification('conn-gh-1', {
    title: '构建完成',
    message: '所有测试通过',
    fetchImpl: mockFetchOk,
  })
  assert.equal(notifyRes.ok, true)
  ok('Connector 连通性测试与通知发送正常')

  // 飞书 & Slack 连接器
  upsertBotConnector({
    id: 'conn-fs-1',
    provider: 'feishu',
    name: '飞书群机器人',
    config: { webhookUrl: 'https://open.feishu.cn/mock-hook' },
    credentials: { webhookSecret: 'fs_sec_123456' },
  })
  const fsTest = await testBotConnectorConnection('conn-fs-1', { fetchImpl: mockFetchOk })
  assert.equal(fsTest.ok, true)

  upsertBotConnector({
    id: 'conn-sl-1',
    provider: 'slack',
    name: 'Slack 频道',
    config: { channelId: 'C12345' },
    credentials: { token: 'xoxb-secret-token-7788' },
  })
  assert.equal(getBotConnector('conn-sl-1').credentialsMasked.token, 'xox****7788')
  const slTest = await testBotConnectorConnection('conn-sl-1', { fetchImpl: mockFetchOk })
  assert.equal(slTest.ok, true)
  ok('飞书与 Slack 适配器配置与连通性测试正常')

  // 外部事件归一化 -> 写入 EventBus -> 触发 wait Trigger
  let waitTriggered = false
  startBotScheduler({
    intervalMs: 60_000,
    runTurn: async () => {
      waitTriggered = true
      return { output: 'wait-done', summary: 'ok' }
    },
  })
  upsertBotTrigger({
    id: 'trig-wait-gh-pr',
    botId: 'writer-bot',
    name: '等待 GitHub PR 打开',
    kind: 'wait',
    eventFilter: 'github.pr.opened',
    once: true,
    prompt: '收到 PR 事件后自动评审',
  })

  const ghPayloadObj = {
    action: 'opened',
    pull_request: { title: 'feat: P2 connectors' },
    sender: { login: 'alice' },
    repository: { full_name: 'acme/demo' },
  }
  const ghRawBody = JSON.stringify(ghPayloadObj)
  const badSigRes = await handleBotConnectorEvent({
    connectorId: 'conn-gh-1',
    eventName: 'pull_request',
    headers: { 'x-hub-signature-256': 'sha256=bad' },
    rawBody: ghRawBody,
    payload: ghPayloadObj,
  })
  assert.equal(badSigRes.ok, false)
  assert.equal(badSigRes.statusCode, 401)

  const validSig = `sha256=${crypto.createHmac('sha256', 'whsec_test_12345').update(ghRawBody).digest('hex')}`
  const ghEvRes = await handleBotConnectorEvent({
    connectorId: 'conn-gh-1',
    eventName: 'pull_request',
    headers: { 'x-hub-signature-256': validSig },
    rawBody: ghRawBody,
    payload: ghPayloadObj,
  })
  assert.equal(ghEvRes.ok, true)
  assert.equal(ghEvRes.event.eventType, 'github.pr.opened')
  await new Promise((r) => setTimeout(r, 80))
  assert.equal(waitTriggered, true)
  stopBotScheduler()
  ok('Connector Webhook 签名校验、事件归一化写入 EventBus 并触发 Wait Trigger 正常')

  // 外部审批回调 -> 自动唤醒挂起 Delegation
  const pendingRes = await delegateToBot({
    botId: 'writer-bot',
    task: '起草大纲',
    runTurn: async () => ({
      needsInput: true,
      question: '是否采用方案 A？',
      options: ['方案 A', '方案 B'],
    }),
  })
  assert.equal(pendingRes.status, 'needs_input')
  const approvalCallbackRes = await handleBotConnectorEvent({
    connectorId: 'conn-sl-1',
    eventName: 'block_actions',
    payload: {
      user: { username: 'bob' },
      actions: [
        {
          value: JSON.stringify({
            taskId: pendingRes.taskId,
            decision: 'approved',
            answer: '同意采用方案 A',
          }),
        },
      ],
    },
    runTurn: async ({ task }) => ({
      output: `已按外部审批继续完成：${task.slice(0, 20)}`,
      summary: '审批续跑完成',
    }),
  })
  assert.equal(approvalCallbackRes.ok, true)
  assert.equal(approvalCallbackRes.approval.taskId, pendingRes.taskId)
  assert.equal(approvalCallbackRes.approval.result.ok, true)
  ok('Connector 外部审批回调自动唤醒挂起 Delegation 正常')

  // 飞书 url_verification challenge 握手 & v2 im.message.receive_v1 事件解析
  upsertBotConnector({
    id: 'conn-fs-verify',
    provider: 'feishu',
    name: '飞书事件订阅测试',
    enabled: true,
  })
  const fsChallengePayload = { type: 'url_verification', challenge: 'feishu-challenge-xyz' }
  const fsChallengeRes = await handleBotConnectorEvent({
    connectorId: 'conn-fs-verify',
    rawBody: JSON.stringify(fsChallengePayload),
    payload: fsChallengePayload,
  })
  assert.equal(fsChallengeRes.ok, true)
  assert.equal(fsChallengeRes.statusCode, 200)
  assert.equal(fsChallengeRes.challenge, 'feishu-challenge-xyz')
  assert.deepEqual(fsChallengeRes.rawResponse, { challenge: 'feishu-challenge-xyz' })

  const fsMsgPayload = {
    schema: '2.0',
    header: {
      event_id: 'ev_fs_001',
      event_type: 'im.message.receive_v1',
    },
    event: {
      sender: {
        sender_id: { open_id: 'ou_test_open_id_001' },
      },
      message: {
        chat_id: 'oc_chat_001',
        message_type: 'text',
        content: JSON.stringify({ text: '你好，帮我生成分镜' }),
      },
    },
  }
  const fsMsgRes = await handleBotConnectorEvent({
    connectorId: 'conn-fs-verify',
    rawBody: JSON.stringify(fsMsgPayload),
    payload: fsMsgPayload,
  })
  assert.equal(fsMsgRes.ok, true)
  assert.equal(fsMsgRes.event.eventType, 'feishu.message.received')
  assert.equal(fsMsgRes.event.payload.summary, '你好，帮我生成分镜')
  assert.equal(fsMsgRes.event.payload.actor, 'ou_test_open_id_001')
  assert.equal(fsMsgRes.event.payload.channel, 'oc_chat_001')

  // 通过真实 HTTP 路由验证飞书 url_verification 返回纯 { challenge } JSON
  const fsHttpServer = http.createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404
      res.end('not found')
    })
  })
  await new Promise((resolve) => fsHttpServer.listen(0, '127.0.0.1', resolve))
  const fsPort = fsHttpServer.address().port
  try {
    const httpChallengeResp = await fetch(`http://127.0.0.1:${fsPort}/api/bots/connectors/conn-fs-verify/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'url_verification', challenge: 'http-challenge-999' }),
    })
    assert.equal(httpChallengeResp.status, 200)
    const httpChallengeJson = await httpChallengeResp.json()
    assert.deepEqual(httpChallengeJson, { challenge: 'http-challenge-999' })
  } finally {
    await new Promise((resolve) => fsHttpServer.close(resolve))
  }
  assert.equal(deleteBotConnector('conn-fs-verify'), true)
  ok('飞书 url_verification 握手（HTTP 200）与 v2 im.message.receive_v1 文本/open_id 解析正常')

  assert.equal(deleteBotConnector('conn-fs-1'), true)
  assert.equal(getBotConnector('conn-fs-1'), null)
  ok('Connector 删除正常')

  // 飞书 OAuth 扫码授权闭环（PATCH 保存、oauth-url 自动推导 redirectUri、callback 换 token、脱敏透出、state 一次性消费）
  const oauthServer = http.createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404
      res.end('not found')
    })
  })
  await new Promise((resolve) => oauthServer.listen(0, '127.0.0.1', resolve))
  const oauthPort = oauthServer.address().port
  const oauthBase = `http://127.0.0.1:${oauthPort}`
  try {
    const createFsRes = await fetch(`${oauthBase}/api/bots/connectors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'conn-fs-oauth',
        provider: 'feishu',
        name: '飞书 OAuth 测试',
        authMode: 'oauth',
        appId: 'cli_test_app_001',
      }),
    })
    assert.equal(createFsRes.status, 201)
    const createFsJson = await createFsRes.json()
    assert.equal(createFsJson.ok, true)
    assert.equal(createFsJson.connector.oauthConnected, false)

    // 通过 PATCH 补全 appSecret
    const patchFsRes = await fetch(`${oauthBase}/api/bots/connectors/conn-fs-oauth`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appSecret: 'sec_feishu_super_secret_8899',
      }),
    })
    assert.equal(patchFsRes.status, 200)
    const patchFsJson = await patchFsRes.json()
    assert.equal(patchFsJson.ok, true)
    assert.equal(patchFsJson.connector.credentialsMasked.appSecret, 'sec****8899')
    assert.equal('appSecret' in patchFsJson.connector.config, false)

    // GET /api/bots/connectors/:id/oauth-url 自动推导 redirectUri 与 state
    const oauthUrlRes = await fetch(`${oauthBase}/api/bots/connectors/conn-fs-oauth/oauth-url`)
    assert.equal(oauthUrlRes.status, 200)
    const oauthUrlJson = await oauthUrlRes.json()
    assert.equal(oauthUrlJson.ok, true)
    assert.equal(oauthUrlJson.oauthUrl, oauthUrlJson.url)
    assert.equal(oauthUrlJson.appId, 'cli_test_app_001')
    assert.equal(oauthUrlJson.hasCredentials, true)
    assert.equal(oauthUrlJson.redirectUri, `${oauthBase}/api/bots/connectors/feishu/oauth/callback`)
    assert.ok(oauthUrlJson.state && oauthUrlJson.state.length >= 16)
    assert.ok(oauthUrlJson.oauthUrl.startsWith('https://open.feishu.cn/open-apis/authen/v1/authorize?'))
    assert.ok(oauthUrlJson.oauthUrl.includes('app_id=cli_test_app_001'))
    assert.ok(oauthUrlJson.oauthUrl.includes(`state=${oauthUrlJson.state}`))

    // 无效 state 访问 HTTP callback 应返回 400 HTML
    const badCbRes = await fetch(`${oauthBase}/api/bots/connectors/feishu/oauth/callback?code=bad&state=nonexistent`)
    assert.equal(badCbRes.status, 400)
    assert.ok((badCbRes.headers.get('content-type') || '').includes('text/html'))
    const badCbHtml = await badCbRes.text()
    assert.ok(badCbHtml.includes('飞书授权失败'))

    // 注入 mock fetchImpl 测试 handleFeishuOAuthCallback 完整三步换 Token
    const oauthEventsBefore = replayBotEvents(0, { limit: 500 })
    const lastSeqBeforeOAuth = oauthEventsBefore.length > 0 ? oauthEventsBefore[oauthEventsBefore.length - 1].seq : 0

    const feishuCalls = []
    const mockFeishuFetch = async (url, init = {}) => {
      feishuCalls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body: init.body || '' })
      if (url.endsWith('/open-apis/auth/v3/app_access_token/internal')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ code: 0, msg: 'ok', app_access_token: 't-app-token-123456' }),
        }
      }
      if (url.endsWith('/open-apis/authen/v1/oidc/access_token')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            msg: 'ok',
            data: {
              access_token: 'u-user-secret-access-token-9988',
              refresh_token: 'ur-user-secret-refresh-token-7766',
              expires_in: 7200,
            },
          }),
        }
      }
      if (url.endsWith('/open-apis/authen/v1/user_info')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            code: 0,
            msg: 'ok',
            data: {
              name: '张三',
              open_id: 'ou_oauth_999',
              avatar_url: 'https://example.com/avatar.png',
            },
          }),
        }
      }
      return { ok: false, status: 404, json: async () => ({ code: 404, msg: 'not found' }) }
    }

    // 通过同模块 createConnectorOAuthUrl 生成 state，注入 mock fetchImpl 测试 handleFeishuOAuthCallback 完整三步换 Token
    const directOAuth = createConnectorOAuthUrl('conn-fs-oauth', { origin: oauthBase })
    assert.equal(directOAuth.ok, true)
    assert.equal(directOAuth.hasCredentials, true)
    assert.equal(directOAuth.redirectUri, `${oauthBase}/api/bots/connectors/feishu/oauth/callback`)

    const cbRes = await handleFeishuOAuthCallback({
      connectorIdOrProvider: 'feishu',
      code: 'auth-code-001',
      state: directOAuth.state,
      fetchImpl: mockFeishuFetch,
    })
    assert.equal(cbRes.ok, true)
    assert.equal(cbRes.statusCode, 200)
    assert.equal(feishuCalls.length, 3)

    // state 一次性消费：再次使用同一 state 必须失败
    const replayCbRes = await handleFeishuOAuthCallback({
      connectorIdOrProvider: 'feishu',
      code: 'auth-code-001',
      state: directOAuth.state,
      fetchImpl: mockFeishuFetch,
    })
    assert.equal(replayCbRes.ok, false)
    assert.equal(replayCbRes.statusCode, 400)

    // 校验脱敏状态透出（顶层与 config 均透出，且不泄露明文 secret/token）
    const detail = getBotConnector('conn-fs-oauth')
    assert.equal(detail.status, 'connected')
    assert.equal(detail.enabled, true)
    assert.equal(detail.oauthConnected, true)
    assert.equal(detail.authorizedUserName, '张三')
    assert.equal(detail.authorizedOpenId, 'ou_oauth_999')
    assert.ok(detail.tokenExpiresAt && !Number.isNaN(Date.parse(detail.tokenExpiresAt)))
    assert.equal(detail.config.oauthConnected, true)
    assert.equal(detail.config.authorizedUserName, '张三')
    assert.equal(detail.config.authorizedOpenId, 'ou_oauth_999')
    assert.equal(detail.config.tokenExpiresAt, detail.tokenExpiresAt)
    assert.equal(detail.credentialsMasked.accessToken, 'u-u****9988')
    assert.equal(detail.credentialsMasked.refreshToken, 'ur-****7766')
    const detailStr = JSON.stringify(detail)
    assert.equal(detailStr.includes('u-user-secret-access-token-9988'), false)
    assert.equal(detailStr.includes('ur-user-secret-refresh-token-7766'), false)
    assert.equal(detailStr.includes('sec_feishu_super_secret_8899'), false)

    // 校验列表接口同样透出脱敏状态
    const listRes = await fetch(`${oauthBase}/api/bots/connectors?provider=feishu`)
    assert.equal(listRes.status, 200)
    const listJson = await listRes.json()
    const listed = listJson.connectors.find((c) => c.id === 'conn-fs-oauth')
    assert.ok(listed)
    assert.equal(listed.oauthConnected, true)
    assert.equal(listed.authorizedUserName, '张三')
    assert.equal(listed.authorizedOpenId, 'ou_oauth_999')
    assert.equal(listed.tokenExpiresAt, detail.tokenExpiresAt)

    // 校验 SSE 广播 connector.updated
    const oauthEventsAfter = replayBotEvents(lastSeqBeforeOAuth, { limit: 100 })
    const updatedEv = oauthEventsAfter.find(
      (ev) => ev.eventType === 'connector.updated' && ev.payload?.connectorId === 'conn-fs-oauth',
    )
    assert.ok(updatedEv, '应广播 SSE connector.updated 事件')
    assert.equal(updatedEv.payload.oauthConnected, true)
    assert.equal(updatedEv.payload.authorizedUserName, '张三')

    // OAuth 模式 testConnection 应优先走 authen/v1/user_info 而非 bot/v3/info/
    const oauthTestCalls = []
    const oauthTestRes = await testBotConnectorConnection('conn-fs-oauth', {
      fetchImpl: async (url, init = {}) => {
        oauthTestCalls.push({ url, method: init.method || 'GET', headers: init.headers || {} })
        if (url.endsWith('/open-apis/authen/v1/user_info')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ code: 0, msg: 'ok', data: { name: '张三', open_id: 'ou_oauth_999' } }),
          }
        }
        return {
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ code: 99991663, msg: 'should not call bot/v3/info with user_access_token' }),
        }
      },
    })
    assert.equal(oauthTestRes.ok, true)
    assert.equal(oauthTestCalls.length, 1)
    assert.ok(oauthTestCalls[0].url.endsWith('/open-apis/authen/v1/user_info'))
    assert.equal(oauthTestRes.detail?.mode, 'oauth')
    assert.equal(oauthTestRes.detail?.userName, '张三')

    // OpenAPI 返回非 2xx 时应透出精确 HTTP 状态码、code 与 msg
    upsertBotConnector({
      id: 'conn-fs-err',
      provider: 'feishu',
      name: '飞书错误透出测试',
      credentials: { token: 't-invalid-tenant-token' },
    })
    try {
      const errTestRes = await testBotConnectorConnection('conn-fs-err', {
        fetchImpl: async () => ({
          ok: false,
          status: 400,
          text: async () => JSON.stringify({ code: 99991663, msg: 'Invalid access token for authorization' }),
        }),
      })
      assert.equal(errTestRes.ok, false)
      assert.ok(errTestRes.error.includes('HTTP 400'), `期望包含 HTTP 400，实际：${errTestRes.error}`)
      assert.ok(errTestRes.error.includes('code=99991663'), `期望包含 code=99991663，实际：${errTestRes.error}`)
      assert.ok(
        errTestRes.error.includes('Invalid access token for authorization'),
        `期望包含精确 msg，实际：${errTestRes.error}`,
      )
    } finally {
      deleteBotConnector('conn-fs-err')
    }
  } finally {
    await new Promise((resolve) => oauthServer.close(resolve))
    deleteBotConnector('conn-fs-oauth')
  }
  ok('飞书 OAuth 扫码授权闭环（oauth-url、state 一次性校验、callback 三步换 Token、OAuth testConnection 与精确错误透出）正常')

  // --------------------------------------------------------------------------
  // 3. Look-around 巡检、建议生成、去重、采纳转 Item 与忽略
  // --------------------------------------------------------------------------
  const cfg1 = updateLookAroundConfig({ enabled: false, intervalMinutes: 15, staleItemMinutes: 60 })
  assert.equal(cfg1.intervalMinutes, 15)
  assert.equal(getLookAroundConfig().staleItemMinutes, 60)

  // 构造一个 needs_you Item 与一个 failed Job
  updateBotItem(baseItem.id, { expectedVersion: baseItem.version, status: 'needs_you' })
  insertBotJob({
    jobId: 'bjob-p2-failed-1',
    itemId: baseItem.id,
    kind: 'single',
    botId: 'writer-bot',
    task: '渲染分镜预览',
    status: 'failed',
    error: '上游超时',
  })

  const scan1 = runLookAroundNow()
  assert.equal(scan1.ok, true)
  assert.ok(scan1.createdCount >= 3, `应至少生成 item/job/connector_event 3 类建议，实际 ${scan1.createdCount}`)

  // 再次巡检：fingerprint 去重，不应重复创建相同 pending 建议
  const scan2 = runLookAroundNow()
  assert.equal(scan2.createdCount, 0)
  ok('Look-around 巡检扫描（needs_you Item / failed Job / 外部事件）与去重正常')

  const pendingSuggestions = listLookAroundSuggestions({ status: 'pending' })
  assert.ok(pendingSuggestions.length >= 3)

  const toAccept = pendingSuggestions[0]
  const acceptRes = acceptLookAroundSuggestion(toAccept.id, { ownerBotId: 'writer-bot' })
  assert.equal(acceptRes.ok, true)
  assert.equal(acceptRes.suggestion.status, 'accepted')
  assert.ok(acceptRes.item.id > 0)
  assert.equal(getBotItem(acceptRes.item.id).title, toAccept.title)
  ok('Look-around 建议采纳一键转 Item 正常')

  const toDismiss = pendingSuggestions[1]
  const dismissRes = dismissLookAroundSuggestion(toDismiss.id)
  assert.equal(dismissRes.ok, true)
  assert.equal(dismissRes.suggestion.status, 'dismissed')
  ok('Look-around 建议忽略正常')

  // --------------------------------------------------------------------------
  // 4. 飞书官方长连接（WSClient）桥接回归：去重、私聊/群聊@解析、路由、回发、状态透出与 reconnect 接口
  // --------------------------------------------------------------------------
  clearFeishuMessageDedup()
  const fsWsConn = upsertBotConnector({
    id: 'conn-fs-ws-1',
    provider: 'feishu',
    name: '飞书长连接测试',
    appId: 'cli_ws_test_001',
    appSecret: 'sec_ws_test_001',
    targetGroupId: 'grp-feishu-target',
    wsEnabled: true,
    enabled: true,
  })
  assert.equal(fsWsConn.targetGroupId, 'grp-feishu-target')
  assert.equal(fsWsConn.config.targetGroupId, 'grp-feishu-target')
  assert.equal(fsWsConn.wsStatus, 'disconnected')

  // 4.1 解析私聊、群聊未@过滤、群聊@清理占位符
  const parsedP2p = parseFeishuMessageEvent({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice123' } },
    message: {
      message_id: 'om_p2p_1',
      chat_id: 'oc_p2p_1',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '你好，帮我写分镜' }),
    },
  })
  assert.equal(parsedP2p.text, '你好，帮我写分镜')
  assert.equal(parsedP2p.chatType, 'p2p')

  const parsedGroupNoMention = parseFeishuMessageEvent({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_bob' } },
    message: {
      message_id: 'om_grp_skip',
      chat_id: 'oc_grp_1',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '普通群聊消息不@机器人' }),
      mentions: [],
    },
  })
  assert.equal(parsedGroupNoMention, null)

  const parsedGroupMention = parseFeishuMessageEvent({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_bob' } },
    message: {
      message_id: 'om_grp_1',
      chat_id: 'oc_grp_1',
      chat_type: 'group',
      message_type: 'text',
      content: JSON.stringify({ text: '@_user_1   帮我总结一下今天的进度' }),
      mentions: [{ key: '@_user_1', name: '小助手' }],
    },
  })
  assert.equal(parsedGroupMention.text, '帮我总结一下今天的进度')
  ok('飞书 WS 消息解析（私聊直通、群聊未@忽略、群聊@清理占位符）正常')

  // 4.2 启动 mock WSClient 并验证连接状态透出、去重、路由与回发（reply 优先 + create 回退）
  let registeredHandler = null
  const routedCalls = []
  const replyCalls = []
  const createCalls = []
  let failReplyOnce = false

  const mockApiClient = {
    im: {
      v1: {
        message: {
          reply: async (req) => {
            replyCalls.push(req)
            if (failReplyOnce) {
              failReplyOnce = false
              throw new Error('reply failed simulated')
            }
            return { code: 0, data: { message_id: 'om_reply_ok' } }
          },
          create: async (req) => {
            createCalls.push(req)
            return { code: 0, data: { message_id: 'om_create_ok' } }
          },
        },
      },
    },
  }

  const startRes = await startFeishuWsBridge('conn-fs-ws-1', {
    createApiClient: () => mockApiClient,
    createEventDispatcher: () => ({
      register(map) {
        registeredHandler = map['im.message.receive_v1']
      },
    }),
    createWsClient: () => ({
      async start() {},
      async close() {},
    }),
    router: async (params) => {
      routedCalls.push(params)
      if (params.content.includes('静默')) {
        return { ok: true, replies: [{ senderName: '编剧 Bot', content: 'NO_REPLY' }] }
      }
      return {
        ok: true,
        replies: [{ senderName: '编剧 Bot', content: `已收到：${params.content}` }],
      }
    },
  })
  assert.equal(startRes.ok, true)
  assert.equal(startRes.wsStatus, 'connected')
  assert.ok(typeof registeredHandler === 'function')

  const connView = getBotConnector('conn-fs-ws-1')
  assert.equal(connView.wsStatus, 'connected')
  assert.equal(connView.targetGroupId, 'grp-feishu-target')
  assert.equal(connView.wsReceivedCount, 0)
  const listView = listBotConnectors({ provider: 'feishu' }).find((c) => c.id === 'conn-fs-ws-1')
  assert.equal(listView.wsStatus, 'connected')
  assert.equal(listView.targetGroupId, 'grp-feishu-target')

  // 发送一条私聊消息并重复投递同一 message_id（验证去重）
  const p2pEvent = {
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice123' } },
    message: {
      message_id: 'om_dup_001',
      chat_id: 'oc_chat_001',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '第一条私聊消息' }),
    },
  }
  await registeredHandler(p2pEvent)
  await registeredHandler(p2pEvent)
  assert.equal(routedCalls.length, 1)
  assert.equal(routedCalls[0].groupId, 'grp-feishu-target')
  assert.equal(routedCalls[0].content, '第一条私聊消息')
  assert.equal(replyCalls.length, 1)
  assert.equal(replyCalls[0].path.message_id, 'om_dup_001')
  assert.equal(JSON.parse(replyCalls[0].data.content).text, '已收到：第一条私聊消息')
  assert.equal(getFeishuWsStatus('conn-fs-ws-1').wsReceivedCount, 1)

  // reply 失败时回退 create
  failReplyOnce = true
  await registeredHandler({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice123' } },
    message: {
      message_id: 'om_fallback_002',
      chat_id: 'oc_chat_001',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '测试回退create' }),
    },
  })
  assert.equal(createCalls.length, 1)
  assert.equal(createCalls[0].data.receive_id, 'oc_chat_001')

  // NO_REPLY 过滤：不回发飞书
  const prevReplyLen = replyCalls.length
  const prevCreateLen = createCalls.length
  await registeredHandler({
    sender: { sender_type: 'user', sender_id: { open_id: 'ou_alice123' } },
    message: {
      message_id: 'om_noreply_003',
      chat_id: 'oc_chat_001',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text: '请保持静默' }),
    },
  })
  assert.equal(replyCalls.length, prevReplyLen)
  assert.equal(createCalls.length, prevCreateLen)
  assert.equal(getBotConnector('conn-fs-ws-1').wsReceivedCount, 3)
  ok('飞书 WS 去重、路由、reply/create 回退、NO_REPLY 过滤与 wsStatus 透出正常')

  // 4.3 HTTP 路由 POST /api/bots/connectors/:id/ws/reconnect 验证
  const wsAppHandler = createAppHandler({ root: process.cwd() })
  const wsServer = http.createServer((req, res) => {
    void wsAppHandler(req, res)
  })
  await new Promise((resolve) => wsServer.listen(0, '127.0.0.1', resolve))
  const wsAddr = wsServer.address()
  const wsBaseUrl = `http://127.0.0.1:${wsAddr.port}`
  try {
    // 禁用 wsEnabled 后调用 reconnect 应安全返回 disconnected（不连外网）
    upsertBotConnector({ id: 'conn-fs-ws-1', wsEnabled: false })
    const recRes = await fetch(`${wsBaseUrl}/api/bots/connectors/conn-fs-ws-1/ws/reconnect`, {
      method: 'POST',
    })
    const recJson = await recRes.json()
    assert.equal(recRes.status, 200)
    assert.equal(recJson.ok, true)
    assert.equal(recJson.wsStatus, 'disconnected')
    assert.equal(recJson.connector.wsStatus, 'disconnected')
    assert.equal(recJson.connector.targetGroupId, 'grp-feishu-target')
  } finally {
    await new Promise((resolve) => wsServer.close(resolve))
    await stopFeishuWsBridge('conn-fs-ws-1')
    deleteBotConnector('conn-fs-ws-1')
  }
  ok('POST /api/bots/connectors/:id/ws/reconnect 路由正常')

  stopLookAroundScheduler()
  closeBotDb()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
  console.log(`\n🎉 全部 ${passed} 项 P2 核心断言通过！`)
}

run().catch((err) => {
  console.error('❌ P2 验证失败：', err)
  try {
    stopBotScheduler()
    stopLookAroundScheduler()
    closeBotDb()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  } catch {}
  process.exit(1)
})
