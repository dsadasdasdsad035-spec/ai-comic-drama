/**
 * 离线回归验证：APIMart 异步任务落库、恢复接口与启动自动对账（P0 + P1 + P2）
 * 运行：node verify-async-task-recovery.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { openBillingDb, getBillingDb } from './server/billing/db.mjs'
import { registerUser, loginUser } from './server/billing/auth.mjs'
import {
  creditWallet,
  holdCredits,
  getWalletSummary,
  getAsyncBillingJob,
} from './server/billing/wallet.mjs'
import {
  recordPendingAsyncTask,
  isRecoverablePollingError,
} from './server/billing/guard.mjs'
import {
  handleAsyncTaskRoutes,
  reconcilePendingAsyncTasks,
} from './server/async-task-recovery.mjs'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-async-recover-'))
process.env.SB_STATE_ROOT = path.join(tmpRoot, 'state')
process.env.SB_MEDIA_ROOT = path.join(tmpRoot, 'media')
process.env.SB_PROJECTS_DIR = path.join(tmpRoot, 'projects')

function makeMockReqRes(method, url, { token = '', body = null } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = token ? { authorization: `Bearer ${token}` } : {}
  const res = {
    statusCode: 200,
    headers: {},
    body: '',
    setHeader(k, v) {
      this.headers[k.toLowerCase()] = v
    },
    end(chunk) {
      this.body = chunk ? String(chunk) : ''
    },
  }
  const readJson = async () => body
  return { req, res, readJson }
}

try {
  openBillingDb(tmpRoot)

  // 准备两个用户：alice（任务所有者）与 bob（跨用户攻击者）
  const aliceReg = registerUser('alice@example.com', 'Password123!')
  const bobReg = registerUser('bob@example.com', 'Password123!')
  const aliceSess = loginUser('alice@example.com', 'Password123!')
  const bobSess = loginUser('bob@example.com', 'Password123!')
  const alice = { id: aliceSess.user?.id ?? aliceSess.userId ?? aliceReg.userId ?? aliceReg.id }
  const bob = { id: bobSess.user?.id ?? bobSess.userId ?? bobReg.userId ?? bobReg.id }

  creditWallet(alice.id, 100, 'topup', 'test_topup', 'init-a')
  creditWallet(bob.id, 50, 'topup', 'test_topup', 'init-b')

  // 1) P0：验证可恢复错误判定 + task_id 立即落库
  assert.equal(isRecoverablePollingError({ kind: 'timeout', message: '任务超时' }, false), true)
  assert.equal(isRecoverablePollingError(new Error('client aborted'), true), true)
  assert.equal(isRecoverablePollingError({ kind: 'api', message: 'invalid prompt' }, false), false)

  // 任务 1：生图任务（模拟超时保留 held）
  holdCredits(alice.id, 2)
  const billImg = {
    skipBilling: false,
    session: { userId: alice.id },
    providerKind: 'apimart',
    model: 'gemini-2.5-flash-image',
    specKey: '1K',
    holdCredits: 2,
    traceId: 'trace-img-1',
    clientType: 'web',
    projectId: '',
  }
  const rec1 = recordPendingAsyncTask(billImg, {
    upstreamTaskId: 'task_img_ok_001',
    kind: 'image',
    pollEndpoint: '/v1/tasks/',
    model: 'gemini-2.5-flash-image',
    res: '1K',
    targetMeta: { prefix: 'img' },
  })
  assert.equal(rec1.upstream_task_id, 'task_img_ok_001')
  assert.equal(rec1.kind, 'image')
  assert.equal(rec1.status, 'held')
  assert.equal(rec1.hold_credits, 2)

  // 任务 2：音乐任务（模拟上游明确失败）
  holdCredits(alice.id, 3)
  const billMusic = {
    skipBilling: false,
    session: { userId: alice.id },
    providerKind: 'apimart',
    model: 'flowmusic',
    specKey: 'default',
    holdCredits: 3,
    traceId: 'trace-music-1',
    clientType: 'web',
    projectId: '',
  }
  recordPendingAsyncTask(billMusic, {
    upstreamTaskId: 'task_music_fail_002',
    kind: 'music',
    pollEndpoint: '/v1/music/tasks/',
    model: 'flowmusic',
    res: 'default',
    targetMeta: { title: '失败曲目', category: 'bgm' },
  })

  // 2) P1：GET /api/tasks/pending 返回 alice 的 2 条未决任务，bob 返回 0 条
  {
    const { req, res, readJson } = makeMockReqRes('GET', '/api/tasks/pending', { token: aliceSess.token })
    const handled = await handleAsyncTaskRoutes(req, res, '/api/tasks/pending', {
      root: tmpRoot,
      readJson,
      resolveApimartConfig: () => ({ baseUrl: 'https://api.apimart.ai', apiKey: 'test-key' }),
    })
    assert.equal(handled, true)
    assert.equal(res.statusCode, 200)
    const j = JSON.parse(res.body)
    assert.equal(j.ok, true)
    assert.equal(j.tasks.length, 2)
  }
  {
    const { req, res, readJson } = makeMockReqRes('GET', '/api/tasks/pending', { token: bobSess.token })
    await handleAsyncTaskRoutes(req, res, '/api/tasks/pending', {
      root: tmpRoot,
      readJson,
      resolveApimartConfig: () => ({ baseUrl: 'https://api.apimart.ai', apiKey: 'test-key' }),
    })
    const j = JSON.parse(res.body)
    assert.equal(j.tasks.length, 0, 'bob 不应看到 alice 的未决任务')
  }

  // 3) P1：跨用户恢复必须返回 403
  {
    const { req, res, readJson } = makeMockReqRes('POST', '/api/tasks/recover', {
      token: bobSess.token,
      body: { upstreamTaskId: 'task_img_ok_001' },
    })
    await handleAsyncTaskRoutes(req, res, '/api/tasks/recover', {
      root: tmpRoot,
      readJson,
      resolveApimartConfig: () => ({ baseUrl: 'https://api.apimart.ai', apiKey: 'test-key' }),
    })
    assert.equal(res.statusCode, 403)
    const j = JSON.parse(res.body)
    assert.equal(j.code, 'task_owner_mismatch')
  }

  // 4) P1：POST /api/tasks/recover 恢复已完成生图任务（落盘 + 原子结算 + 再次调用免重扣）
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const mockDeps = {
    root: tmpRoot,
    resolveApimartConfig: () => ({ baseUrl: 'https://api.apimart.ai', apiKey: 'test-key' }),
    getTaskImpl: async ({ taskId }) => {
      if (taskId === 'task_img_ok_001') {
        return {
          status: 'completed',
          credits_cost: 1.0,
          result: { images: [{ url: ['https://cdn.example.com/recovered.png'] }] },
        }
      }
      if (taskId === 'task_music_fail_002') {
        return {
          status: 'failed',
          error: { message: 'upstream generation failed' },
        }
      }
      if (taskId === 'task_reconcile_ok_003') {
        return {
          status: 'completed',
          credits_cost: 0.5,
          result: { images: [{ url: ['https://cdn.example.com/reconciled.png'] }] },
        }
      }
      if (taskId === 'task_reconcile_expired_004') {
        return { status: 'processing' }
      }
      return { status: 'failed' }
    },
    downloadImpl: async () => ({ bytes: fakePng, contentType: 'image/png' }),
  }

  let recoveredUrl = ''
  {
    const { req, res, readJson } = makeMockReqRes('POST', '/api/tasks/recover', {
      token: aliceSess.token,
      body: { upstreamTaskId: 'task_img_ok_001' },
    })
    await handleAsyncTaskRoutes(req, res, '/api/tasks/recover', { ...mockDeps, readJson })
    assert.equal(res.statusCode, 200)
    const j = JSON.parse(res.body)
    assert.equal(j.ok, true)
    assert.equal(j.charged, true)
    assert.equal(j.alreadySettled, false)
    assert.ok(j.url.startsWith('/generated/'))
    recoveredUrl = j.url
    const diskFile = path.join(process.env.SB_MEDIA_ROOT, j.url.replace(/^\//, ''))
    assert.equal(fs.existsSync(diskFile), true, '恢复产物应已落盘')
  }
  const balAfterFirstRecover = getWalletSummary(alice.id).balance_micro

  // 再次调用 POST /api/tasks/recover 同一 task_id：必须幂等返回且免重扣
  {
    const { req, res, readJson } = makeMockReqRes('POST', '/api/tasks/recover', {
      token: aliceSess.token,
      body: { upstreamTaskId: 'task_img_ok_001' },
    })
    await handleAsyncTaskRoutes(req, res, '/api/tasks/recover', { ...mockDeps, readJson })
    assert.equal(res.statusCode, 200)
    const j = JSON.parse(res.body)
    assert.equal(j.ok, true)
    assert.equal(j.alreadySettled, true)
    assert.equal(j.url, recoveredUrl)
    assert.equal(getWalletSummary(alice.id).balance_micro, balAfterFirstRecover, '重复恢复不得二次扣费')
  }

  // 5) P1：上游明确失败的任务调用 recover 必须自动释放预扣并标 released
  {
    const holdBefore = getWalletSummary(alice.id).hold_micro
    const { req, res, readJson } = makeMockReqRes('POST', '/api/tasks/recover', {
      token: aliceSess.token,
      body: { upstreamTaskId: 'task_music_fail_002' },
    })
    await handleAsyncTaskRoutes(req, res, '/api/tasks/recover', { ...mockDeps, readJson })
    assert.equal(res.statusCode, 422)
    const j = JSON.parse(res.body)
    assert.equal(j.released, true)
    assert.equal(getAsyncBillingJob('task_music_fail_002').status, 'released')
    assert.ok(getWalletSummary(alice.id).hold_micro < holdBefore, '失败任务应释放 hold_micro')
  }

  // 6) P2：启动自动续拉与过期滞留冻结清理
  holdCredits(alice.id, 1.5)
  recordPendingAsyncTask(
    { ...billImg, holdCredits: 1.5, traceId: 'trace-rec-3' },
    { upstreamTaskId: 'task_reconcile_ok_003', kind: 'refine', pollEndpoint: '/v1/tasks/' },
  )
  holdCredits(alice.id, 2.5)
  recordPendingAsyncTask(
    { ...billImg, holdCredits: 2.5, traceId: 'trace-rec-4' },
    { upstreamTaskId: 'task_reconcile_expired_004', kind: 'costume', pollEndpoint: '/v1/tasks/' },
  )
  // 人为把 task_reconcile_expired_004 的 created_at 拨回 5 小时前，模拟重启后的过期滞留任务
  getBillingDb()
    .prepare("UPDATE async_billing_jobs SET created_at = datetime('now', '-5 hours') WHERE upstream_task_id = ?")
    .run('task_reconcile_expired_004')

  const recSummary = await reconcilePendingAsyncTasks({
    ...mockDeps,
    expireMs: 2 * 60 * 60 * 1000,
  })
  assert.equal(recSummary.scanned, 2)
  assert.equal(recSummary.recovered, 1)
  assert.equal(recSummary.released, 1)
  assert.equal(getAsyncBillingJob('task_reconcile_ok_003').status, 'settled')
  assert.equal(getAsyncBillingJob('task_reconcile_expired_004').status, 'released')
  assert.equal(getWalletSummary(alice.id).hold_micro, 0, '所有未决任务结算/释放后 hold_micro 应归零')

  console.log('verify-async-task-recovery: ALL PASSED', recSummary)
} finally {
  try { getBillingDb().close() } catch { /* ignore */ }
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
