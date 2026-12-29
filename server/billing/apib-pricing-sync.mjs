/**
 * apib.ai (APIMart) 官方公开定价自动同步模块。
 *
 * 数据源：GET https://apib.ai/api/pricing/models/all（无需登录，单次返回全量 250+ 模型黄金会员折后价）。
 * 核心原则：
 * 1. 上游成本按黄金会员价（after_discount）× CREDITS_PER_USD (10) 折算为 Credits；
 * 2. 统一套用平台当前加价倍率（默认 +20%，即 RECOMMENDED_MARKUP_RATE）；
 * 3. 严格保留管理员手动覆盖优先级：仅新增缺失规则或更新 updated_by IN ('system', 'apib-sync') 的规则；
 * 4. 对 seedance-2.5 保留「无参考视频（官价 ~2.16/s）」与「带参考视频（-ref 实测防穿仓 ~3.38/s）」两档；
 * 5. 网络异常/超时/非 200 时静默降级告警，绝不阻塞服务启动或主链路。
 */
import { getApimartFetch } from '../apimart-network.mjs'
import { CREDITS_PER_USD, microFromCredits } from './constants.mjs'
import { getBillingDb, isBillingDbOpen, withBillingTxn } from './db.mjs'
import {
  RECOMMENDED_MARKUP_RATE,
  invalidatePriceRulesCache,
  seedPriceCatalogIfEmpty,
} from './price-catalog.mjs'

export const DEFAULT_APIB_PRICING_URL = 'https://apib.ai/api/pricing/models/all'
export const DEFAULT_SYNC_INTERVAL_MS = 6 * 60 * 60_000 // 6 小时定时同步
export const DEFAULT_SYNC_TIMEOUT_MS = 15_000

const SYNC_OPERATOR = 'apib-sync'

/** seedance-2.5 带参考视频防穿仓分档（按 5.04s 实测 281,700 tok = 16.902 Credits → 3.38/s） */
const SEEDANCE_25_REF_TIERS = [
  { spec_key: '480p-ref', credits_per_unit: 1.5, note: 'apib-sync: seedance-2.5 480p 带参考视频防穿仓分档' },
  { spec_key: '720p-ref', credits_per_unit: 3.38, note: 'apib-sync: seedance-2.5 720p 带参考视频实测分档' },
  { spec_key: '1080p-ref', credits_per_unit: 7.605, note: 'apib-sync: seedance-2.5 1080p 带参考视频防穿仓分档' },
  { spec_key: '4k-ref', credits_per_unit: 12.168, note: 'apib-sync: seedance-2.5 4K 带参考视频防穿仓分档' },
  { spec_key: 'default-ref', credits_per_unit: 3.38, note: 'apib-sync: seedance-2.5 默认带参考视频分档' },
]

let syncTimer = null
let inflightSync = null
let lastSyncStatus = {
  lastAttemptAt: null,
  lastSuccessAt: null,
  ok: false,
  error: null,
  sourceUrl: DEFAULT_APIB_PRICING_URL,
  stats: null,
}

