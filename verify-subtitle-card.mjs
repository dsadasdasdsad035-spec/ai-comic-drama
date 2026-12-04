/**
 * 字幕卡：SRT 校验 / 迁移 / LLM 提示
 * 跑法：node verify-subtitle-card.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root = path.dirname(fileURLToPath(import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-subtitle-card-'))
const entry = path.join(tmp, 'entry.ts')
const abs = (p) => JSON.stringify(path.join(root, p))
fs.writeFileSync(entry, `export * from ${abs('src/subtitleCard.ts')}\n`)
const bundle = path.join(tmp, 'bundle.mjs')
const banner = "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);"
execFileSync(path.join(root, 'node_modules', '.bin', 'esbuild'), [
  entry,
  '--bundle',
  '--platform=node',
  '--format=esm',
  '--log-level=error',
  `--banner:js=${banner}`,
  `--outfile=${bundle}`,
])
const lib = await import(bundle)

let bad = 0
const check = (n, c, e = '') => {
  console.log(`${c ? '✅' : '❌'} ${n}${e ? ' | ' + e : ''}`)
  if (!c) bad++
}

const shots = [
  { id: 's1', no: '01', dialogue: '甲：你好', seconds: 3, video_prompt: '' },
  { id: 's2', no: '02', dialogue: '乙：再见', seconds: 2, video_prompt: '' },
]

const sampleSrt = `1
00:00:00,000 --> 00:00:02,000
你好

2
00:00:02,000 --> 00:00:04,000
再见
`

check('parseSrtBlocks', lib.parseSrtBlocks(sampleSrt).length === 2)
check('isValidSubtitleSrt', lib.isValidSubtitleSrt(sampleSrt))
check('无效 SRT', !lib.isValidSubtitleSrt('not srt'))
check('normalize 围栏', lib.normalizeSrtFromLlm('```srt\n' + sampleSrt + '\n```').includes('-->'))

const migrated = lib.migrateCuesToSrtBody([
  { id: 'c1', text: '台词', startMs: 0, endMs: 2000 },
])
check('迁移 cues', lib.isValidSubtitleSrt(migrated), migrated.slice(0, 40))

check('有可导出 SRT', lib.subtitleCardHasExportableSrt(sampleSrt))
check('无可导出 SRT', !lib.subtitleCardHasExportableSrt(''))

const sys = lib.subtitleLlmSrtSystemPrompt()
check('SRT 系统提示', sys.includes('SRT') && sys.includes('SubRip'))

const userPrompt = lib.subtitleLlmUserPrompt(shots, 'dialogue', '简短')
check('用户提示含镜号', userPrompt.includes('01') && userPrompt.includes('说明'), userPrompt.slice(0, 80))

const standaloneSys = lib.subtitleLlmStandaloneSrtSystemPrompt()
check(
  '无分镜系统提示',
  standaloneSys.includes('SRT') &&
    standaloneSys.includes('SubRip') &&
    standaloneSys.includes('00:00:00,000') &&
    standaloneSys.includes('4-5'),
)

const rawDialoguePrompt = lib.subtitleLlmStandaloneUserPrompt('今天天气真好。\n我们出发吧！')
check(
  '无分镜用户提示-纯台词草稿',
  rawDialoguePrompt.includes('台词草稿') &&
    rawDialoguePrompt.includes('今天天气真好') &&
    !rawDialoguePrompt.includes('说明：'),
  rawDialoguePrompt.slice(0, 80),
)

const refineSrtPrompt = lib.subtitleLlmStandaloneUserPrompt(sampleSrt, '压缩到 3 秒内')
check(
  '无分镜用户提示-已有SRT加说明',
  refineSrtPrompt.includes('现有 SRT 正文') &&
    refineSrtPrompt.includes('压缩到 3 秒内') &&
    refineSrtPrompt.includes('00:00:00,000 --> 00:00:02,000'),
  refineSrtPrompt.slice(0, 80),
)

const noteOnlyPrompt = lib.subtitleLlmStandaloneUserPrompt('   ', '写三句开场旁白，总时长 8 秒')
check(
  '无分镜用户提示-仅说明',
  noteOnlyPrompt.includes('说明：写三句开场旁白，总时长 8 秒') &&
    !noteOnlyPrompt.includes('台词草稿') &&
    !noteOnlyPrompt.includes('现有 SRT 正文'),
  noteOnlyPrompt.slice(0, 80),
)

const syncedSrt = lib.syncSrtWithAudioSecs(
  `1
00:00:00,000 --> 00:00:02,000
第一句

2
00:00:02,500 --> 00:00:04,000
第二句
`,
  [3.2, 1.8],
)
const syncedBlocks = lib.parseSrtBlocks(syncedSrt)
check(
  '按实际语音时长同步 SRT（保留句间 500ms 停顿且不叠音）',
  syncedBlocks.length === 2 &&
    syncedBlocks[0].startMs === 0 &&
    syncedBlocks[0].endMs === 3200 &&
    syncedBlocks[1].startMs === 3700 &&
    syncedBlocks[1].endMs === 5500,
  JSON.stringify(syncedBlocks),
)

console.log(bad ? `\n❌ ${bad} 项失败` : '\n✅ 全部通过')
process.exit(bad ? 1 : 0)