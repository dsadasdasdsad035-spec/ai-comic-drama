/**
 * 音频卡「逐句情绪导演」纯函数层：
 * - 统一的前后端表演参数枚举（与 server/app.ts / server/voice-timeline.mjs 同口径）
 * - AI 逐句情绪分析提示词拼装与 JSON 响应归一化
 */

export type CueVoiceEmotion =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'fearful'
  | 'disgusted'
  | 'surprised'
  | 'calm'

export type CueVoicePace = 'slow' | 'normal' | 'fast'
export type CueVoiceVolume = 'whisper' | 'soft' | 'normal' | 'loud' | 'shout'

export type CueVoicePerformance = {
  emotion: CueVoiceEmotion
  intensity?: number
  pace: CueVoicePace
  volume: CueVoiceVolume
  emphasis?: string
}

export const CUE_EMOTION_OPTIONS: { value: CueVoiceEmotion; label: string }[] = [
  { value: 'neutral', label: '中性' },
  { value: 'calm', label: '平静' },
  { value: 'happy', label: '开心' },
  { value: 'sad', label: '悲伤' },
  { value: 'angry', label: '愤怒' },
  { value: 'fearful', label: '恐惧' },
  { value: 'disgusted', label: '厌恶' },
  { value: 'surprised', label: '惊讶' },
]

export const CUE_PACE_OPTIONS: { value: CueVoicePace; label: string }[] = [
  { value: 'slow', label: '慢' },
  { value: 'normal', label: '正常' },
  { value: 'fast', label: '快' },
]

export const CUE_VOLUME_OPTIONS: { value: CueVoiceVolume; label: string }[] = [
  { value: 'whisper', label: '气声' },
  { value: 'soft', label: '轻声' },
  { value: 'normal', label: '正常' },
  { value: 'loud', label: '大声' },
  { value: 'shout', label: '喊叫' },
]

const VALID_EMOTIONS = new Set<string>(CUE_EMOTION_OPTIONS.map((o) => o.value))
const VALID_PACES = new Set<string>(CUE_PACE_OPTIONS.map((o) => o.value))
const VALID_VOLUMES = new Set<string>(CUE_VOLUME_OPTIONS.map((o) => o.value))

export function defaultCuePerformance(): CueVoicePerformance {
  return { emotion: 'neutral', pace: 'normal', volume: 'normal' }
}

export function normalizeCueVoicePerformance(raw: unknown): CueVoicePerformance {
  if (!raw || typeof raw !== 'object') return defaultCuePerformance()
  const obj = raw as Record<string, unknown>
  const eRaw = String(obj.emotion ?? '').trim().toLowerCase()
  const emotion: CueVoiceEmotion = VALID_EMOTIONS.has(eRaw)
    ? (eRaw as CueVoiceEmotion)
    : 'neutral'
  const pRaw = String(obj.pace ?? '').trim().toLowerCase()
  const pace: CueVoicePace = VALID_PACES.has(pRaw) ? (pRaw as CueVoicePace) : 'normal'
  const vRaw = String(obj.volume ?? '').trim().toLowerCase()
  const volume: CueVoiceVolume = VALID_VOLUMES.has(vRaw)
    ? (vRaw as CueVoiceVolume)
    : 'normal'
  const out: CueVoicePerformance = { emotion, pace, volume }
  if (emotion !== 'neutral') {
    const n = Number(obj.intensity)
    out.intensity = Number.isFinite(n) ? Math.max(1, Math.min(5, Math.round(n))) : 3
  }
  const emphasis = String(obj.emphasis ?? '').trim().slice(0, 60)
  if (emphasis) out.emphasis = emphasis
  return out
}

export function hasNonDefaultCuePerformance(p: CueVoicePerformance | undefined): boolean {
  if (!p) return false
  return (
    p.emotion !== 'neutral' ||
    p.pace !== 'normal' ||
    p.volume !== 'normal' ||
    Boolean(String(p.emphasis ?? '').trim())
  )
}

export function cueEmotionDirectorSystemPrompt(): string {
  return [
    '你是配音导演助手。请通读用户提供的全部字幕台词，结合上下文情绪起伏和导演说明（可能包含逐句语气/重音脚本），为每一句分配最贴合表演的语音参数。',
    '输出必须是严格 JSON 对象：{ "items": [ { "index": 1, "emotion": "...", "intensity": 3, "pace": "...", "volume": "...", "emphasis": "..." } ] }。',
    '允许值：',
    '- emotion: neutral | calm | happy | sad | angry | fearful | disgusted | surprised',
    '- intensity: 1 到 5 的整数（情绪强度；emotion 为 neutral 时可省略或填 1）',
    '- pace: slow | normal | fast',
    '- volume: whisper | soft | normal | loud | shout',
    '- emphasis: 可选，不超过 60 字的细腻语气/重音说明（如「低沉傲慢，“彪哥”二字重音上扬」「压低嗓音厉声威慑」；若导演说明中有对应表演要求务必提炼保留）',
    'items 必须覆盖每一句（index 从 1 开始递增）；不要输出 JSON 以外的任何文字或 markdown 围栏。',
  ].join('\n')
}

export function cueEmotionDirectorUserPrompt(
  cues: { text: string }[],
  directorNote?: string,
): string {
  const lines: string[] = []
  const note = String(directorNote ?? '').trim()
  if (note) lines.push(`导演说明：${note}`)
  lines.push('台词列表：')
  cues.forEach((c, i) => {
    lines.push(`${i + 1}. ${String(c.text ?? '').trim()}`)
  })
  return lines.join('\n')
}

export function parseCuePerformancesFromLlm(
  rawText: string,
  cueCount: number,
): { ok: true; items: CueVoicePerformance[] } | { ok: false; error: string } {
  if (cueCount <= 0) return { ok: false, error: '没有可分析的字幕台词' }
  let s = String(rawText || '').trim()
  const fence = s.match(/^```(?:json)?\s*\n([\s\S]*?)\n```\s*$/i)
  if (fence) s = fence[1].trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(s)
  } catch {
    return { ok: false, error: '模型返回的逐句情绪不是有效 JSON，请重试或更换模型' }
  }
  const rawArr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
      ? ((parsed as { items: unknown[] }).items)
      : null
  if (!rawArr || !rawArr.length) {
    return { ok: false, error: '模型返回结果缺少 items 列表，请重试' }
  }
  const result: CueVoicePerformance[] = Array.from({ length: cueCount }, () =>
    defaultCuePerformance(),
  )
  for (let i = 0; i < rawArr.length; i++) {
    const entry = rawArr[i]
    if (!entry || typeof entry !== 'object') continue
    const idxNum = Number((entry as { index?: unknown }).index)
    const targetIdx =
      Number.isInteger(idxNum) && idxNum >= 1 && idxNum <= cueCount ? idxNum - 1 : i
    if (targetIdx < 0 || targetIdx >= cueCount) continue
    result[targetIdx] = normalizeCueVoicePerformance(entry)
  }
  return { ok: true, items: result }
}