function positiveNum(v) {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

function pickGoldUsdPrice(item) {
  if (!item || typeof item !== 'object') return null
  return (
    positiveNum(item.after_discount) ??
    positiveNum(item.member_prices?.gold) ??
    positiveNum(item.original_price)
  )
}

export function normalizeImageSpecFromApibKey(rawKey) {
  const k = String(rawKey || '').trim()
  const lower = k.toLowerCase()
  if (!lower || lower === 'default') return 'default'
  if (lower === '0.5k') return '0.5K'
  if (lower === '1.5k') return '1.5K'
  if (lower === '1k') return '1K'
  if (lower === '2k') return '2K'
  if (lower === '4k') return '4K'
  if (lower === '8k') return '8K'

  // 复合分辨率键：如 1K@low / 1K@medium / 2K@medium / flare@1K / flare@2K / flare@4K / 1K-LONG / 2K-LONG
  const compoundK = lower.match(/(?:^|[@\-_:/])(1|2|4|8)k(?:$|[@\-_:/])/)
  if (compoundK) {
    return `${compoundK[1]}K`
  }

  // 百万像素分档键：如 1MP / 2MP / 3MP / 4MP / 8MP / 16MP（flux-2-flex/max/pro, flux-3.1-image）
  const mpMatch = lower.match(/(?:^|[@\-_:/])(\d+(?:\.\d+)?)mp(?:$|[@\-_:/])/)
  if (mpMatch) {
    const mp = Number(mpMatch[1])
    if (Number.isFinite(mp) && mp > 0) {
      if (mp <= 1.5) return '1K'
      if (mp < 4) return '2K'
      return '4K'
    }
  }

  return ''
}

function normalizeVideoSpecFromApibKey(rawKey) {
  const lower = String(rawKey || '').trim().toLowerCase()
  if (!lower || lower === 'default') return 'default'
  // 忽略带 -sound / -audio / -fast 等复合派生键，避免覆盖纯分辨率主规格
  if (lower.includes('sound') || lower.includes('audio') || lower.includes('layer')) return ''
  if (lower === '4k' || lower === '2160p') return '4k'
  if (lower === '1080p' || lower === 'pro') return '1080p'
  if (lower === '720p' || lower === '768p') return '720p'
  if (lower === '480p' || lower === '540p' || lower === '512p') return '480p'
  return ''
}

/**
 * 纯函数：解析 https://apib.ai/api/pricing/models/all 返回的 JSON 为标准化 price_rules 待入库列表。
 * 所有规则挂在 provider_kind = 'apimart' 下，上游成本为黄金会员折后价（Credits）。
 */
export function parseApibPricingPayload(payload, opts = {}) {
  const models = payload?.data?.models || payload?.models || null
  if (!models || typeof models !== 'object') {
    throw new Error('apib.ai 定价响应缺少 data.models 字段')
  }
  const markupRate =
    Number.isFinite(Number(opts.markupRate)) && Number(opts.markupRate) >= 0
      ? Number(opts.markupRate)
      : RECOMMENDED_MARKUP_RATE

  const dedup = new Map()
  const addRule = (rule, { preferHigher = false } = {}) => {
    const key = `${rule.provider_kind}|${rule.capability}|${rule.model_key}|${rule.metric}|${rule.spec_key}`
    const prev = dedup.get(key)
    if (!prev) {
      dedup.set(key, rule)
      return
    }
    if (preferHigher && Number(rule.upstream_unit_micro) > Number(prev.upstream_unit_micro)) {
      dedup.set(key, rule)
    }
  }

  // 1. 文本 / 多模态大模型（LLM）
  const llmList = Array.isArray(models.llm) ? models.llm : []
  for (const m of llmList) {
    const modelId = String(m?.id || m?.model || '').trim().toLowerCase()
    if (!modelId) continue
    const inUsdPer1M =
      positiveNum(m.input_price_per_1m_after_discount) ?? positiveNum(m.input_price_per_1m)
    const outUsdPer1M =
      positiveNum(m.output_price_per_1m_after_discount) ?? positiveNum(m.output_price_per_1m)
    if (inUsdPer1M) {
      const creditsPerToken = (inUsdPer1M * CREDITS_PER_USD) / 1_000_000
      addRule({
        provider_kind: 'apimart',
        capability: 'text',
        model_key: modelId,
        metric: 'text_in',
        spec_key: 'default',
        upstream_unit_micro: Math.max(1, microFromCredits(creditsPerToken)),
        markup_mode: 'rate_add',
        markup_rate: markupRate,
        note: `apib-sync: ${modelId} 输入 ($${inUsdPer1M}/1M)`,
      })
    }
    if (outUsdPer1M) {
      const creditsPerToken = (outUsdPer1M * CREDITS_PER_USD) / 1_000_000
      addRule({
        provider_kind: 'apimart',
        capability: 'text',
        model_key: modelId,
        metric: 'text_out',
        spec_key: 'default',
        upstream_unit_micro: Math.max(1, microFromCredits(creditsPerToken)),
        markup_mode: 'rate_add',
        markup_rate: markupRate,
        note: `apib-sync: ${modelId} 输出 ($${outUsdPer1M}/1M)`,
      })
    }
  }

  // 2. 图像模型（Image）
  const imgList = Array.isArray(models.image) ? models.image : []
  for (const m of imgList) {
    const modelId = String(m?.id || m?.model || '').trim().toLowerCase()
    if (!modelId) continue
    const fp = m?.fixed_prices
    const items = Array.isArray(fp?.items) ? fp.items : []
    let addedDefault = false
    const addedBySpec = new Map()
    if (fp?.unit === 'usd_per_image' && items.length > 0) {
      for (const item of items) {
        const specKey = normalizeImageSpecFromApibKey(item?.key)
        if (!specKey) continue
        const usd = pickGoldUsdPrice(item)
        if (!usd) continue
        if (specKey === 'default') addedDefault = true
        const prevUsd = addedBySpec.get(specKey)
        if (prevUsd === undefined || usd > prevUsd) {
          addedBySpec.set(specKey, usd)
        }
        // 同一规范档位若有多个复合键（如 1K@low vs 1K@medium、4MP vs 8MP），取较高成本防倒挂
        addRule(
          {
            provider_kind: 'apimart',
            capability: 'image',
            model_key: modelId,
            metric: 'image',
            spec_key: specKey,
            upstream_unit_micro: Math.max(1, microFromCredits(usd * CREDITS_PER_USD)),
            markup_mode: 'rate_add',
            markup_rate: markupRate,
            note: `apib-sync: ${modelId} ${specKey} ($${usd}/张)`,
          },
          { preferHigher: true },
        )
      }
    }
    if (!addedDefault) {
      let defUsd = pickGoldUsdPrice(m?.default_price)
      if (!defUsd && addedBySpec.size > 0) {
        // 无 default_price 的纯分档模型（如 flux-2-flex）自动按 1K -> 2K -> 最低档补齐 default，避免掉进通配符 '*'
        defUsd =
          addedBySpec.get('1K') ??
          addedBySpec.get('2K') ??
          Math.min(...addedBySpec.values())
      }
      if (defUsd) {
        addRule({
          provider_kind: 'apimart',
          capability: 'image',
          model_key: modelId,
          metric: 'image',
          spec_key: 'default',
          upstream_unit_micro: Math.max(1, microFromCredits(defUsd * CREDITS_PER_USD)),
          markup_mode: 'rate_add',
          markup_rate: markupRate,
          note: `apib-sync: ${modelId} default ($${defUsd}/张)`,
        })
      }
    }
  }

  // 3. 视频模型（Video）
  const vidList = Array.isArray(models.video) ? models.video : []
  for (const m of vidList) {
    const modelId = String(m?.id || m?.model || '').trim().toLowerCase()
    if (!modelId) continue
    const fp = m?.fixed_prices
    const items = Array.isArray(fp?.items) ? fp.items : []
    if (fp?.unit === 'usd_per_second' && items.length > 0) {
      let hasDefault = false
      let fallback720Usd = null
      let firstUsd = null
      for (const item of items) {
        const specKey = normalizeVideoSpecFromApibKey(item?.key)
        if (!specKey) continue
        const usd = pickGoldUsdPrice(item)
        if (!usd) continue
        if (firstUsd === null) firstUsd = usd
        if (specKey === '720p') fallback720Usd = usd
        if (specKey === 'default') hasDefault = true
        addRule({
          provider_kind: 'apimart',
          capability: 'video',
          model_key: modelId,
          metric: 'video_second',
          spec_key: specKey,
          upstream_unit_micro: Math.max(1, microFromCredits(usd * CREDITS_PER_USD)),
          markup_mode: 'rate_add',
          markup_rate: markupRate,
          note: `apib-sync: ${modelId} ${specKey} ($${usd}/秒)`,
        })
      }
      if (!hasDefault && (fallback720Usd || firstUsd)) {
        const usd = fallback720Usd || firstUsd
        addRule({
          provider_kind: 'apimart',
          capability: 'video',
          model_key: modelId,
          metric: 'video_second',
          spec_key: 'default',
          upstream_unit_micro: Math.max(1, microFromCredits(usd * CREDITS_PER_USD)),
          markup_mode: 'rate_add',
          markup_rate: markupRate,
          note: `apib-sync: ${modelId} default ($${usd}/秒)`,
        })
      }
      // seedance-2.5 同步官价（无参考视频）的同时，必须保留带参考视频 -ref 防穿仓分档
      if (modelId === 'seedance-2.5') {
        for (const refTier of SEEDANCE_25_REF_TIERS) {
          addRule({
            provider_kind: 'apimart',
            capability: 'video',
            model_key: 'seedance-2.5',
            metric: 'video_second',
            spec_key: refTier.spec_key,
            upstream_unit_micro: microFromCredits(refTier.credits_per_unit),
            markup_mode: 'rate_add',
            markup_rate: markupRate,
            note: refTier.note,
          })
        }
      }
    }
  }

  // 4. 音频 / 音乐模型（Audio，支持 Suno / Flow Music 按子动作 action 分档同步）
  const audioList = Array.isArray(models.audio) ? models.audio : []
  const normalizeAudioActionSpec = (rawKey) => {
    const k = String(rawKey || '').trim().toLowerCase()
    if (!k || k === 'default') return 'default'
    if (k === 'music' || k.startsWith('music-') || k === 'generate' || k.startsWith('generate-')) return 'music'
    if (k === 'sounds' || k.startsWith('sounds-')) return 'sounds'
    if (k === 'lyrics' || k.startsWith('lyrics-')) return 'lyrics'
    if (k === 'extend' || k.startsWith('extend-')) return 'extend'
    if (k === 'cover' || k.startsWith('cover-')) return 'cover'
    if (k === 'stems' || k.startsWith('stems-')) return 'stems'
    return ''
  }
  for (const m of audioList) {
    const modelId = String(m?.id || m?.model || '').trim().toLowerCase()
    if (!modelId) continue
    const fp = m?.fixed_prices
    const items = Array.isArray(fp?.items) ? fp.items : []
    if (fp?.unit === 'usd_per_call' && items.length > 0) {
      const defItem = items.find((it) => String(it?.key || '').toLowerCase() === 'default' || it?.is_default) || items[0]
      const defUsd = pickGoldUsdPrice(defItem)
      if (defUsd) {
        addRule({
          provider_kind: 'apimart',
          capability: 'audio',
          model_key: modelId,
          metric: 'request',
          spec_key: 'default',
          upstream_unit_micro: Math.max(1, microFromCredits(defUsd * CREDITS_PER_USD)),
          markup_mode: 'rate_add',
          markup_rate: markupRate,
          note: `apib-sync: ${modelId} 按次 ($${defUsd}/次)`,
        })
      }
      // 同步子动作分档（如 suno 的 music=$0.05 / sounds=$0.0096 / lyrics=$0.008；flowmusic 的 lyrics=$0.02）
      for (const item of items) {
        const specKey = normalizeAudioActionSpec(item?.key)
        if (!specKey || specKey === 'default') continue
        const usd = pickGoldUsdPrice(item)
        if (!usd) continue
        addRule(
          {
            provider_kind: 'apimart',
            capability: 'audio',
            model_key: modelId,
            metric: 'request',
            spec_key: specKey,
            upstream_unit_micro: Math.max(1, microFromCredits(usd * CREDITS_PER_USD)),
            markup_mode: 'rate_add',
            markup_rate: markupRate,
            note: `apib-sync: ${modelId} ${specKey} ($${usd}/次)`,
          },
          { preferHigher: true },
        )
      }
    }
  }

  return [...dedup.values()]
}

/**
 * 将解析后的 apib.ai 价目规则写入 price_rules：
 * - 缺失规则 → INSERT（updated_by = 'apib-sync'）
 * - 已有规则且 updated_by IN ('system', 'apib-sync') → UPDATE 上游单价与备注（保留现行 markup_mode/markup_rate，若为新建则用统一加价率）
 * - 已有规则且由管理员人工修改（updated_by NOT IN ('system', 'apib-sync')）→ 跳过不覆盖！
 */
export function applyApibPricingRules(rules) {
  if (!Array.isArray(rules) || rules.length === 0) {
    return { total: 0, inserted: 0, updated: 0, unchanged: 0, skippedManual: 0 }
  }
  seedPriceCatalogIfEmpty()

  const stats = withBillingTxn((d) => {
    const findStmt = d.prepare(
      'SELECT id, upstream_unit_micro, updated_by, note FROM price_rules WHERE provider_kind = ? AND capability = ? AND model_key = ? AND metric = ? AND spec_key = ?',
    )
    const insStmt = d.prepare(
      `INSERT INTO price_rules
       (provider_kind, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, datetime('now'))`,
    )
    const updStmt = d.prepare(
      `UPDATE price_rules
       SET upstream_unit_micro = ?, note = ?, updated_by = ?, updated_at = datetime('now')
       WHERE id = ?`,
    )

    let inserted = 0
    let updated = 0
    let unchanged = 0
    let skippedManual = 0

    for (const r of rules) {
      const existing = findStmt.get(r.provider_kind, r.capability, r.model_key, r.metric, r.spec_key)
      if (!existing) {
        // 若管理员已手工覆盖全局 '*' 同模型同规格规则，同步不插入渠道级规则避免遮蔽管理员手动定价
        if (r.provider_kind !== '*') {
          const globalRow = findStmt.get('*', r.capability, r.model_key, r.metric, r.spec_key)
          if (globalRow) {
            const globalOwner = String(globalRow.updated_by || '').trim().toLowerCase()
            if (globalOwner !== 'system' && globalOwner !== SYNC_OPERATOR) {
              skippedManual++
              continue
            }
          }
        }
        insStmt.run(
          r.provider_kind,
          r.capability,
          r.model_key,
          r.metric,
          r.spec_key,
          r.upstream_unit_micro,
          r.markup_mode || 'rate_add',
          r.markup_rate ?? RECOMMENDED_MARKUP_RATE,
          r.note || 'apib-sync',
          SYNC_OPERATOR,
        )
        inserted++
        continue
      }

      const owner = String(existing.updated_by || '').trim().toLowerCase()
      if (owner !== 'system' && owner !== SYNC_OPERATOR) {
        skippedManual++
        continue
      }

      if (Number(existing.upstream_unit_micro) === Number(r.upstream_unit_micro)) {
        unchanged++
        continue
      }

      updStmt.run(r.upstream_unit_micro, r.note || existing.note || 'apib-sync', SYNC_OPERATOR, existing.id)
      updated++
    }

    return { total: rules.length, inserted, updated, unchanged, skippedManual }
  })

  if (stats.inserted > 0 || stats.updated > 0) {
    invalidatePriceRulesCache()
  }
  return stats
}

/** 立即从 apib.ai 拉取并同步全量价目表（网络异常时安全降级返回 ok:false，绝不抛错阻断启动） */
export async function syncApibPricingNow({
  url = process.env.APIB_PRICING_URL || DEFAULT_APIB_PRICING_URL,
  timeoutMs = DEFAULT_SYNC_TIMEOUT_MS,
  fetchImpl = null,
  markupRate = RECOMMENDED_MARKUP_RATE,
  log = (msg) => console.log(msg),
} = {}) {
  if (inflightSync) return inflightSync

  const run = (async () => {
    const attemptAt = new Date().toISOString()
    lastSyncStatus = { ...lastSyncStatus, lastAttemptAt: attemptAt, sourceUrl: url }
    if (!isBillingDbOpen()) {
      const errMsg = 'billing DB 尚未打开，跳过 apib.ai 价目同步'
      lastSyncStatus = { ...lastSyncStatus, ok: false, error: errMsg }
      return { ok: false, error: errMsg, stats: null }
    }
    try {
      const doFetch = typeof fetchImpl === 'function' ? fetchImpl : getApimartFetch()
      const res = await doFetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res || !res.ok) {
        throw new Error(`HTTP ${res?.status || 'unknown'}`)
      }
      const json = await res.json()
      const parsedRules = parseApibPricingPayload(json, { markupRate })
      const stats = applyApibPricingRules(parsedRules)
      lastSyncStatus = {
        lastAttemptAt: attemptAt,
        lastSuccessAt: new Date().toISOString(),
        ok: true,
        error: null,
        sourceUrl: url,
        stats,
      }
      log(
        `[billing] apib.ai 价目同步完成：共解析 ${stats.total} 条（新增 ${stats.inserted}、更新 ${stats.updated}、未变 ${stats.unchanged}、保留人工覆盖 ${stats.skippedManual}）`,
      )
      return { ok: true, stats, syncedAt: lastSyncStatus.lastSuccessAt }
    } catch (e) {
      const errMsg = e?.message || String(e)
      lastSyncStatus = {
        ...lastSyncStatus,
        ok: false,
        error: errMsg,
      }
      console.warn(`[billing] apib.ai 价目同步失败（已安全降级保留本地价目）：${errMsg}`)
      return { ok: false, error: errMsg, stats: null }
    } finally {
      inflightSync = null
    }
  })()

  inflightSync = run
  return run
}

/** 启动拉取 + 定时同步调度器（不阻塞启动，定时器 unref 不阻止进程退出） */
export function startApibPricingSyncScheduler({
  intervalMs = Number(process.env.APIB_PRICING_SYNC_INTERVAL_MS) || DEFAULT_SYNC_INTERVAL_MS,
  immediate = true,
  log = (msg) => console.log(msg),
} = {}) {
  if (process.env.SB_DISABLE_APIB_PRICING_SYNC === '1') {
    return () => {}
  }
  stopApibPricingSyncScheduler()
  if (immediate) {
    void syncApibPricingNow({ log })
  }
  const safeInterval = Math.max(60_000, Number(intervalMs) || DEFAULT_SYNC_INTERVAL_MS)
  syncTimer = setInterval(() => {
    void syncApibPricingNow({ log })
  }, safeInterval)
  if (typeof syncTimer.unref === 'function') syncTimer.unref()
  return stopApibPricingSyncScheduler
}

export function stopApibPricingSyncScheduler() {
  if (syncTimer) {
    clearInterval(syncTimer)
    syncTimer = null
  }
}

export function getApibPricingSyncStatus() {
  return { ...lastSyncStatus }
}
