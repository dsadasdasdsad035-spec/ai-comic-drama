import type { AppSettings, ModelEntry } from './api'
import { isRunnableModel, modelHasCap } from './modelCaps'

/** 手选 modelKey 优先，否则设置页该能力默认；均空则返回空串 */
export function resolveCapModelKey(
  pickKey: string | undefined,
  settings: AppSettings | null,
  cap: 'image' | 'audio' | 'music' | 'text',
): string {
  const pick = String(pickKey || '').trim()
  if (pick) return pick
  return String(settings?.defaults?.[cap] || '').trim()
}

export function resolveImageModelKey(pickKey: string | undefined, settings: AppSettings | null): string {
  return resolveCapModelKey(pickKey, settings, 'image')
}

export function resolveAudioModelKey(pickKey: string | undefined, settings: AppSettings | null): string {
  return resolveCapModelKey(pickKey, settings, 'audio')
}

export function resolveMusicModelKey(pickKey: string | undefined, settings: AppSettings | null): string {
  return resolveCapModelKey(pickKey, settings, 'music')
}

/** 音频卡：Flow Music / Suno AI Music 等文生音乐模型（非 TTS） */
export function isMusicAudioModel(entry: ModelEntry | undefined | null): boolean {
  if (!entry) return false
  return (
    Boolean(entry.features?.music) ||
    /^(?:flow[-_ ]?music|suno|ai[-_ ]?music)(?:[-_. ]v?6(?:\.1|-1)?(?:[-_. ](?:wild|mini))?)?$/i.test(
      String(entry.model || '').trim(),
    )
  )
}

export function resolveTextModelKey(pickKey: string | undefined, settings: AppSettings | null): string {
  const pick = String(pickKey || '').trim()
  if (pick) return pick
  return String(settings?.defaults?.text || settings?.defaults?.textPro || '').trim()
}

export function imageModelReady(
  modelKey: string | undefined,
  models: ModelEntry[],
): { ok: true; entry: ModelEntry } | { ok: false; reason: string } {
  const runnable = models.filter((m) => modelHasCap(m, 'image') && isRunnableModel(m))
  if (runnable.length === 0) {
    return { ok: false, reason: '设置页还没有可用的生图模型' }
  }
  const key = String(modelKey || '').trim()
  if (!key) {
    return { ok: false, reason: '请在此选择生图模型，或在设置页配置图像默认' }
  }
  const entry = models.find((m) => m.key === key)
  if (!entry || !modelHasCap(entry, 'image')) {
    return { ok: false, reason: '无效的生图模型' }
  }
  if (!isRunnableModel(entry)) {
    return { ok: false, reason: '该生图模型尚未接入' }
  }
  return { ok: true, entry }
}

function voiceAudioModels(models: ModelEntry[]): ModelEntry[] {
  return models.filter((m) => modelHasCap(m, 'audio') && isRunnableModel(m) && !isMusicAudioModel(m))
}

function musicGenModels(models: ModelEntry[]): ModelEntry[] {
  return models.filter((m) => modelHasCap(m, 'audio') && isRunnableModel(m) && isMusicAudioModel(m))
}

export function audioModelReady(
  modelKey: string | undefined,
  models: ModelEntry[],
): { ok: true; entry: ModelEntry } | { ok: false; reason: string } {
  const runnable = voiceAudioModels(models)
  if (runnable.length === 0) {
    return { ok: false, reason: '设置页还没有可用的音频模型' }
  }
  const key = String(modelKey || '').trim()
  if (!key) {
    return { ok: false, reason: '请在此选择音频模型，或在设置页配置配音默认' }
  }
  const entry = models.find((m) => m.key === key)
  if (!entry || !modelHasCap(entry, 'audio')) {
    return { ok: false, reason: '无效的音频模型' }
  }
  if (!isRunnableModel(entry)) {
    return { ok: false, reason: '该音频模型尚未接入' }
  }
  if (isMusicAudioModel(entry)) {
    return { ok: false, reason: '这是音乐生成模型，请使用音乐素材卡' }
  }
  return { ok: true, entry }
}

export function musicModelReady(
  modelKey: string | undefined,
  models: ModelEntry[],
): { ok: true; entry: ModelEntry } | { ok: false; reason: string } {
  const runnable = musicGenModels(models)
  if (runnable.length === 0) {
    return { ok: false, reason: '设置页还没有可用的音乐模型' }
  }
  const key = String(modelKey || '').trim()
  if (!key) {
    return { ok: false, reason: '请在此选择音乐模型，或在设置页配置音乐默认' }
  }
  const entry = models.find((m) => m.key === key)
  if (!entry || !isMusicAudioModel(entry)) {
    return { ok: false, reason: '无效的音乐模型' }
  }
  if (!isRunnableModel(entry)) {
    return { ok: false, reason: '该音乐模型尚未接入' }
  }
  return { ok: true, entry }
}

export function textModelReady(
  modelKey: string | undefined,
  models: ModelEntry[],
): { ok: true; entry: ModelEntry } | { ok: false; reason: string } {
  const runnable = models.filter(
    (m) => (modelHasCap(m, 'text') || modelHasCap(m, 'textPro')) && isRunnableModel(m),
  )
  if (runnable.length === 0) {
    return { ok: false, reason: '设置页还没有可用的文本模型' }
  }
  const key = String(modelKey || '').trim()
  if (!key) {
    return { ok: false, reason: '请选择文本模型，或在设置页配置文本默认' }
  }
  const entry = models.find((m) => m.key === key)
  if (!entry || (!modelHasCap(entry, 'text') && !modelHasCap(entry, 'textPro'))) {
    return { ok: false, reason: '无效的文本模型' }
  }
  if (!isRunnableModel(entry)) {
    return { ok: false, reason: '该文本模型尚未接入' }
  }
  return { ok: true, entry }
}

/**
 * 音频卡的音色解析：卡上选择 → 当前模型音色目录校验 → 目录第一条兜底。
 *
 * 为什么单独抽出来：提示词生成与按字幕生成两条路径必须共用同一套规则，
 * 否则修一处漏一处；此前实现固定取 `catalog.voices[0]`，用户的选择被忽略。
 */
export function resolveAudioCardVoice(input: {
  /** 卡上保存的音色 id */
  savedVoiceId?: string
  /** 当前配音模型的音色目录 */
  voices: { id: string; label?: string }[]
}): { ok: true; voiceId: string; usedDefault: boolean } | { ok: false; reason: string } {
  const voices = input.voices ?? []
  if (voices.length === 0) {
    return { ok: false, reason: '当前音频模型没有可用音色' }
  }
  const saved = String(input.savedVoiceId || '').trim()
  if (!saved) {
    const first = String(voices[0]?.id || '').trim()
    if (!first) return { ok: false, reason: '当前音频模型没有可用音色' }
    return { ok: true, voiceId: first, usedDefault: true }
  }
  if (voices.some((v) => v.id === saved)) return { ok: true, voiceId: saved, usedDefault: false }
  return {
    ok: false,
    reason: `卡上保存的音色「${saved}」不在当前配音模型的音色目录里，请改选音色或更换配音模型`,
  }
}