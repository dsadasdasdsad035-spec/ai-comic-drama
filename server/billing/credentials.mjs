import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { normalizeProviderKind } from './price-catalog.mjs'

/** 本地免费渠道 kind（永不计费） */
export const LOCAL_FREE_PROVIDER_KINDS = new Set([
  'local',
  'macos-say',
  'say',
  'edge-tts',
  'ollama',
  'lmstudio',
  'free',
  'none',
])

/**
 * 全平台渠道托管环境变量映射（app.ts 与 guard.mjs 唯一真相来源）。
 * 注意：顺序与 providerKey() 读取优先级严格一致。
 */
export const PROVIDER_MANAGED_ENV_KEYS = {
  apimart: ['APIMART_API_KEY', 'APIB_API_KEY'],
  ark: ['ARK_API_KEY', 'VOLC_ARK_API_KEY'],
  'ark-plan': ['ARK_AGENT_PLAN_API_KEY', 'ARK_PLAN_API_KEY', 'VOLC_API_KEY'],
  openai: ['OPENAI_API_KEY'],
  deepseek: ['DEEPSEEK_API_KEY'],
  minimax: ['MINIMAX_API_KEY'],
  elevenlabs: ['ELEVENLABS_API_KEY'],
  'volc-tts': [
    'VOLC_TTS_API_KEY',
    'VOLC_TTS_TOKEN',
    'VOLC_TTS_ACCESS_TOKEN',
    'ARK_AGENT_PLAN_API_KEY',
    'ARK_PLAN_API_KEY',
    'VOLC_API_KEY',
  ],
  'sync-labs': ['SYNC_LABS_API_KEY'],
  anthropic: ['ANTHROPIC_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  google: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'],
  qwen: ['DASHSCOPE_API_KEY', 'QWEN_API_KEY'],
  dashscope: ['DASHSCOPE_API_KEY'],
  kling: ['KLING_API_KEY'],
  vidu: ['VIDU_API_KEY'],
  runway: ['RUNWAY_API_KEY'],
  suno: ['SUNO_API_KEY'],
}

const LEGACY_ARK_READER_KEY = Symbol.for('storyboard.legacyArkKeyReader')

/** 注册旧全局 settings.apiKey 读取器（供 server/app.ts 注入，跨源码/esbuild bundle 共享） */
export function registerLegacyArkKeyReader(fn) {
  globalThis[LEGACY_ARK_READER_KEY] = typeof fn === 'function' ? fn : null
}

function readLegacyArkSettingKey(opts) {
  if (opts && opts.legacyArkApiKey !== undefined) {
    return String(opts.legacyArkApiKey || '').trim()
  }
  const reader = globalThis[LEGACY_ARK_READER_KEY]
  if (typeof reader === 'function') {
    try {
      return String(reader() || '').trim()
    } catch {
      return ''
    }
  }
  return ''
}

/**
 * 找 Key 的 `.env` 文件清单（优先级：~/.canghe-skills/.env > ./.canghe-skills/.env > ./.env）。
 * 测试中可设 SB_IGNORE_DOTENV=1 隔离宿主机 .env 文件。
 */
export function envKeyFiles(cwd = process.cwd()) {
  if (process.env.SB_IGNORE_DOTENV === '1') return []
  return [
    path.join(os.homedir(), '.canghe-skills', '.env'),
    path.join(cwd, '.canghe-skills', '.env'),
    path.join(cwd, '.env'),
  ]
}

