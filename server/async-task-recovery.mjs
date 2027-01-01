/**
 * 统一异步任务恢复与启动对账模块（P1 + P2）：
 * - GET  /api/tasks/pending ：列出当前用户（或管理员全量）status='held' 的未决异步任务
 * - POST /api/tasks/recover ：按 upstreamTaskId 校验归属、查上游状态、原子结算、下载落盘并写回业务表
 * - startAsyncTaskReconciler：服务启动后后台非阻塞扫描未决任务，自动续拉已完成产物或清理失败/过期滞留冻结
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import {
  resolveBaseUrl as resolveApimartBaseUrl,
  getTask as getApimartTaskDefault,
  downloadResult as downloadApimartResultDefault,
  imageUrlsFromTask,
  videoUrlFromTask,
  musicTracksFromTask,
} from './apimart.mjs'
import {
  sessionFromRequest,
  prepareRecoverTaskBilling,
  settleRecoverTaskBilling,
  releaseRecoverTaskHold,
} from './billing/guard.mjs'
import { resolveUserRole } from './billing/auth.mjs'
import {
  listPendingAsyncBillingJobs,
  releaseHold,
} from './billing/wallet.mjs'
import { getBillingDb, isBillingDbOpen } from './billing/db.mjs'
import { creditsFromMicro } from './billing/constants.mjs'
import { mediaPath } from './paths.mjs'
import { saveProjectImage, copyIntoProjectMedia } from './media.mjs'
import { createProjectAudioAsset } from './db.mjs'
import { resolveRoot } from './data.mjs'

const DEFAULT_STALE_HOLD_MS = 2 * 60 * 60 * 1000 // 2 小时未完成视为过期滞留冻结

function sendJson(res, status, payload) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

function normalizeTaskStatus(raw) {
  const s = String(raw || '').trim().toLowerCase()
  if (s === 'completed' || s === 'succeeded' || s === 'success') return 'completed'
  if (s === 'failed' || s === 'error' || s === 'cancelled' || s === 'canceled' || s === 'expired') return 'failed'
  return 'running'
}

/** 根据 job.poll_endpoint 查询 APIMart 上游任务（支持 /v1/tasks/ 与 /v1/music/tasks/） */
export async function fetchUpstreamTaskForJob(job, { baseUrl, apiKey, fetchImpl, getTaskImpl = null }) {
  if (typeof getTaskImpl === 'function') {
    return await getTaskImpl({ baseUrl, apiKey, taskId: job.upstream_task_id, pollEndpoint: job.poll_endpoint, job })
  }
  const ep = String(job.poll_endpoint || '/v1/tasks/')
  if (ep.includes('/music/tasks')) {
    const base = resolveApimartBaseUrl(baseUrl)
    const url = `${base}/music/tasks/${encodeURIComponent(job.upstream_task_id)}?language=zh`
    const f = fetchImpl || globalThis.fetch
    const r = await f(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    const text = await r.text()
    if (!r.ok) {
      const err = new Error(`查询上游音乐任务失败 (${r.status}): ${text.slice(0, 200)}`)
      err.status = r.status
      throw err
    }
    const json = JSON.parse(text)
    return json?.data ?? json
  }
  return await getApimartTaskDefault({
    baseUrl,
    apiKey,
    taskId: job.upstream_task_id,
    ...(fetchImpl ? { fetchImpl } : {}),
  })
}

/** 按 job.kind 下载上游产物并落盘（必要时写回 project_audio_assets） */
export async function materializeTaskArtifacts(job, taskData, { root, fetchImpl, downloadImpl = null }) {
  const download = downloadImpl || ((opts) => downloadApimartResultDefault({ ...opts, ...(fetchImpl ? { fetchImpl } : {}) }))
  const kind = String(job.kind || 'video').toLowerCase()
  const projectId = String(job.project_id || '').trim()
  const targetMeta = job.target_meta && typeof job.target_meta === 'object' ? job.target_meta : {}

  if (kind === 'video') {
    const remoteUrl = videoUrlFromTask(taskData)
    if (!remoteUrl) {
      const err = new Error('上游视频任务已完成但未返回视频地址')
      err.status = 422
      throw err
    }
    const dl = await download({ url: remoteUrl })
    const outDir = mediaPath(root, 'videos')
    fs.mkdirSync(outDir, { recursive: true })
    const name = `shot-vid-recover-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.mp4`
    fs.writeFileSync(path.join(outDir, name), dl.bytes)
    return { url: `/videos/${name}`, resultMeta: { kind: 'video', remoteUrl } }
  }

  if (kind === 'music' || kind === 'sfx') {
    const rawTracks = musicTracksFromTask(taskData)
    if (!rawTracks.length) {
      const err = new Error('上游音乐任务已完成但未返回 audio_url')
      err.status = 422
      throw err
    }
    const outDir = mediaPath(root, 'voices')
    fs.mkdirSync(outDir, { recursive: true })
    const savedUrls = []
    const createdAssetIds = []
    const rootDir = resolveRoot(root)
    const category = String(targetMeta.category || (kind === 'sfx' ? 'sfx' : 'bgm'))
    const title = String(targetMeta.title || (kind === 'sfx' ? '恢复音效' : '恢复配乐'))
    for (let i = 0; i < rawTracks.length; i += 1) {
      const tr = rawTracks[i]
      const dl = await download({ url: tr.audioUrl })
      const ext = /wav/i.test(dl.contentType || '') ? 'wav' : 'mp3'
      const prefix = kind === 'sfx' ? 'sfx-recover' : 'music-recover'
      const name = `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`
      const localFile = path.join(outDir, name)
      fs.writeFileSync(localFile, dl.bytes)
      let localUrl = `/voices/${name}`
      if (projectId) {
        try {
          const copied = copyIntoProjectMedia(root, projectId, localFile, name)
          if (copied?.url) localUrl = copied.url
        } catch {
          /* ignore */
        }
        try {
          const savedAsset = createProjectAudioAsset(rootDir, projectId, {
            category,
            title: rawTracks.length > 1 ? `${tr.title || title} (${i + 1})` : tr.title || title,
            audioUrl: localUrl,
            wavUrl: tr.wavUrl || '',
            coverUrl: tr.coverUrl || '',
            duration: tr.duration || 0,
            bpm: tr.bpm || 0,
            provider: 'apimart',
            model: job.model || (kind === 'sfx' ? 'suno' : 'flowmusic'),
            clipId: tr.clipId || '',
            taskId: job.upstream_task_id,
            audioIndex: tr.index || i + 1,
            instrumental: targetMeta.instrumental !== false,
            prompt: String(targetMeta.prompt || ''),
          })
          if (savedAsset?.id) createdAssetIds.push(savedAsset.id)
        } catch {
          /* ignore */
        }
      }
      savedUrls.push(localUrl)
    }
    return {
      url: savedUrls[0],
      resultMeta: { kind, urls: savedUrls, assetIds: createdAssetIds },
    }
  }

  // 默认：image / grid / panel-refine / face-refine / refine / costume
  const urls = imageUrlsFromTask(taskData)
  if (!urls.length) {
    const err = new Error('上游生图任务已完成但未返回图片地址')
    err.status = 422
    throw err
  }
  const savedUrls = []
  const prefix = String(targetMeta.prefix || `recover-${kind}`)
  const outDir = mediaPath(root, 'generated')
  for (const remoteUrl of urls) {
    const dl = await download({ url: remoteUrl })
    const ext = /jpeg|jpg/i.test(dl.contentType || '')
      ? 'jpg'
      : /webp/i.test(dl.contentType || '')
        ? 'webp'
        : 'png'
    if (projectId) {
      const saved = saveProjectImage(root, projectId, dl.bytes, ext, prefix)
      savedUrls.push(saved.url)
    } else {
      fs.mkdirSync(outDir, { recursive: true })
      const name = `${prefix}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.${ext}`
      fs.writeFileSync(path.join(outDir, name), dl.bytes)
      savedUrls.push(`/generated/${name}`)
    }
  }
  return { url: savedUrls[0], resultMeta: { kind, urls: savedUrls } }
}

/** 单条任务恢复核心执行器（供 POST /api/tasks/recover 与启动 Reconciler 共用） */
export async function recoverSingleAsyncTask(
  job,
  { root, resolveApimartConfig, fetchImpl = null, getTaskImpl = null, downloadImpl = null, expireMs = 0 } = {},
) {
  if (!job?.upstream_task_id) {
    return { ok: false, status: 400, message: '无效任务记录' }
  }
  if (job.status === 'settled' && job.result_url) {
    return {
      ok: true,
      status: 200,
      alreadySettled: true,
      upstreamTaskId: job.upstream_task_id,
      kind: job.kind,
      url: job.result_url,
      resultMeta: job.result_meta || {},
    }
  }

  const cfg = typeof resolveApimartConfig === 'function' ? resolveApimartConfig(job) : null
  if (!cfg?.apiKey) {
    return { ok: false, status: 400, kind: 'no-key', message: '未配置 APIMart API Key，无法查询上游任务' }
  }

  const data = await fetchUpstreamTaskForJob(job, {
    baseUrl: cfg.baseUrl,
    apiKey: cfg.apiKey,
    fetchImpl: fetchImpl || cfg.fetchImpl,
    getTaskImpl,
  })
  const normStatus = normalizeTaskStatus(data?.status)

  if (normStatus === 'running') {
    if (expireMs > 0 && job.created_at) {
      const createdMs = Date.parse(job.created_at.includes('T') ? job.created_at : `${job.created_at.replace(' ', 'T')}Z`)
      if (Number.isFinite(createdMs) && Date.now() - createdMs > expireMs) {
        const rel = releaseRecoverTaskHold(job, 'startup_reconcile_expired')
        return {
          ok: false,
          status: 410,
          kind: 'expired',
          released: rel.released,
          upstreamTaskId: job.upstream_task_id,
          message: '任务已超过最大等待时间，已自动释放冻结积分',
        }
      }
    }
    return {
      ok: false,
      status: 409,
      kind: 'still-running',
      upstreamStatus: String(data?.status || 'running'),
      upstreamTaskId: job.upstream_task_id,
      message: `上游任务仍在进行中（${data?.status || 'running'}），请稍后重试`,
    }
  }

  if (normStatus === 'failed') {
    const errMsg = String(data?.error?.message || data?.error || `上游任务 ${data?.status || 'failed'}`)
    const rel = releaseRecoverTaskHold(job, errMsg)
    return {
      ok: false,
      status: 422,
      kind: 'upstream-failed',
      released: rel.released,
      upstreamStatus: String(data?.status || 'failed'),
      upstreamTaskId: job.upstream_task_id,
      message: errMsg,
    }
  }

  // 上游已完成：先原子结算（防白嫖），再下载落盘并回写 result_url
  const materialized = await materializeTaskArtifacts(job, data, {
    root,
    fetchImpl: fetchImpl || cfg.fetchImpl,
    downloadImpl,
  })
  const settleRes = settleRecoverTaskBilling(job, {
    taskData: data,
    resultUrl: materialized.url,
    resultMeta: materialized.resultMeta,
  })
  if (settleRes?.error) {
    return {
      ok: false,
      status: settleRes.error.status || 402,
      ...settleRes.error,
    }
  }

  return {
    ok: true,
    status: 200,
    alreadySettled: Boolean(settleRes?.alreadySettled),
    charged: Boolean(settleRes?.charged),
    totalCharged: settleRes?.totalCharged ?? 0,
    upstreamTaskId: job.upstream_task_id,
    kind: job.kind,
    url: materialized.url,
    resultMeta: materialized.resultMeta,
  }
}

/** 清理超过阈值且无对应 held 任务的孤儿冻结（防止进程崩溃导致 wallets.hold_micro 永久滞留） */
export function releaseStaleOrphanHolds({ staleMs = DEFAULT_STALE_HOLD_MS } = {}) {
  if (!isBillingDbOpen()) return { releasedWallets: 0 }
  const d = getBillingDb()
  const cutoff = Date.now() - Math.max(1000, Number(staleMs) || DEFAULT_STALE_HOLD_MS)
  const rows = d
    .prepare(
      `SELECT w.user_id, w.hold_micro, w.hold_since_ms
       FROM wallets w
       WHERE w.hold_micro > 0
         AND w.hold_since_ms IS NOT NULL
         AND w.hold_since_ms < ?
         AND NOT EXISTS (
           SELECT 1 FROM async_billing_jobs j
           WHERE j.user_id = w.user_id AND j.status = 'held'
         )`,
    )
    .all(cutoff)
  let releasedWallets = 0
  for (const r of rows) {
    const credits = creditsFromMicro(r.hold_micro)
    if (credits > 0) {
      try {
        releaseHold(Number(r.user_id), credits, {
          record_refund: true,
          cap: 'system',
          model: 'orphan_hold_cleanup',
          reason: 'startup_orphan_hold_cleanup',
        })
        releasedWallets += 1
      } catch {
        /* ignore single wallet failure */
      }
    }
  }
  return { releasedWallets }
}

/** 执行一次未决任务对账（供启动自动运行及测试脚本直接调用） */
export async function reconcilePendingAsyncTasks({
  root,
  resolveApimartConfig,
  fetchImpl = null,
  getTaskImpl = null,
  downloadImpl = null,
  expireMs = DEFAULT_STALE_HOLD_MS,
  limit = 100,
} = {}) {
  if (!isBillingDbOpen()) return { scanned: 0, recovered: 0, released: 0, stillRunning: 0, errors: 0, releasedOrphanWallets: 0 }
  const pending = listPendingAsyncBillingJobs({ includeAll: true, limit })
  let recovered = 0
  let released = 0
  let stillRunning = 0
  let errors = 0

  for (const job of pending) {
    try {
      const r = await recoverSingleAsyncTask(job, {
        root,
        resolveApimartConfig,
        fetchImpl,
        getTaskImpl,
        downloadImpl,
        expireMs,
      })
      if (r.ok) recovered += 1
      else if (r.released) released += 1
      else if (r.kind === 'still-running') stillRunning += 1
      else errors += 1
    } catch {
      errors += 1
    }
  }

  const orphan = releaseStaleOrphanHolds({ staleMs: expireMs })
  return {
    scanned: pending.length,
    recovered,
    released,
    stillRunning,
    errors,
    releasedOrphanWallets: orphan.releasedWallets,
  }
}

/** P2：启动后台非阻塞 Reconciler（定时器 unref，绝不阻塞服务启动与退出） */
export function startAsyncTaskReconciler(opts = {}) {
  const delayMs = Number(opts.delayMs ?? 1500)
  const timer = setTimeout(() => {
    void reconcilePendingAsyncTasks(opts).catch((e) => {
      console.warn(`[async-task-reconciler] 启动对账异常：${e?.message || e}`)
    })
  }, Math.max(0, delayMs))
  if (typeof timer.unref === 'function') timer.unref()
  return timer
}

/** P1：处理 GET /api/tasks/pending 与 POST /api/tasks/recover */
export async function handleAsyncTaskRoutes(req, res, url, { root, readJson, resolveApimartConfig, fetchImpl = null, getTaskImpl = null, downloadImpl = null }) {
  const pathname = String(url || '').split('?')[0]

  if (pathname === '/api/tasks/pending') {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, message: '只支持 GET' })
      return true
    }
    const session = sessionFromRequest(req)
    if (!session?.userId) {
      sendJson(res, 401, { ok: false, kind: 'auth', code: 'login_required', message: '请先登录' })
      return true
    }
    const isAdmin = resolveUserRole(session) === 'admin'
    const q = new URL(url, 'http://localhost').searchParams
    const includeAll = isAdmin && (q.get('all') === '1' || q.get('all') === 'true')
    const limit = Number(q.get('limit') || 100)
    const tasks = listPendingAsyncBillingJobs({ userId: session.userId, includeAll, limit })
    sendJson(res, 200, {
      ok: true,
      tasks: tasks.map((t) => ({
        upstreamTaskId: t.upstream_task_id,
        localJobId: t.local_job_id,
        userId: t.user_id,
        providerKind: t.provider_kind,
        kind: t.kind,
        pollEndpoint: t.poll_endpoint,
        model: t.model,
        projectId: t.project_id,
        holdCredits: t.hold_credits,
        status: t.status,
        targetMeta: t.target_meta,
        createdAt: t.created_at,
        updatedAt: t.updated_at,
      })),
    })
    return true
  }

  if (pathname === '/api/tasks/recover') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, message: '只支持 POST' })
      return true
    }
    try {
      const body = (await readJson(req)) || {}
      const upstreamTaskId = String(body.upstreamTaskId || body.taskId || '').trim()
      const prep = prepareRecoverTaskBilling({ req, upstreamTaskId })
      if (prep?.error) {
        sendJson(res, prep.error.status || 400, { ok: false, ...prep.error })
        return true
      }
      const result = await recoverSingleAsyncTask(prep.job, {
        root,
        resolveApimartConfig,
        fetchImpl,
        getTaskImpl,
        downloadImpl,
      })
      const httpStatus = result.status || (result.ok ? 200 : 500)
      sendJson(res, httpStatus, result)
    } catch (e) {
      sendJson(res, 500, { ok: false, message: e?.message || String(e) })
    }
    return true
  }

  return false
}
