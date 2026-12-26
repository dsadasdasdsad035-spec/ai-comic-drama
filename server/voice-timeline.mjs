/**
 * 按字幕时间码生成配音音轨：纯函数层。
 *
 * 间隔不是参数，而是「按绝对时间摆放后自然剩下的空白」。所以这里只做三件事：
 * 校验 cue、拼 adelay/amix 滤镜、算溢出。实际合成与落盘在 app.ts 的路由里。
 *
 * 单独成模块是为了能在 verify-srt-timed-voice.mjs 里直接断言滤镜字符串
 * 与溢出计算，不需要起服务、也不产生任何 TTS 费用。
 */

export const CUE_MAX_CHARS = 400

/** 溢出容忍：合成时长超出窗口超过这个秒数才报告 */
export const OVERFLOW_TOLERANCE_SEC = 0.05

const VALID_EMOTIONS = new Set([
  'neutral',
  'happy',
  'sad',
  'angry',
  'fearful',
  'disgusted',
  'surprised',
  'calm',
])
const VALID_PACES = new Set(['slow', 'normal', 'fast'])
const VALID_VOLUMES = new Set(['whisper', 'soft', 'normal', 'loud', 'shout'])

/**
 * 归一化单条 cue 的表演参数，与 server/app.ts 的 synthesize() 保持同口径。
 * 全为默认/无效值时返回 undefined，避免向下游传递空壳对象。
 */
export function normalizeCuePerformance(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const out = {}
  const emotion = String(raw.emotion ?? '').trim().toLowerCase()
  if (emotion && emotion !== 'neutral' && VALID_EMOTIONS.has(emotion)) {
    out.emotion = emotion
    const intensity = Number(raw.intensity)
    if (Number.isFinite(intensity)) {
      out.intensity = Math.max(1, Math.min(5, Math.round(intensity)))
    }
  }
  const pace = String(raw.pace ?? '').trim().toLowerCase()
  if (pace && pace !== 'normal' && VALID_PACES.has(pace)) {
    out.pace = pace
  }
  const volume = String(raw.volume ?? '').trim().toLowerCase()
  if (volume && volume !== 'normal' && VALID_VOLUMES.has(volume)) {
    out.volume = volume
  }
  const emphasis = String(raw.emphasis ?? '').trim().slice(0, 60)
  if (emphasis) out.emphasis = emphasis
  return Object.keys(out).length ? out : undefined
}

function num(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : NaN
}

/**
 * 校验并规范化 cue 列表。
 * 输出按 startMs 升序；文本去首尾空白；保留 speaker 供报告使用。
 * @returns {{ ok: true, cues: Array<{startMs:number,endMs:number,text:string,speaker?:string,voice?:string}> } | { ok: false, error: string }}
 */
export function normalizeTimedCues(raw) {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: '没有可合成的字幕 cue' }
  }
  const out = []
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i] || {}
    const text = String(c.text ?? '').trim()
    if (!text) return { ok: false, error: `第 ${i + 1} 条 cue 台词为空` }
    if (Array.from(text).length > CUE_MAX_CHARS) {
      return { ok: false, error: `第 ${i + 1} 条 cue 台词过长（上限 ${CUE_MAX_CHARS} 字）` }
    }
    const startMs = num(c.startMs)
    const endMs = num(c.endMs)
    if (!Number.isFinite(startMs) || startMs < 0) {
      return { ok: false, error: `第 ${i + 1} 条 cue 起始时间无效` }
    }
    if (!Number.isFinite(endMs) || endMs <= startMs) {
      return { ok: false, error: `第 ${i + 1} 条 cue 结束时间必须晚于起始时间` }
    }
    const speaker = String(c.speaker ?? '').trim()
    const voice = String(c.voice ?? '').trim()
    const modelKey = String(c.modelKey ?? c.voiceKey ?? c.model ?? '').trim()
    const performance = normalizeCuePerformance(c.performance)
    out.push({
      startMs,
      endMs,
      text,
      ...(speaker ? { speaker } : {}),
      ...(voice ? { voice } : {}),
      ...(modelKey ? { modelKey } : {}),
      ...(performance ? { performance } : {}),
    })
  }
  out.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
  return { ok: true, cues: out }
}