function readKeyFromDotEnvFiles(name, cwd = process.cwd()) {
  const keyName = String(name || '').trim()
  if (!keyName) return ''
  const re = new RegExp(`^\\s*(?:export\\s+)?${keyName}\\s*=\\s*(.+)$`, 'm')
  for (const f of envKeyFiles(cwd)) {
    try {
      const m = fs.readFileSync(f, 'utf8').match(re)
      if (m) {
        const val = m[1].trim().replace(/^["']|["']$/g, '').trim()
        if (val) return val
      }
    } catch {
      /* 文件不存在或不可读，继续查下一个 */
    }
  }
  return ''
}

/** 统一从 .canghe-skills/.env / ./.env / process.env 读取指定 KEY */
export function readEnvKey(name, cwd = process.cwd()) {
  const fromFile = readKeyFromDotEnvFiles(name, cwd)
  if (fromFile) return fromFile
  const fromProc = String(process.env[name] || '').trim()
  return fromProc || null
}

/** 解析渠道的有效计费 kind（识别 id==='deepseek' 等 kind='openai' 特例） */
export function effectiveProviderKind(provider) {
  if (!provider || typeof provider !== 'object') return ''
  const id = String(provider.id || '').trim().toLowerCase()
  const kind = normalizeProviderKind(provider.kind, '')
  if (id === 'deepseek' || kind === 'deepseek') return 'deepseek'
  if (id === 'sync-labs' || kind === 'sync-labs') return 'sync-labs'
  return kind || id
}

/** 渠道是否为本地免费工具 */
export function isLocalFreeProvider(provider) {
  if (!provider || typeof provider !== 'object') return false
  if (provider.local === true || provider.isFree === true || provider.free === true) return true
  const kind = effectiveProviderKind(provider)
  return Boolean(kind && LOCAL_FREE_PROVIDER_KINDS.has(kind))
}

/** 该渠道认哪些托管环境变量名（与 providerKey 读取顺序完全一致） */
export function providerEnvNames(provider) {
  if (!provider || typeof provider !== 'object') return []
  const effKind = effectiveProviderKind(provider)
  if (effKind && Array.isArray(PROVIDER_MANAGED_ENV_KEYS[effKind])) {
    return PROVIDER_MANAGED_ENV_KEYS[effKind]
  }
  const rawKind = normalizeProviderKind(provider.kind, '')
  if (rawKind && Array.isArray(PROVIDER_MANAGED_ENV_KEYS[rawKind])) {
    return PROVIDER_MANAGED_ENV_KEYS[rawKind]
  }
  return []
}

/**
 * 单一凭据解析器：app.ts 与 guard.mjs 共同调用，彻底消除静默跳过扣费。
 *
 * 优先级：
 * 1. provider.apiKey（用户自带 BYOK）→ source: 'byok'
 * 2. .canghe-skills/.env / ./.env 托管凭据 → source: 'platform_dotenv'
 * 3. process.env 托管凭据 → source: 'platform_env'
 * 4. 旧全局 settings.apiKey（仅 ark 渠道且 provider.apiKey 留空时）→ source: 'platform_legacy_setting'
 * 5. 无可用凭据 → source: 'none'
 */
export function resolveProviderCredential(provider, opts = {}) {
  const providerKind = effectiveProviderKind(provider) || '*'
  if (!provider || typeof provider !== 'object' || isLocalFreeProvider(provider)) {
    return { apiKey: '', source: 'none', envName: '', providerKind }
  }
  const own = String(provider.apiKey || '').trim()
  if (own) {
    return { apiKey: own, source: 'byok', envName: '', providerKind }
  }

  // 桌面端远端计费模式下严禁本地回落读取平台 APIMart/APIB Key
  if (providerKind === 'apimart' && opts.blockRemoteApimartEnv) {
    return { apiKey: '', source: 'none', envName: '', providerKind }
  }

  const cwd = opts.cwd || process.cwd()
  const envNames = providerEnvNames(provider)

  // 先检查各 .env 文件，再检查 process.env（保持与 app.ts 既有优先级一致）
  for (const name of envNames) {
    const val = readKeyFromDotEnvFiles(name, cwd)
    if (val) {
      return { apiKey: val, source: 'platform_dotenv', envName: name, providerKind }
    }
  }
  for (const name of envNames) {
    const val = String(process.env[name] || '').trim()
    if (val) {
      return { apiKey: val, source: 'platform_env', envName: name, providerKind }
    }
  }

  // 兼容旧全局 settings.apiKey（仅方舟 ark 渠道）
  if (providerKind === 'ark') {
    const legacy = readLegacyArkSettingKey(opts)
    if (legacy) {
      return { apiKey: legacy, source: 'platform_legacy_setting', envName: 'settings.apiKey', providerKind }
    }
  }

  return { apiKey: '', source: 'none', envName: '', providerKind }
}
