/**
 * 按字幕时间码生成配音：纯函数断言（不联网、不起服务、不产生 TTS 费用）。
 * 跑法：node verify-srt-timed-voice.mjs
 *
 * 覆盖：
 *   1. cue 校验（空列表 / 超长 / 非法时间）
 *   2. 滤镜里的 adelay 绝对时间与 apad 总长
 *   3. 溢出计算（0.5s 窗口装 1.1s 音频 → overSec≈0.6）
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  buildTimedMixFilter,
  computeTimelineOverflow,
  normalizeTimedCues,
  synthesizeTimedCues,
  timelineTotalSec,
} from './server/voice-timeline.mjs'

let bad = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' | ' + extra : ''}`)
  if (!cond) bad++
}

// ---- 1. cue 校验 ----
{
  const r = normalizeTimedCues([])
  check('空 cue 列表被拒绝', r.ok === false && /没有可合成/.test(r.error), r.error)
}
{
  const r = normalizeTimedCues([{ startMs: 0, endMs: 1000, text: '   ' }])
  check('空台词被拒绝并指出序号', r.ok === false && /第 1 条/.test(r.error), r.error)
}
{
  const long = '字'.repeat(401)
  const r = normalizeTimedCues([{ startMs: 0, endMs: 1000, text: long }])
  check('超长台词被拒绝', r.ok === false && /过长/.test(r.error), r.error)
}
{
  const r = normalizeTimedCues([{ startMs: 2000, endMs: 2000, text: '等长' }])
  check('结束时间不晚于起始被拒绝', r.ok === false && /晚于/.test(r.error), r.error)
}
{
  const r = normalizeTimedCues([
    { startMs: -1, endMs: 1000, text: '负起点' },
  ])
  check('负起始时间被拒绝', r.ok === false && /起始时间无效/.test(r.error), r.error)
}
{
  const r = normalizeTimedCues([
    { startMs: 13000, endMs: 14000, text: '第二句', speaker: '小世子' },
    { startMs: 10000, endMs: 11000, text: '第一句' },
  ])
  check(
    '有效 cue 按起点排序并保留说话人',
    r.ok === true && r.cues[0].text === '第一句' && r.cues[1].speaker === '小世子',
    r.ok ? '' : r.error,
  )
}

// ---- 2. 滤镜：绝对 adelay + 总长 ----
const cues = [
  { startMs: 10600, endMs: 12800, text: '哪来的粗鄙野猫，' },
  { startMs: 13100, endMs: 16200, text: '离本世子的进口罐头远点！' },
  { startMs: 31200, endMs: 31700, text: '呃……' },
]
const audioSecs = [1.9, 2.8, 1.1]
{
  const { filterComplex, totalSec, delaysMs } = buildTimedMixFilter(cues, audioSecs)
  check(
    'adelay 使用绝对毫秒',
    delaysMs.join(',') === '10600,13100,31200',
    delaysMs.join(','),
  )
  check('amix 不衰减（normalize=0）', /amix=inputs=3:normalize=0/.test(filterComplex))
  check('末端有限幅防削波', /alimiter=limit=0\.95/.test(filterComplex))
  check(
    '总长取末句实际结束（31.2+1.1=32.3 而非 31.7）',
    Math.abs(totalSec - 32.3) < 0.001,
    String(totalSec),
  )
  check(
    'apad 补齐到总长',
    filterComplex.includes(`apad=whole_dur=${totalSec.toFixed(3)}`),
  )
  check('输入索引与 cue 顺序一致', filterComplex.includes('[0:a]') && filterComplex.includes('[2:a]'))
}
{
  // 末句不溢出时，总长 = SRT 末句结束
  const noOver = buildTimedMixFilter(cues, [1.9, 2.8, 0.5])
  check('末句不溢出时总长等于末句 endMs', Math.abs(noOver.totalSec - 31.7) < 0.001, String(noOver.totalSec))
}
{
  const t = timelineTotalSec(cues, audioSecs)
  check('timelineTotalSec 与滤镜一致', Math.abs(t - 32.3) < 0.001, String(t))
}

// ---- 3. 溢出计算 ----
{
  const ov = computeTimelineOverflow(cues, audioSecs)
  const last = ov.find((o) => o.index === 3)
  check('短窗口装不下时产出溢出条目', Boolean(last), JSON.stringify(ov))
  check(
    '0.5s 窗口 + 1.1s 音频 → overSec≈0.6',
    Boolean(last) && Math.abs(last.overSec - 0.6) < 0.001,
    last ? String(last.overSec) : 'missing',
  )
  check('正常窗口不产出条目', !ov.some((o) => o.index === 1 || o.index === 2), JSON.stringify(ov.map((o) => o.index)))
}
{
  const ov = computeTimelineOverflow(cues, [1.9, 2.8, 0.5])
  check('全部在窗口内时溢出为空', ov.length === 0, JSON.stringify(ov))
}
{
  // 容差：超出 0.04s 不报告（阈值 0.05）
  const ov = computeTimelineOverflow([{ startMs: 0, endMs: 1000, text: 'x' }], [1.04])
  check('容差内不报告', ov.length === 0, JSON.stringify(ov))
}

// ---- 4. 逐句合成失败即中止（stub synth，不联网）----
{
  const calls = []
  const stub = async (cue, i) => {
    calls.push(i)
    if (i === 2) throw new Error('第 3 句合成失败')
    return { file: `/tmp/cue-${i}.mp3`, seconds: 1 }
  }
  let err = null
  let result = null
  try {
    result = await synthesizeTimedCues(cues, stub)
  } catch (e) {
    err = e
  }
  check('第 3 句失败时整体抛出', Boolean(err) && /第 3 句/.test(err.message), err?.message || 'no error')
  check('失败后不返回任何产物', result === null)
  check('第 3 句之后不再继续合成', calls.join(',') === '0,1,2', calls.join(','))
}
{
  const three = [
    { startMs: 0, endMs: 1000, text: 'a' },
    { startMs: 1000, endMs: 2000, text: 'b' },
  ]
  const ok = await synthesizeTimedCues(three, async (cue, i) => ({ file: `/tmp/${i}.mp3`, seconds: 1 }))
  check('全部成功时返回与 cue 等长的产物', ok.files.length === 2 && ok.audioSecs.join(',') === '1,1')
}

// ---- 5. 逐句 performance 归一化与透传 ----
{
  const r = normalizeTimedCues([
    {
      startMs: 0,
      endMs: 2000,
      text: '冷静一点',
      performance: { emotion: 'calm', intensity: 9, pace: 'slow', volume: 'soft' },
    },
    {
      startMs: 2000,
      endMs: 4000,
      text: '别过来！',
      performance: { emotion: 'angry', intensity: 4, pace: 'fast', volume: 'loud' },
    },
    {
      startMs: 4000,
      endMs: 6000,
      text: '普通台词',
      performance: { emotion: 'neutral', intensity: 3, pace: 'normal', volume: 'normal' },
    },
    {
      startMs: 6000,
      endMs: 8000,
      text: '非法值回落',
      performance: { emotion: 'bogus', pace: 'warp', volume: 'mute' },
    },
  ])
  check(
    '逐句 performance 保留合法字段并夹取强度到 1..5',
    r.ok === true &&
      r.cues[0].performance?.emotion === 'calm' &&
      r.cues[0].performance?.intensity === 5 &&
      r.cues[0].performance?.pace === 'slow' &&
      r.cues[0].performance?.volume === 'soft',
    r.ok ? JSON.stringify(r.cues[0].performance) : r.error,
  )
  check(
    '第 2 句 angry/loud 独立保留',
    r.ok === true &&
      r.cues[1].performance?.emotion === 'angry' &&
      r.cues[1].performance?.intensity === 4 &&
      r.cues[1].performance?.volume === 'loud',
    r.ok ? JSON.stringify(r.cues[1].performance) : r.error,
  )
  check(
    '全中性/默认值与非法值剥离为 undefined',
    r.ok === true && r.cues[2].performance === undefined && r.cues[3].performance === undefined,
    r.ok ? JSON.stringify([r.cues[2].performance, r.cues[3].performance]) : r.error,
  )
  const seen = []
  await synthesizeTimedCues(r.cues, async (cue, i) => {
    seen.push(cue.performance?.emotion || 'none')
    return { file: `/tmp/perf-${i}.mp3`, seconds: 1 }
  })
  check('synthesizeTimedCues 逐句透传 performance', seen.join(',') === 'calm,angry,none,none', seen.join(','))
}

// ---- 6. 前端逐句情绪导演纯函数 ----
{
  const root = path.dirname(fileURLToPath(import.meta.url))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-timed-voice-emotion-'))
  const entry = path.join(tmp, 'entry.ts')
  fs.writeFileSync(entry, `export * from ${JSON.stringify(path.join(root, 'src/timedVoiceEmotion.ts'))}\n`)
  const bundle = path.join(tmp, 'bundle.mjs')
  execFileSync(path.join(root, 'node_modules', '.bin', 'esbuild'), [
    entry,
    '--bundle',
    '--platform=node',
    '--format=esm',
    '--log-level=error',
    `--outfile=${bundle}`,
  ])
  const emo = await import(bundle)

  const sys = emo.cueEmotionDirectorSystemPrompt()
  check('导演系统提示含 JSON 与情绪枚举', sys.includes('JSON') && sys.includes('angry') && sys.includes('whisper'))

  const usr = emo.cueEmotionDirectorUserPrompt([{ text: '轻点声' }, { text: '快跑！' }], '前抑后扬')
  check('导演用户提示含导演说明与台词编号', usr.includes('导演说明：前抑后扬') && usr.includes('1. 轻点声') && usr.includes('2. 快跑！'))

  const ok = emo.parseCuePerformancesFromLlm(
    '```json\n{"items":[{"index":1,"emotion":"calm","intensity":9,"pace":"slow","volume":"whisper"},{"index":2,"emotion":"angry","intensity":0,"pace":"fast","volume":"shout"}]}\n```',
    2,
  )
  check(
    '解析 JSON 并夹取 intensity 到 1..5',
    ok.ok === true &&
      ok.items[0].emotion === 'calm' &&
      ok.items[0].intensity === 5 &&
      ok.items[0].volume === 'whisper' &&
      ok.items[1].emotion === 'angry' &&
      ok.items[1].intensity === 1 &&
      ok.items[1].pace === 'fast',
    JSON.stringify(ok),
  )

  const badJson = emo.parseCuePerformancesFromLlm('not json at all', 2)
  check('非法 JSON 返回明确错误', badJson.ok === false && /有效 JSON/.test(badJson.error), badJson.ok ? '' : badJson.error)

  const longEmp = '重'.repeat(80)
  const withEmp = emo.parseCuePerformancesFromLlm(
    JSON.stringify({
      items: [
        { index: 1, emotion: 'neutral', pace: 'normal', volume: 'normal', emphasis: '  低沉傲慢，“彪哥”二字重音上扬  ' },
        { index: 2, emotion: 'angry', intensity: 4, pace: 'normal', volume: 'soft', emphasis: longEmp },
      ],
    }),
    2,
  )
  check(
    '解析逐句 emphasis 并截断至 60 字',
    withEmp.ok === true &&
      withEmp.items[0].emphasis === '低沉傲慢，“彪哥”二字重音上扬' &&
      withEmp.items[1].emphasis?.length === 60,
    JSON.stringify(withEmp),
  )
  check(
    '仅含 emphasis 时 hasNonDefaultCuePerformance 返回 true',
    withEmp.ok === true && emo.hasNonDefaultCuePerformance(withEmp.items[0]) === true,
  )
  const backendEmp = normalizeTimedCues([
    { startMs: 0, endMs: 2000, text: '彪哥', performance: withEmp.ok ? withEmp.items[0] : undefined },
  ])
  check(
    '后端 normalizeTimedCues 保留 emphasis 透传',
    backendEmp.ok === true && backendEmp.cues[0].performance?.emphasis === '低沉傲慢，“彪哥”二字重音上扬',
    backendEmp.ok ? JSON.stringify(backendEmp.cues[0].performance) : backendEmp.error,
  )
}

console.log(bad ? `\n${bad} 项失败` : '\n全部通过')
process.exit(bad ? 1 : 0)