/**
 * 音轨总长：必须覆盖末句结束时间与最后一句音频的实际结束（取较大者）。
 * 允许长句压到后面，所以不能只看 SRT 的 endMs。
 */
export function timelineTotalSec(cues, audioSecs) {
  let total = 0
  for (let i = 0; i < cues.length; i++) {
    total = Math.max(total, cues[i].endMs / 1000, cues[i].startMs / 1000 + (Number(audioSecs[i]) || 0))
  }
  return Math.round(total * 1000) / 1000
}

/**
 * 单条 ffmpeg 的 filter_complex：每句 adelay 到自己的绝对起点，
 * amix 求和不衰减（normalize=0），再 alimiter 防求和削波，apad 补到总长。
 *
 * 输入索引必须与 cues 顺序一致：第 i 个输入是第 i 条 cue 的音频。
 */
export function buildTimedMixFilter(cues, audioSecs) {
  if (!Array.isArray(cues) || cues.length === 0) throw new Error('没有 cue 无法拼滤镜')
  const total = timelineTotalSec(cues, audioSecs)
  const chains = []
  for (let i = 0; i < cues.length; i++) {
    const delayMs = Math.max(0, Math.round(cues[i].startMs))
    chains.push(
      `[${i}:a]aresample=48000,` +
        `aformat=sample_fmts=fltp:channel_layouts=stereo,` +
        `adelay=${delayMs}:all=1[a${i}]`,
    )
  }
  const mixInputs = cues.map((_, i) => `[a${i}]`).join('')
  chains.push(
    `${mixInputs}amix=inputs=${cues.length}:normalize=0:dropout_transition=0,` +
      `alimiter=limit=0.95,` +
      `apad=whole_dur=${total.toFixed(3)},` +
      `atrim=0:${total.toFixed(3)}[aout]`,
  )
  return {
    filterComplex: chains.join(';'),
    totalSec: total,
    delaysMs: cues.map((c) => Math.max(0, Math.round(c.startMs))),
  }
}

/**
 * 逐条合成：任何一句失败立即抛出，调用方因此不会走到写文件那一步。
 *
 * 抽成参数化函数是为了能注入 mock synth 断言「第 3 句失败 → 无输出」，
 * 不必真调 TTS，也让路由本身只负责解包与落盘。
 */
export async function synthesizeTimedCues(cues, synthFn) {
  const files = []
  const audioSecs = []
  for (let i = 0; i < cues.length; i++) {
    const one = await synthFn(cues[i], i)
    files.push(one.file)
    audioSecs.push(Number(one.seconds) || 0)
  }
  return { files, audioSecs }
}

/**
 * 逐句溢出：合成时长超过自己的时间窗就算，超出量给到毫秒。
 * 不变速、不裁剪——只报告，由人决定改词还是接受重叠。
 */
export function computeTimelineOverflow(cues, audioSecs, toleranceSec = OVERFLOW_TOLERANCE_SEC) {
  const out = []
  for (let i = 0; i < cues.length; i++) {
    const windowSec = Math.max(0, (cues[i].endMs - cues[i].startMs) / 1000)
    const audioSec = Math.max(0, Number(audioSecs[i]) || 0)
    const overSec = audioSec - windowSec
    if (overSec <= toleranceSec) continue
    out.push({
      index: i + 1,
      text: cues[i].text,
      ...(cues[i].speaker ? { speaker: cues[i].speaker } : {}),
      startMs: cues[i].startMs,
      windowSec: Math.round(windowSec * 1000) / 1000,
      audioSec: Math.round(audioSec * 1000) / 1000,
      overSec: Math.round(overSec * 1000) / 1000,
    })
  }
  return out
}
