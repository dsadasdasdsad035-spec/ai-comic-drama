#!/usr/bin/env node
/**
 * 学院（Academy）后端端到端回归验证脚本。
 *
 * 覆盖：
 * 1. billing.sqlite 4 张学院表幂等建表与预置默认课程 + 7 大核心章节完整加载（含 JSON 结构字段）
 * 2. 普通用户免费报名（0 费用、30 天到期时间与倒计时），未登录强返 401
 * 3. 真实创作账单防刷校验：无图/视频记录（含仅有 text 消费 / 失败退款 refunded / 未结算冻结 hold）时
 *    标记完成被 HTTP 400 creation_required 拦截；写入真实 image 或 video 成功消费账单后允许打勾完成
 * 4. 全部章节完成后事务内自动发放 1 积分（academy_reward 流水可查），且重复提交 / 重学再次完课绝不重复发放（终身幂等）
 * 5. 模拟超过 30 天未完成：访问详情与打卡均自动事务性退订（expired）并清空章节进度，允许免费重新报名且保留终身领奖标记
 * 6. 管理员 CRUD 与权限隔离：普通会员调所有增删改接口（/api/academy/* 与 /api/admin/academy/*）强返 403 admin_required，
 *    管理员增删改课程/章节全部 200/201 并真实落库
 * 7. 7 大章节 Markdown 二级小标题完整校验（24 个标准 ## <n>.<m> 小节），以及存量旧版默认章节自动幂等升级、
 *    管理员手工编辑过的章节绝不被覆盖
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { unzipSync } from 'fflate'

import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import { registerUser } from './server/billing/auth.mjs'
import { creditWallet, getWalletSummary, holdCredits, releaseHold, settleFromHold } from './server/billing/wallet.mjs'
import {
  DEFAULT_ACADEMY_CHAPTERS,
  DEFAULT_ACADEMY_COURSE,
  DEFAULT_ACADEMY_COURSE_ID,
  LEGACY_DEFAULT_CHAPTER_SUMMARIES,
  LEGACY_DEFAULT_CHAPTER_TITLES,
  LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD,
  LEGACY_V5_DEFAULT_SNAPSHOTS,
  LEGACY_V6_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V7_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V8_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V11_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V12_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V13_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V14_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V16_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V19_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V20_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V21_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  LEGACY_V22_SINGLE_SOURCE_CHAPTER_CONTENT_MD,
  MAX_ACADEMY_UPLOAD_BYTES,
  buildExportContentDisposition,
  ensureAcademySeeded,
  normalizeCaseList,
  normalizeMediaList,
  normalizeSectionKey,
  resolveAcademyLocalMediaFile,
  resolveAcademyUploadsDir,
  sanitizeExportFileName,
  upgradeLegacyDefaultChapters,
} from './server/academy.mjs'
import { createStaticHandler } from './server/static-serve.mjs'

const EXPECTED_CHAPTER_SUBHEADINGS = {
  'ch-01-visual-consistency': [
    '## 1.1 角色一致性（四视图与锚点）',
    '## 1.2 场景一致性（场景图 / 全局图 / 全景图）',
    '## 1.3 道具一致性（道具三视图）',
    '## 1.4 角色音色一致性',
    '## 1.5 画风与材质一致性',
    '## 1.6 光影与色调一致性',
    '## 1.7 服装与状态连贯性',
    '## 1.8 空间轴线与身高比例一致性',
    '## 1.9 服装设定、可视化微调与角色虚拟试穿',
  ],
  'ch-02-dialogue-audio': [
    '## 2.1 素材音色库管理与角色声线绑定',
    '## 2.2 画布逐句情绪与真人感精细配音',
    '## 2.3 画布自动生成字幕与时间轴对齐',
    '## 2.4 剧情 BGM 配乐实战（Flow Music 与 Suno 双引擎对比）',
    '## 2.5 环境底噪（Ambience）与动作音效（SFX）声场搭建',
    '## 2.6 漫剧主题曲歌词创作、演唱模式与分轨避让台词',
  ],
  'ch-03-video-pipeline': [
    '## 3.1 文生图（定调首帧）',
    '## 3.2 文生视频',
    '## 3.3 图生视频（首尾帧锁定）',
    '## 3.4 多模态参考（图 / 音 / 视频协同）',
    '## 3.5 分镜多宫格出图与智能切格实战',
  ],
  'ch-04-director-camera': [
    '## 4.1 景别体系',
    '## 4.2 镜头运动（推拉摇移跟）',
    '## 4.3 经典导演转场技法',
    '## 4.4 动作与特效融合',
  ],
  'ch-05-scriptwriting': [
    '## 5.1 创意结构与强钩子',
    '## 5.2 流畅搞笑台词写法',
    '## 5.3 情节完善与分集节拍',
    '## 5.4 知识库托管剧本（MD 上传、动态修改与大模型实时检索）',
  ],
  'ch-06-depth-motion-ref': [
    '## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）',
    '## 6.2 深度捕捉（Depth Anything V2 保留动作）',
    '## 6.3 深度动作视频反哺生成',
    '## 6.4 离线 DWPose 骨骼提取：0 积分抽全身 133 点动作骨架',
  ],
  'ch-07-scene-3d-director': [
    '## 7.1 室内装修素材库选件与 Sculta 3D 道具建模',
    '## 7.2 室内空间布局与家具软装摆放',
    '## 7.3 室内多机位导演台取景与出图参考',
  ],
  'ch-08-blender-whitebox': [
    '## 8.1 Blender 人物白模与场景 Blockout',
    '## 8.2 人物骨骼动作与摄像机运镜预演',
    '## 8.3 白模视频导入画布参考生成成片',
    '## 8.4 实拍避坑与选型指南',
    '## 8.5 画布白模动作预演（0 积分彩排 → 一键参考出片）',
  ],
  'ch-09-bots-orchestration': [
    '## 9.1 机器人群聊 @Bot 协作',
    '## 9.2 角色定制（SOUL / 技能 / MCP / 知识库）',
    '## 9.3 任务流与分层记忆',
  ],
  'ch-10-models-pricing': [
    '## 10.1 渠道×能力双维模型下拉与实时费率对比',
    '## 10.2 按创作阶段选性价比模型',
    '## 10.3 消费账单追踪与成本控制',
  ],
  'ch-11-experts-skills-tools': [
    '## 11.1 内置专家全景（expert-omni 与 expert-blender）',
    '## 11.2 32 大内置技能详解与 SkillSelect',
    '## 11.3 技能实战案例：调用视频提示词技能生成提示词并出片',
    '## 11.4 内置专家可调用工具全景',
  ],
}

const EXPECTED_CH4_SECTION_MEDIA = {
  '4.1': [
    ['/academy-media/ch4-1-els-ref.png', '/academy-media/ch4-1-els.mp4'],
    ['/academy-media/ch4-1-wide-ref.png', '/academy-media/ch4-1-wide.mp4'],
    ['/academy-media/ch4-1-medium-ref.png', '/academy-media/ch4-1-medium.mp4'],
    ['/academy-media/ch4-1-close-ref.png', '/academy-media/ch4-1-close.mp4'],
    ['/academy-media/ch4-1-closeup-ref.png', '/academy-media/ch4-1-closeup.mp4'],
    ['/academy-media/ch4-1-ecu-ref.png', '/academy-media/ch4-1-ecu.mp4'],
  ],
  '4.2': [
    ['/academy-media/ch4-2-push-ref.png', '/academy-media/ch4-2-push.mp4'],
    ['/academy-media/ch4-2-pull-ref.png', '/academy-media/ch4-2-pull.mp4'],
    ['/academy-media/ch4-2-pan-ref.png', '/academy-media/ch4-2-pan.mp4'],
    ['/academy-media/ch4-2-truck-ref.png', '/academy-media/ch4-2-truck.mp4'],
    ['/academy-media/ch4-2-track-ref.png', '/academy-media/ch4-2-track.mp4'],
  ],
  '4.3': [
    ['/academy-media/ch4-3-wipe-ref.png', '/academy-media/ch4-3-wipe.mp4'],
    ['/academy-media/ch4-3-whip-ref.png', '/academy-media/ch4-3-whip.mp4'],
    ['/academy-media/ch4-3-match-ref.png', '/academy-media/ch4-3-match.mp4'],
    ['/academy-media/ch4-3-flash-ref.png', '/academy-media/ch4-3-flash.mp4'],
    ['/academy-media/ch4-3-blur-ref.png', '/academy-media/ch4-3-blur.mp4'],
    ['/academy-media/ch4-3-zoom-ref.png', '/academy-media/ch4-3-zoom.mp4'],
  ],
  '4.4': [['/academy-media/ch4-4-ref.png', '/academy-media/ch4-4-action-vfx.mp4']],
}

const EXPECTED_CH4_ALL_IMAGES = [
  ...EXPECTED_CH4_SECTION_MEDIA['4.1'].map(([img]) => img),
  ...EXPECTED_CH4_SECTION_MEDIA['4.2'].map(([img]) => img),
  ...EXPECTED_CH4_SECTION_MEDIA['4.3'].map(([img]) => img),
  '/academy-media/ch4-4-ref.png',
  '/academy-media/p1-vfx-action-tab.png',
  '/academy-media/p1-cases-library.png',
]

const EXPECTED_CH4_ALL_VIDEOS = [
  ...EXPECTED_CH4_SECTION_MEDIA['4.1'].map(([, mp4]) => mp4),
  ...EXPECTED_CH4_SECTION_MEDIA['4.2'].map(([, mp4]) => mp4),
  ...EXPECTED_CH4_SECTION_MEDIA['4.3'].map(([, mp4]) => mp4),
  '/academy-media/ch4-4-action-vfx.mp4',
]

const EXPECTED_CHAPTER_SECTION_KEYS = {
  'ch-01-visual-consistency': ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7', '1.8', '1.9'],
  'ch-02-dialogue-audio': ['2.1', '2.2', '2.3', '2.4', '2.5', '2.6'],
  'ch-03-video-pipeline': ['3.1', '3.2', '3.3', '3.4', '3.5'],
  'ch-04-director-camera': ['4.1', '4.2', '4.3', '4.4'],
  'ch-05-scriptwriting': ['5.1', '5.2', '5.3', '5.4'],
  'ch-06-depth-motion-ref': ['6.1', '6.2', '6.3', '6.4'],
  'ch-07-scene-3d-director': ['7.1', '7.2', '7.3'],
  'ch-08-blender-whitebox': ['8.1', '8.2', '8.3', '8.4', '8.5'],
  'ch-09-bots-orchestration': ['9.1', '9.2', '9.3'],
  'ch-10-models-pricing': ['10.1', '10.2', '10.3'],
  'ch-11-experts-skills-tools': ['11.1', '11.2', '11.3', '11.4'],
}

function extractH2Headings(markdown) {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let inFence = false
  for (const raw of lines) {
    const line = raw.trim()
    if (/^(`{3,}|~{3,})/.test(line)) {
      inFence = !inFence
      continue
    }
    if (!inFence && /^##\s+/.test(line)) out.push(line)
  }
  return out
}

function extractNumberedH2Headings(markdown) {
  return extractH2Headings(markdown).filter((line) => /^##\s+\d+\.\d+\b/.test(line))
}

function extractRichMediaFromMarkdown(markdown) {
  const md = String(markdown || '')
  const images = [...md.matchAll(/!\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({ title: m[1], url: m[2] }))
  const audios = [...md.matchAll(/\[audio:([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({ title: m[1], url: m[2] }))
  const videos = [...md.matchAll(/\[video:([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({ title: m[1], url: m[2] }))
  return { images, audios, videos }
}

function assertClearedLegacyDbRow(row, label) {
  assert.equal(String(row.prompt_text || ''), '', `${label} prompt_text 必须置空`)
  assert.deepEqual(JSON.parse(row.prompts_json || '[]'), [], `${label} prompts_json 必须为空数组`)
  assert.deepEqual(JSON.parse(row.showcase_media_json || '[]'), [], `${label} showcase_media_json 必须为空数组`)
  assert.deepEqual(JSON.parse(row.media_json || '[]'), [], `${label} media_json 必须为空数组`)
  assert.deepEqual(JSON.parse(row.cases_json || '[]'), [], `${label} cases_json 必须为空数组`)
  assert.deepEqual(JSON.parse(row.positive_examples_json || '[]'), [], `${label} positive_examples_json 必须为空数组`)
  assert.deepEqual(JSON.parse(row.negative_examples_json || '[]'), [], `${label} negative_examples_json 必须为空数组`)
  const g = JSON.parse(row.good_example_json || 'null')
  const b = JSON.parse(row.bad_example_json || 'null')
  assert.ok(g === null || (typeof g === 'object' && Object.keys(g).length === 0), `${label} good_example_json 必须为空/null`)
  assert.ok(b === null || (typeof b === 'object' && Object.keys(b).length === 0), `${label} bad_example_json 必须为空/null`)
}

let passed = 0
async function test(name, fn) {
  await fn()
  passed++
  console.log(`  ✓ ${name}`)
}

function listenServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      resolve({ server: srv, base: `http://127.0.0.1:${addr.port}` })
    })
  })
}

async function closeServer(srv) {
  await new Promise((resolve) => srv.close(resolve))
}

function extractCookie(res) {
  const setCookie = res.headers.get('set-cookie') || ''
  const m = setCookie.match(/sb_session=([^;]+)/)
  return m ? `sb_session=${m[1]}` : ''
}

async function loginAs(base, email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  assert.equal(res.status, 200, `登录 ${email} 应返回 200`)
  const cookie = extractCookie(res)
  assert.ok(cookie, `登录 ${email} 应下发 sb_session cookie`)
  const data = await res.json()
  return { cookie, user: data.user }
}

async function main() {
  console.log('=== 学院（Academy）后端 4 表 / 11 大章节 / 防刷 / 1 积分奖励闭环验证 ===')

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-academy-'))
  const origEnv = {
    SB_BILLING_BASE: process.env.SB_BILLING_BASE,
    SB_STATE_ROOT: process.env.SB_STATE_ROOT,
    SB_PROJECTS_DIR: process.env.SB_PROJECTS_DIR,
    SB_MEDIA_ROOT: process.env.SB_MEDIA_ROOT,
    BILLING_DB_PATH: process.env.BILLING_DB_PATH,
    BILLING_ADMIN_EMAIL: process.env.BILLING_ADMIN_EMAIL,
    EMAIL_DRIVER: process.env.EMAIL_DRIVER,
  }

  let appSrv = null

  try {
    delete process.env.SB_BILLING_BASE
    process.env.SB_STATE_ROOT = path.join(tmpDir, 'state')
    process.env.SB_PROJECTS_DIR = path.join(tmpDir, 'projects')
    process.env.SB_MEDIA_ROOT = path.join(tmpDir, 'media')
    process.env.BILLING_DB_PATH = path.join(tmpDir, 'state', 'data', 'billing.sqlite')
    process.env.BILLING_ADMIN_EMAIL = ''
    process.env.EMAIL_DRIVER = 'console'

    const builtAppPath = path.resolve(process.cwd(), 'server-build', 'app.mjs')
    assert.ok(fs.existsSync(builtAppPath), '需先运行 npm run build:server 生成 server-build/app.mjs')
    const appMod = await import(`${pathToFileURL(builtAppPath).href}?t=${Date.now()}`)
    const appHandler = appMod.createAppHandler({ root: tmpDir })
    appSrv = await listenServer((req, res) => {
      void appHandler(req, res, () => {
        res.statusCode = 404
        res.end(JSON.stringify({ ok: false, message: 'not found' }))
      })
    })

    // 打开同一个 SQLite 文件用于造账单样本与底层断言
    openBillingDbFile(process.env.BILLING_DB_PATH)
    const d = getBillingDb()

    // 准备账号：普通会员 A（测图消费+完课+幂等）、普通会员 B（测视频消费+30天超期自动退订）、管理员
    const memberA = registerUser('learner-a@example.com', 'password1234')
    const memberB = registerUser('learner-b@example.com', 'password1234')
    const adminAcc = registerUser('academy-admin@example.com', 'password1234')
    d.prepare("UPDATE users SET role = 'admin', email_verified_at = datetime('now') WHERE id = ?").run(adminAcc.userId)

    const { cookie: cookieA } = await loginAs(appSrv.base, 'learner-a@example.com', 'password1234')
    const { cookie: cookieB } = await loginAs(appSrv.base, 'learner-b@example.com', 'password1234')
    const { cookie: adminCookie } = await loginAs(appSrv.base, 'academy-admin@example.com', 'password1234')

    let defaultChapters = []

    // 1. 4 张表幂等建表 + 预置 11 大章节完整加载
    await test('billing.sqlite 4 张学院表完整创建且预置默认主课程与 11 大核心章节', async () => {
      const tables = d
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'academy_%'")
        .all()
        .map((r) => r.name)
        .sort()
      assert.deepEqual(tables, [
        'academy_chapter_progress',
        'academy_chapters',
        'academy_courses',
        'academy_enrollments',
      ])

      const listRes = await fetch(`${appSrv.base}/api/academy/courses`)
      assert.equal(listRes.status, 200)
      const listJson = await listRes.json()
      assert.equal(listJson.ok, true)
      assert.equal(listJson.courses.length, 1)
      const course = listJson.courses[0]
      assert.equal(course.id, DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(course.rewardCredits, 1)
      assert.equal(course.durationDays, 30)
      assert.equal(course.chapterCount, 11)

      const detailRes = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`)
      assert.equal(detailRes.status, 200)
      const detailJson = await detailRes.json()
      assert.equal(detailJson.ok, true)
      assert.equal(detailJson.chapters.length, 11)
      defaultChapters = detailJson.chapters

      const expectedConciseChapters = [
        { title: '1. 视觉一致性', summary: '角色四视图、场景全景、道具三视图、音色统一与服装试穿' },
        { title: '2. 配音、字幕与配乐音效', summary: '音色库配音、字幕时间轴、BGM 配乐与环境音效' },
        { title: '3. 视频生成', summary: '文生图、文生视频、首尾帧图生视频与多模态参考' },
        { title: '4. 运镜与转场', summary: '景别、推拉摇移运镜、导演转场与特效融合' },
        { title: '5. 剧本创作', summary: '强钩子大纲、搞笑台词与分集分镜拆解' },
        { title: '6. 深度动作参考', summary: '参考视频采集、Depth Anything V2 深度捕捉、离线 DWPose 骨骼提取与动作复现' },
        { title: '7. 三维导演台', summary: '室内装修 3D 与 Sculta 建模、空间布局搭配与多机位出图参考' },
        { title: '8. Blender 白模参考视频', summary: '用 Blender 搭建白模动画与摄像机轨迹，精准驱动人物动作与运镜出片' },
        { title: '9. 多智能体协作与编排', summary: '多 Bot 群聊协作、SOUL 与工具能力定制、任务流与分层记忆' },
        { title: '10. 多渠道模型与积分省钱', summary: '渠道×能力双维选模、实时费率对比、按阶段省钱与消费账单追踪' },
        { title: '11. 内置专家、技能与工具实战', summary: '内置专家能力边界、32 大内置技能与 SkillSelect 详解、提示词技能真机出片与内置工具全景' },
      ]
      for (let i = 0; i < 11; i++) {
        const ch = defaultChapters[i]
        const defCh = DEFAULT_ACADEMY_CHAPTERS[i]
        assert.equal(ch.sortOrder, i + 1)
        assert.equal(ch.title, expectedConciseChapters[i].title, `第 ${i + 1} 章标题应为精简标题`)
        assert.equal(ch.summary, expectedConciseChapters[i].summary, `第 ${i + 1} 章描述应为精简一句话描述`)
        assert.ok(ch.contentMd.length >= 1000, `第 ${i + 1} 章单源 Markdown 正文应完整丰富`)

        // 单源 Markdown 化：默认章节旧独立 JSON 字段与 prompt_text 全部置空，避免阅读页重复渲染两遍
        assert.equal(defCh.prompt_text, '', `DEFAULT_ACADEMY_CHAPTERS[${i}].prompt_text 应置空`)
        assert.deepEqual(defCh.prompts, [], `DEFAULT_ACADEMY_CHAPTERS[${i}].prompts 应为空数组`)
        assert.deepEqual(defCh.prompt_templates, [], `DEFAULT_ACADEMY_CHAPTERS[${i}].prompt_templates 应为空数组`)
        assert.deepEqual(defCh.showcase_media, [], `DEFAULT_ACADEMY_CHAPTERS[${i}].showcase_media 应为空数组`)
        assert.deepEqual(defCh.cases, [], `DEFAULT_ACADEMY_CHAPTERS[${i}].cases 应为空数组`)
        assert.equal(defCh.positive_example, null, `DEFAULT_ACADEMY_CHAPTERS[${i}].positive_example 应为 null`)
        assert.equal(defCh.negative_example, null, `DEFAULT_ACADEMY_CHAPTERS[${i}].negative_example 应为 null`)

        assert.equal(ch.promptText, '', `第 ${i + 1} 章 API promptText 应为空字符串`)
        assert.deepEqual(ch.prompts, [], `第 ${i + 1} 章 API prompts 应为空数组`)
        assert.deepEqual(ch.promptTemplates, [], `第 ${i + 1} 章 API promptTemplates 应为空数组`)
        assert.deepEqual(ch.prompt_templates, [], `第 ${i + 1} 章 API prompt_templates 应为空数组`)
        assert.deepEqual(ch.showcaseMedia, [], `第 ${i + 1} 章 API showcaseMedia 应为空数组`)
        assert.deepEqual(ch.showcase_media, [], `第 ${i + 1} 章 API showcase_media 应为空数组`)
        assert.deepEqual(ch.cases, [], `第 ${i + 1} 章 API cases 应为空数组`)
        assert.equal(ch.positiveExample, null, `第 ${i + 1} 章 API positiveExample 应为 null`)
        assert.equal(ch.positive_example, null, `第 ${i + 1} 章 API positive_example 应为 null`)
        assert.equal(ch.goodExample, null, `第 ${i + 1} 章 API goodExample 应为 null`)
        assert.equal(ch.negativeExample, null, `第 ${i + 1} 章 API negativeExample 应为 null`)
        assert.equal(ch.negative_example, null, `第 ${i + 1} 章 API negative_example 应为 null`)
        assert.equal(ch.badExample, null, `第 ${i + 1} 章 API badExample 应为 null`)
        assert.deepEqual(ch.positiveExamples, [], `第 ${i + 1} 章 API positiveExamples 应为空数组`)
        assert.deepEqual(ch.negativeExamples, [], `第 ${i + 1} 章 API negativeExamples 应为空数组`)

        const expectedH2 = EXPECTED_CHAPTER_SUBHEADINGS[ch.id]
        assert.ok(Array.isArray(expectedH2) && expectedH2.length >= 3, `第 ${i + 1} 章应配置二级小标题断言`)
        const actualNumberedH2 = extractNumberedH2Headings(ch.contentMd)
        assert.deepEqual(
          actualNumberedH2,
          expectedH2,
          `第 ${i + 1} 章（${ch.id}）标准 ## <n>.<m> 二级小标题应与细拆规范精确一致`,
        )

        const allH2 = extractH2Headings(ch.contentMd)
        assert.ok(!allH2.includes('## 标准提示词示范'), `第 ${i + 1} 章不得包含「## 标准提示词示范」`)
        assert.ok(!allH2.includes('## 正例 vs 反例对比'), `第 ${i + 1} 章不得包含「## 正例 vs 反例对比」`)
        assert.ok(/```text\n[\s\S]+?\n```/.test(ch.contentMd), `第 ${i + 1} 章应包含提示词代码块`)
        assert.ok(!/^###\s+正例：/m.test(ch.contentMd), `第 ${i + 1} 章不得包含正例小节`)
        assert.ok(!/^###\s+反例：/m.test(ch.contentMd), `第 ${i + 1} 章不得包含反例小节`)
        assert.ok(!/标准提示词示范|正例\s*vs\s*反例/.test(ch.contentMd), `第 ${i + 1} 章不得残留标准提示词示范或正反例区块`)
      }
    })

    // 2. 未登录拦截 & 普通用户免费报名（0 费用、30 天到期）
    await test('未登录报名/打卡返回 401；普通用户免费报名 0 费用且设定 30 天到期倒计时', async () => {
      const unauthEnroll = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/enroll`, {
        method: 'POST',
      })
      assert.equal(unauthEnroll.status, 401)
      assert.equal((await unauthEnroll.json()).code, 'login_required')

      const unauthComplete = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[0].id}/complete`,
        { method: 'POST' },
      )
      assert.equal(unauthComplete.status, 401)
      assert.equal((await unauthComplete.json()).code, 'login_required')

      const walletBefore = getWalletSummary(memberA.userId)
      assert.equal(walletBefore.balance_micro, 0)

      const tBefore = Date.now()
      const enrollRes = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/enroll`, {
        method: 'POST',
        headers: { cookie: cookieA },
      })
      const tAfter = Date.now()
      assert.equal(enrollRes.status, 200)
      const enrollJson = await enrollRes.json()
      assert.equal(enrollJson.ok, true)
      assert.equal(enrollJson.feeCredits, 0)
      assert.equal(enrollJson.enrollment.status, 'active')
      assert.equal(enrollJson.enrollment.rewardClaimed, false)
      assert.equal(enrollJson.enrollment.remainingDays, 30)

      const enrolledMs = Date.parse(enrollJson.enrollment.enrolledAt)
      const expiresMs = Date.parse(enrollJson.enrollment.expiresAt)
      assert.ok(enrolledMs >= tBefore - 2000 && enrolledMs <= tAfter + 2000)
      assert.equal(Math.round((expiresMs - enrolledMs) / 1000), 30 * 86400, '到期时间必须精确为报名后 30 * 86400 秒')

      // 确认免费：余额不变且无任何扣费流水
      assert.equal(getWalletSummary(memberA.userId).balance_micro, 0)
      const ledgerCnt = d.prepare('SELECT COUNT(*) AS cnt FROM ledger_entries WHERE user_id = ?').get(memberA.userId).cnt
      assert.equal(ledgerCnt, 0)

      // 重复报名幂等返回已有有效报名
      const dupEnroll = await (
        await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/enroll`, {
          method: 'POST',
          headers: { cookie: cookieA },
        })
      ).json()
      assert.equal(dupEnroll.ok, true)
      assert.equal(dupEnroll.alreadyEnrolled, true)
      assert.equal(dupEnroll.enrollment.expiresAt, enrollJson.enrollment.expiresAt)
    })

    // 3. 无图/视频账单记录被 HTTP 400 creation_required 拦截；仅有 text / refunded / hold 仍拦截；写入真实 image 后放行
    await test('真实创作账单防刷校验：无图/视频成功消费记录拦截 400，写入真实 image 消费后放行', async () => {
      const ch1Id = defaultChapters[0].id

      // 3.1 完全无账单记录 -> 400 creation_required
      const r0 = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${ch1Id}/complete`,
        { method: 'POST', headers: { cookie: cookieA } },
      )
      assert.equal(r0.status, 400)
      const j0 = await r0.json()
      assert.equal(j0.ok, false)
      assert.equal(j0.code, 'creation_required')
      assert.equal(j0.message, '请先在平台真实生成至少 1 张图片或 1 个视频后再标记完成')

      // 3.2 给 memberA 充 10 积分，产生 text 消费 + image 失败退款（refunded）+ 未结算冻结（hold）-> 仍须拦截
      creditWallet(memberA.userId, 10, 'recharge', 'payment_order', 'ord_test_a', { pack_id: 'starter' })
      holdCredits(memberA.userId, 0.5)
      settleFromHold(memberA.userId, 0.5, 0.2, {
        cap: 'text',
        model: 'gpt-5.1',
        qty: 1,
        trace_id: 'tr_a_text_1',
      })
      holdCredits(memberA.userId, 1.0)
      releaseHold(memberA.userId, 1.0, {
        record_refund: true,
        cap: 'image',
        model: 'seedream-5-0-pro',
        trace_id: 'tr_a_img_refund',
      })
      holdCredits(memberA.userId, 0.3) // 未结算冻结

      const detailBefore = await (
        await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, {
          headers: { cookie: cookieA },
        })
      ).json()
      assert.equal(detailBefore.eligibility.eligible, false)
      assert.equal(detailBefore.eligibility.imageCount, 0)
      assert.equal(detailBefore.eligibility.videoCount, 0)

      const rStillBlocked = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${ch1Id}/complete`,
        { method: 'POST', headers: { cookie: cookieA } },
      )
      assert.equal(rStillBlocked.status, 400)
      assert.equal((await rStillBlocked.json()).code, 'creation_required')

      // 3.3 写入 1 条真实成功 image 消费账单 -> 允许打勾完成
      settleFromHold(memberA.userId, 0.3, 0.25, {
        cap: 'image',
        model: 'seedream-5-0-pro',
        qty: 1,
        trace_id: 'tr_a_img_charged_1',
      })

      const detailAfter = await (
        await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, {
          headers: { cookie: cookieA },
        })
      ).json()
      assert.equal(detailAfter.eligibility.eligible, true)
      assert.equal(detailAfter.eligibility.imageCount, 1)

      const rOk = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${ch1Id}/complete`,
        { method: 'POST', headers: { cookie: cookieA } },
      )
      assert.equal(rOk.status, 200)
      const jOk = await rOk.json()
      assert.equal(jOk.ok, true)
      assert.equal(jOk.completed, true)
      assert.equal(jOk.completedCount, 1)
      assert.equal(jOk.totalChapters, 11)
      assert.equal(jOk.courseCompleted, false)
      assert.equal(jOk.rewardGranted, false)
    })

    // 4. 全部 11 章完成后自动发放 1 积分 & 重复提交 / 重学绝不重复发奖（终身幂等）
    await test('完成全部 11 章自动发放 1 积分，重复提交与重学再次完课绝不重复发放（终身幂等）', async () => {
      const balBefore = getWalletSummary(memberA.userId).balance_micro

      // 第 2~10 章打勾（其中第 2 章顺便验证 PRD 5.2 兼容路径 /api/academy/chapters/:chapterId/complete）
      const rCh2 = await fetch(`${appSrv.base}/api/academy/chapters/${defaultChapters[1].id}/complete`, {
        method: 'POST',
        headers: { cookie: cookieA },
      })
      assert.equal(rCh2.status, 200)
      const jCh2 = await rCh2.json()
      assert.equal(jCh2.completedCount, 2)
      assert.equal(jCh2.rewardGranted, false)

      for (let i = 2; i < 10; i++) {
        const r = await fetch(
          `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[i].id}/complete`,
          { method: 'POST', headers: { cookie: cookieA } },
        )
        assert.equal(r.status, 200)
        const j = await r.json()
        assert.equal(j.completedCount, i + 1)
        assert.equal(j.courseCompleted, false)
        assert.equal(j.rewardGranted, false)
      }
      assert.equal(getWalletSummary(memberA.userId).balance_micro, balBefore, '未完课前不得发放奖励')

      // 第 11 章打勾 -> 完课 + 自动发放 1 积分
      const rLast = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[10].id}/complete`,
        { method: 'POST', headers: { cookie: cookieA } },
      )
      assert.equal(rLast.status, 200)
      const jLast = await rLast.json()
      assert.equal(jLast.ok, true)
      assert.equal(jLast.completed, true)
      assert.equal(jLast.completedCount, 11)
      assert.equal(jLast.totalChapters, 11)
      assert.equal(jLast.courseCompleted, true)
      assert.equal(jLast.rewardGranted, true)
      assert.equal(jLast.rewardClaimed, true)
      assert.equal(jLast.rewardCredits, 1)
      assert.equal(jLast.enrollment.status, 'completed')
      assert.ok(jLast.enrollment.completedAt)
      assert.ok(jLast.enrollment.rewardClaimedAt)

      const balAfter = getWalletSummary(memberA.userId).balance_micro
      assert.equal(balAfter, balBefore + 1_000_000, '钱包应精确增加 1 积分（1,000,000 micro）')

      const rewardRows = d
        .prepare("SELECT * FROM ledger_entries WHERE user_id = ? AND type = 'academy_reward'")
        .all(memberA.userId)
      assert.equal(rewardRows.length, 1)
      assert.equal(rewardRows[0].amount_micro, 1_000_000)
      assert.equal(rewardRows[0].ref_type, 'academy_course')
      assert.equal(rewardRows[0].ref_id, DEFAULT_ACADEMY_COURSE_ID)

      // 重复提交最后一章 -> 幂等，绝不二次发放
      const rDup = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[10].id}/complete`,
        { method: 'POST', headers: { cookie: cookieA } },
      )
      assert.equal(rDup.status, 200)
      const jDup = await rDup.json()
      assert.equal(jDup.alreadyCompleted, true)
      assert.equal(jDup.rewardGranted, false)
      assert.equal(jDup.rewardClaimed, true)
      assert.equal(getWalletSummary(memberA.userId).balance_micro, balAfter)

      // 强制重新报名重学并再次完成全部 7 章 -> 仍绝不二次发放（终身幂等）
      const reEnroll = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: cookieA },
        body: JSON.stringify({ restart: true }),
      })
      assert.equal(reEnroll.status, 200)
      const reEnrollJson = await reEnroll.json()
      assert.equal(reEnrollJson.enrollment.status, 'active')
      assert.equal(reEnrollJson.enrollment.rewardClaimed, true, '重新报名必须保留终身领奖标记')
      assert.ok(reEnrollJson.enrollment.rewardClaimedAt)

      let lastReComplete = null
      for (const ch of defaultChapters) {
        const rr = await fetch(
          `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${ch.id}/complete`,
          { method: 'POST', headers: { cookie: cookieA } },
        )
        assert.equal(rr.status, 200)
        lastReComplete = await rr.json()
      }
      assert.equal(lastReComplete.courseCompleted, true)
      assert.equal(lastReComplete.rewardGranted, false, '重学再次完课绝不可重复发奖')
      assert.equal(lastReComplete.rewardClaimed, true)
      assert.equal(getWalletSummary(memberA.userId).balance_micro, balAfter)
      const rewardRowsAfter = d
        .prepare("SELECT COUNT(*) AS cnt FROM ledger_entries WHERE user_id = ? AND type = 'academy_reward'")
        .get(memberA.userId).cnt
      assert.equal(rewardRowsAfter, 1)
    })

    // 5. 模拟超过 30 天未完成：自动退订（expired）并清空章节进度；允许免费重新报名
    await test('模拟超过 30 天未完成：访问自动事务性退订并清空进度，且支持免费重新报名（同时验证 video 消费达标）', async () => {
      // 给 memberB 写入 1 条真实 video 消费账单
      creditWallet(memberB.userId, 20, 'recharge', 'payment_order', 'ord_test_b', { pack_id: 'starter' })
      holdCredits(memberB.userId, 2.0)
      settleFromHold(memberB.userId, 2.0, 1.5, {
        cap: 'video',
        model: 'seedance-2.5',
        qty: 5,
        trace_id: 'tr_b_vid_1',
      })

      const e1 = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/enroll`, {
        method: 'POST',
        headers: { cookie: cookieB },
      })
      assert.equal(e1.status, 200)

      // 打勾前 2 章
      for (let i = 0; i < 2; i++) {
        const cRes = await fetch(
          `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[i].id}/complete`,
          { method: 'POST', headers: { cookie: cookieB } },
        )
        assert.equal(cRes.status, 200)
      }
      const progBefore = d
        .prepare('SELECT COUNT(*) AS cnt FROM academy_chapter_progress WHERE user_id = ?')
        .get(memberB.userId).cnt
      assert.equal(progBefore, 2)

      // 将 expires_at 拨回 31 天前，模拟超过 30 天未完课
      const expiredAt = new Date(Date.now() - 31 * 86400 * 1000).toISOString()
      d.prepare('UPDATE academy_enrollments SET expires_at = ? WHERE user_id = ? AND course_id = ?').run(
        expiredAt,
        memberB.userId,
        DEFAULT_ACADEMY_COURSE_ID,
      )

      // 访问课程详情 -> 事务性自动退订并清空进度
      const detailExpired = await (
        await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, {
          headers: { cookie: cookieB },
        })
      ).json()
      assert.equal(detailExpired.ok, true)
      assert.equal(detailExpired.expiredNow, true)
      assert.equal(detailExpired.enrollment.status, 'expired')
      assert.equal(detailExpired.enrollment.expired, true)
      assert.equal(detailExpired.enrollment.autoUnsubscribed, true)
      assert.ok(detailExpired.enrollment.notice.includes('超过 30 天'))
      assert.equal(detailExpired.progress.completedCount, 0)
      assert.deepEqual(detailExpired.progress.completedChapterIds, [])

      const progAfter = d
        .prepare('SELECT COUNT(*) AS cnt FROM academy_chapter_progress WHERE user_id = ?')
        .get(memberB.userId).cnt
      assert.equal(progAfter, 0, '超期退订必须清空该次报名进度')

      // 退订状态下直接打卡 -> 400 enrollment_expired
      const blockedComplete = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[2].id}/complete`,
        { method: 'POST', headers: { cookie: cookieB } },
      )
      assert.equal(blockedComplete.status, 400)
      assert.equal((await blockedComplete.json()).code, 'enrollment_expired')

      // 免费重新报名 -> 恢复 active 且重新计 30 天
      const reEnroll = await (
        await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/enroll`, {
          method: 'POST',
          headers: { cookie: cookieB },
        })
      ).json()
      assert.equal(reEnroll.ok, true)
      assert.equal(reEnroll.feeCredits, 0)
      assert.equal(reEnroll.reEnrolled, true)
      assert.equal(reEnroll.enrollment.status, 'active')
      assert.equal(reEnroll.enrollment.remainingDays, 30)

      // 再次模拟直接走 complete 接口触发超期自动退订
      const cAgain = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[0].id}/complete`,
        { method: 'POST', headers: { cookie: cookieB } },
      )
      assert.equal(cAgain.status, 200)
      d.prepare('UPDATE academy_enrollments SET expires_at = ? WHERE user_id = ? AND course_id = ?').run(
        new Date(Date.now() - 60_000).toISOString(),
        memberB.userId,
        DEFAULT_ACADEMY_COURSE_ID,
      )
      const expireOnComplete = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[1].id}/complete`,
        { method: 'POST', headers: { cookie: cookieB } },
      )
      assert.equal(expireOnComplete.status, 400)
      const expJson = await expireOnComplete.json()
      assert.equal(expJson.code, 'enrollment_expired')
      assert.equal(expJson.expired, true)
      assert.equal(
        d.prepare('SELECT COUNT(*) AS cnt FROM academy_chapter_progress WHERE user_id = ?').get(memberB.userId).cnt,
        0,
      )
    })

    // 6. 权限隔离：普通会员调增删改接口强返 403 admin_required；未登录返 401
    await test('普通会员调所有学院管理增删改接口强返 403 admin_required（未登录 401）', async () => {
      const adminEndpoints = [
        ['POST', '/api/academy/courses', { title: '非法新建课程' }],
        ['PUT', `/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, { title: '非法篡改' }],
        ['DELETE', `/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, null],
        ['POST', `/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters`, { title: '非法新建章' }],
        ['PUT', `/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[0].id}`, { title: '非法改章' }],
        ['DELETE', `/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[0].id}`, null],
        ['POST', '/api/admin/academy/courses', { title: '非法新建课程2' }],
        ['PUT', `/api/admin/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, { title: '非法篡改2' }],
        ['DELETE', `/api/admin/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`, null],
        ['POST', '/api/admin/academy/chapters', { courseId: DEFAULT_ACADEMY_COURSE_ID, title: '非法章2' }],
        ['PUT', `/api/admin/academy/chapters/${defaultChapters[0].id}`, { title: '非法改章2' }],
        ['DELETE', `/api/admin/academy/chapters/${defaultChapters[0].id}`, null],
        ['PUT', `/api/academy/admin/chapters/${defaultChapters[0].id}`, { title: '非法改章3', content_md: 'bad' }],
        ['DELETE', `/api/academy/admin/chapters/${defaultChapters[0].id}`, null],
        ['POST', '/api/academy/admin/upload', { fileName: 'unauth.png', dataBase64: 'iVBORw0KGgo=' }],
        ['POST', '/api/admin/academy/upload', { fileName: 'unauth2.png', dataBase64: 'iVBORw0KGgo=' }],
      ]

      for (const [method, ep, body] of adminEndpoints) {
        const r401 = await fetch(`${appSrv.base}${ep}`, {
          method,
          headers: body !== null ? { 'Content-Type': 'application/json' } : {},
          ...(body !== null ? { body: JSON.stringify(body) } : {}),
        })
        assert.equal(r401.status, 401, `未登录 ${method} ${ep} 应返 401`)
        assert.equal((await r401.json()).code, 'login_required')

        const r403 = await fetch(`${appSrv.base}${ep}`, {
          method,
          headers: {
            cookie: cookieA,
            ...(body !== null ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== null ? { body: JSON.stringify(body) } : {}),
        })
        assert.equal(r403.status, 403, `普通会员 ${method} ${ep} 应强返 403，实际 ${r403.status}`)
        const j403 = await r403.json()
        assert.equal(j403.ok, false)
        assert.equal(j403.code, 'admin_required')
      }
    })

    // 7. 管理员增删改课程与章节全流程 200/201 验证
    await test('管理员增删改课程与章节（/api/academy/* 与 /api/admin/academy/*）全部 200/201 并准确落库', async () => {
      // 新增课程
      const createCourseRes = await fetch(`${appSrv.base}/api/academy/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '高级漫剧商业化实战营',
          subtitle: '进阶运营与高效出片',
          description: '管理员后台新增的进阶课程',
          rewardCredits: 2,
          durationDays: 15,
          sortOrder: 2,
        }),
      })
      assert.equal(createCourseRes.status, 201)
      const createdCourse = (await createCourseRes.json()).course
      assert.ok(createdCourse.id)
      assert.equal(createdCourse.title, '高级漫剧商业化实战营')
      assert.equal(createdCourse.rewardCredits, 2)
      assert.equal(createdCourse.durationDays, 15)

      // 修改课程
      const updateCourseRes = await fetch(`${appSrv.base}/api/academy/courses/${createdCourse.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '高级漫剧商业化实战营（修订版）',
          rewardCredits: 1,
          durationDays: 30,
        }),
      })
      assert.equal(updateCourseRes.status, 200)
      const updatedCourse = (await updateCourseRes.json()).course
      assert.equal(updatedCourse.title, '高级漫剧商业化实战营（修订版）')
      assert.equal(updatedCourse.rewardCredits, 1)

      // 新增章节（带完整 JSON 字段，含 sectionKey / section_key 透传校验）
      const createChRes = await fetch(`${appSrv.base}/api/academy/courses/${createdCourse.id}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '第 1 节：爆款封面与首帧钩子',
          summary: '打造高点击率漫剧封面与开篇首帧',
          contentMd: '## 1.1 实操要点\n1. 高对比度构图\n2. 冲突前置',
          prompts: [{ id: 'p1', title: '封面提示词', prompt: '电影级国漫海报构图，强对比光影' }],
          showcaseMedia: [
            { id: 'm1', sectionKey: '1.1', type: 'image', title: '封面样图', url: '/generated/demo.png', caption: '构图示意' },
            { id: 'm2', section_key: '1.2', type: 'audio', title: '开场音色', url: '/voices/demo.mp3', caption: '音色示意' },
          ],
          positiveExamples: [{ title: '好封面', prompt: '焦点明确', highlights: ['主体突出'] }],
          negativeExamples: [{ title: '差封面', prompt: '元素杂乱', pitfalls: ['看不清主角'] }],
          cases: [
            {
              id: 'c1',
              sectionKey: '1.1',
              title: '百万播放封面案例',
              description: '封面构图实战',
              videoUrl: '/videos/demo.mp4',
              prompt: '雨夜悬疑首帧',
              refImages: ['/generated/ref1.png'],
              refAudioUrl: '/voices/ref1.mp3',
            },
            {
              id: 'c2',
              section_key: '1.2',
              title: '开场对白案例',
              description: 'snake_case section_key 透传校验',
              videoUrl: '/videos/demo2.mp4',
              prompt: '开场钩子台词',
              refImages: ['/generated/ref2.png'],
              refAudioUrl: '/voices/ref2.mp3',
            },
          ],
        }),
      })
      assert.equal(createChRes.status, 201)
      const createdCh = (await createChRes.json()).chapter
      assert.ok(createdCh.id)
      assert.equal(createdCh.prompts.length, 1)
      assert.equal(createdCh.promptText, '电影级国漫海报构图，强对比光影')
      assert.equal(createdCh.showcaseMedia[0].url, '/generated/demo.png')
      assert.equal(createdCh.showcaseMedia[0].sectionKey, '1.1')
      assert.equal(createdCh.showcaseMedia[1].sectionKey, '1.2')
      assert.equal(createdCh.goodExample.title, '好封面')
      assert.equal(createdCh.badExample.title, '差封面')
      assert.equal(createdCh.cases[0].videoUrl, '/videos/demo.mp4')
      assert.equal(createdCh.cases[0].sectionKey, '1.1')
      assert.equal(createdCh.cases[1].sectionKey, '1.2')

      // 修改章节（经 /api/academy/courses/:cid/chapters/:chid）：不传 media/cases 时保留原有 sectionKey，传新值时同样保留
      const updateChRes = await fetch(
        `${appSrv.base}/api/academy/courses/${createdCourse.id}/chapters/${createdCh.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', cookie: adminCookie },
          body: JSON.stringify({
            title: '第 1 节：爆款封面与首帧钩子（更新）',
            promptText: '更新后的标准提示词',
          }),
        },
      )
      assert.equal(updateChRes.status, 200)
      const updatedCh = (await updateChRes.json()).chapter
      assert.equal(updatedCh.title, '第 1 节：爆款封面与首帧钩子（更新）')
      assert.equal(updatedCh.promptText, '更新后的标准提示词')
      assert.equal(updatedCh.showcaseMedia[0].sectionKey, '1.1', '更新章节未改 media 时必须保留原有 sectionKey')
      assert.equal(updatedCh.cases[1].sectionKey, '1.2', '更新章节未改 cases 时必须保留原有 sectionKey')

      // 显式更新 showcaseMedia 与 cases 中的 sectionKey 并验证持久化落库
      const updateSectionKeyRes = await fetch(
        `${appSrv.base}/api/academy/courses/${createdCourse.id}/chapters/${createdCh.id}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', cookie: adminCookie },
          body: JSON.stringify({
            showcaseMedia: [{ id: 'm1-u', sectionKey: '1.3', type: 'image', title: '更新图', url: '/generated/demo2.png' }],
            cases: [{ id: 'c1-u', sectionKey: '1.3', title: '更新案例', description: 'desc', videoUrl: '/videos/demo3.mp4', prompt: 'p', refImages: ['/generated/r.png'], refAudioUrl: '/voices/r.mp3' }],
          }),
        },
      )
      assert.equal(updateSectionKeyRes.status, 200)
      const updatedSkCh = (await updateSectionKeyRes.json()).chapter
      assert.equal(updatedSkCh.showcaseMedia[0].sectionKey, '1.3')
      assert.equal(updatedSkCh.cases[0].sectionKey, '1.3')

      // 经 /api/admin/academy/chapters 再增删一节验证兼容路由
      const adminChRes = await fetch(`${appSrv.base}/api/admin/academy/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ courseId: createdCourse.id, title: '第 2 节：兼容管理路由测试' }),
      })
      assert.equal(adminChRes.status, 201)
      const adminCh = (await adminChRes.json()).chapter

      const delAdminCh = await fetch(`${appSrv.base}/api/admin/academy/chapters/${adminCh.id}`, {
        method: 'DELETE',
        headers: { cookie: adminCookie },
      })
      assert.equal(delAdminCh.status, 200)
      assert.equal((await delAdminCh.json()).deleted, true)

      // 删除章节（经 /api/academy/courses/:cid/chapters/:chid）
      const delChRes = await fetch(
        `${appSrv.base}/api/academy/courses/${createdCourse.id}/chapters/${createdCh.id}`,
        { method: 'DELETE', headers: { cookie: adminCookie } },
      )
      assert.equal(delChRes.status, 200)
      assert.equal((await delChRes.json()).deleted, true)

      // 删除课程
      const delCourseRes = await fetch(`${appSrv.base}/api/academy/courses/${createdCourse.id}`, {
        method: 'DELETE',
        headers: { cookie: adminCookie },
      })
      assert.equal(delCourseRes.status, 200)
      assert.equal((await delCourseRes.json()).deleted, true)

      // 确认删除后 404
      const afterDel = await fetch(`${appSrv.base}/api/academy/courses/${createdCourse.id}`)
      assert.equal(afterDel.status, 404)
    })

    // 7.2 简化章节编辑接口兼容：仅传 { title, content_md / contentMd / content } 保留原 summary/prompts/showcase_media/cases
    await test('简化章节编辑接口：PUT /api/academy/admin/chapters/:id 仅传 { title, content_md / contentMd / content } 完整保留其他字段', async () => {
      const cRes = await fetch(`${appSrv.base}/api/academy/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({ title: '极简编辑兼容测试课' }),
      })
      assert.equal(cRes.status, 201)
      const tmpCourse = (await cRes.json()).course

      const chRes = await fetch(`${appSrv.base}/api/academy/courses/${tmpCourse.id}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '原始标题',
          summary: '原始一句话描述，极简编辑时绝不可清空',
          content_md: '## 1.1 原始正文\n内容 A',
          prompts: [{ id: 'p-keep', title: '保留提示词', prompt: '保留的 prompt 内容' }],
          showcaseMedia: [
            { id: 'm-keep', sectionKey: '1.1', type: 'image', title: '保留样图', url: '/academy-media/ch1-assets-consistency.png', caption: '保留说明' },
          ],
          positiveExamples: [{ title: '保留正例', prompt: 'p+', highlights: ['亮点1'] }],
          negativeExamples: [{ title: '保留反例', prompt: 'p-', pitfalls: ['坑1'] }],
          cases: [
            {
              id: 'c-keep',
              sectionKey: '1.1',
              title: '保留实战案例',
              description: '保留案例描述',
              videoUrl: '/academy-media/ch6-origin.mp4',
              prompt: '保留案例提示词',
              refImages: ['/academy-media/ch1-assets-consistency.png'],
              refAudioUrl: '/academy-media/ch2-pos.mp3',
            },
          ],
        }),
      })
      assert.equal(chRes.status, 201)
      const origCh = (await chRes.json()).chapter

      // 1) PUT /api/academy/admin/chapters/:id 仅传 { title, content_md }
      const r1 = await fetch(`${appSrv.base}/api/academy/admin/chapters/${origCh.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '极简更新标题 v1',
          content_md: '## 1.1 更新后正文 v1\n支持直接插入多模态链接',
        }),
      })
      assert.equal(r1.status, 200)
      const ch1 = (await r1.json()).chapter
      assert.equal(ch1.title, '极简更新标题 v1')
      assert.equal(ch1.contentMd, '## 1.1 更新后正文 v1\n支持直接插入多模态链接')
      assert.equal(ch1.summary, '原始一句话描述，极简编辑时绝不可清空')
      assert.equal(ch1.prompts.length, 1)
      assert.equal(ch1.prompts[0].id, 'p-keep')
      assert.equal(ch1.showcaseMedia.length, 1)
      assert.equal(ch1.showcaseMedia[0].id, 'm-keep')
      assert.equal(ch1.showcaseMedia[0].url, '/academy-media/ch1-assets-consistency.png')
      assert.equal(ch1.cases.length, 1)
      assert.equal(ch1.cases[0].id, 'c-keep')
      assert.equal(ch1.cases[0].videoUrl, '/academy-media/ch6-origin.mp4')
      assert.equal(ch1.goodExample.title, '保留正例')
      assert.equal(ch1.badExample.title, '保留反例')

      // 2) PUT /api/academy/courses/:courseId/chapters/:id 仅传 { title, content }
      const r2 = await fetch(`${appSrv.base}/api/academy/courses/${tmpCourse.id}/chapters/${origCh.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '极简更新标题 v2',
          content: '## 1.1 通过 content 别名更新的正文 v2',
        }),
      })
      assert.equal(r2.status, 200)
      const ch2 = (await r2.json()).chapter
      assert.equal(ch2.title, '极简更新标题 v2')
      assert.equal(ch2.contentMd, '## 1.1 通过 content 别名更新的正文 v2')
      assert.equal(ch2.summary, '原始一句话描述，极简编辑时绝不可清空')
      assert.equal(ch2.showcaseMedia[0].id, 'm-keep')
      assert.equal(ch2.cases[0].id, 'c-keep')

      // 3) PUT /api/admin/academy/chapters/:id 仅传 { title, contentMd }
      const r3 = await fetch(`${appSrv.base}/api/admin/academy/chapters/${origCh.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '极简更新标题 v3',
          contentMd: '## 1.1 通过 contentMd 更新的正文 v3',
        }),
      })
      assert.equal(r3.status, 200)
      const ch3 = (await r3.json()).chapter
      assert.equal(ch3.title, '极简更新标题 v3')
      assert.equal(ch3.contentMd, '## 1.1 通过 contentMd 更新的正文 v3')
      assert.equal(ch3.summary, '原始一句话描述，极简编辑时绝不可清空')
      assert.equal(ch3.showcaseMedia[0].id, 'm-keep')
      assert.equal(ch3.cases[0].id, 'c-keep')

      // 清理临时课程
      const delTmp = await fetch(`${appSrv.base}/api/academy/courses/${tmpCourse.id}`, {
        method: 'DELETE',
        headers: { cookie: adminCookie },
      })
      assert.equal(delTmp.status, 200)
    })

    // 7.5 管理员多模态文件上传（multipart + JSON base64）与只读公开访问（200 / HEAD / Range 206 / 防路径穿越 / 413）
    await test('管理员多模态文件上传（图/音/视频/通用文件）与 GET /api/academy/uploads/:filename（Range 206 与安全防穿越）', async () => {
      function buildMultipartBody(boundary, fieldName, fileName, mimeType, buf) {
        const head = Buffer.from(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\n` +
            `Content-Type: ${mimeType}\r\n\r\n`,
          'utf8',
        )
        const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
        return Buffer.concat([head, buf, tail])
      }

      // 1) 普通会员 multipart 上传 -> 强返 403 admin_required
      const pngBytes = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      ])
      const b1 = '----AcademyTestBoundary1'
      const memberUpRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
        method: 'POST',
        headers: {
          cookie: cookieA,
          'Content-Type': `multipart/form-data; boundary=${b1}`,
        },
        body: buildMultipartBody(b1, 'file', 'demo.png', 'image/png', pngBytes),
      })
      assert.equal(memberUpRes.status, 403)
      assert.equal((await memberUpRes.json()).code, 'admin_required')

      // 2) 管理员 multipart 上传图片 (.png)
      const imgRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'Content-Type': `multipart/form-data; boundary=${b1}`,
        },
        body: buildMultipartBody(b1, 'file', '角色四视图.png', 'image/png', pngBytes),
      })
      assert.ok(imgRes.status === 200 || imgRes.status === 201, `图片上传应返 200/201，实际 ${imgRes.status}`)
      const imgJson = await imgRes.json()
      assert.equal(imgJson.ok, true)
      assert.ok(imgJson.url.startsWith('/api/academy/uploads/') && imgJson.url.endsWith('.png'))
      assert.equal(imgJson.name, '角色四视图.png')
      assert.equal(imgJson.kind, 'image')
      assert.equal(imgJson.size, pngBytes.length)
      assert.equal(imgJson.mimeType, 'image/png')

      // 验证落盘在 billing.sqlite 同级持久化目录下的 academy-uploads/
      const expectedUploadDir = resolveAcademyUploadsDir(tmpDir)
      assert.equal(expectedUploadDir, path.join(path.dirname(process.env.BILLING_DB_PATH), 'academy-uploads'))
      const imgStoredName = imgJson.url.slice('/api/academy/uploads/'.length)
      assert.ok(fs.existsSync(path.join(expectedUploadDir, imgStoredName)), '上传文件必须持久化落盘')

      // 3) 管理员 multipart 上传视频 (.mp4，4096 字节，用于后续 Range 206 测试)
      const vidBytes = Buffer.alloc(4096)
      for (let i = 0; i < vidBytes.length; i++) vidBytes[i] = i % 251
      const b2 = '----AcademyTestBoundary2'
      const vidRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'Content-Type': `multipart/form-data; boundary=${b2}`,
        },
        body: buildMultipartBody(b2, 'file', 'depth-motion.mp4', 'video/mp4', vidBytes),
      })
      assert.ok(vidRes.status === 200 || vidRes.status === 201)
      const vidJson = await vidRes.json()
      assert.equal(vidJson.ok, true)
      assert.equal(vidJson.kind, 'video')
      assert.equal(vidJson.name, 'depth-motion.mp4')
      assert.equal(vidJson.size, vidBytes.length)
      assert.equal(vidJson.mimeType, 'video/mp4')

      // 4) 管理员 multipart 上传音频 (.mp3)
      const audBytes = Buffer.from('ID3-mock-mp3-audio-payload-0123456789')
      const b3 = '----AcademyTestBoundary3'
      const audRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'Content-Type': `multipart/form-data; boundary=${b3}`,
        },
        body: buildMultipartBody(b3, 'file', 'voice-sample.mp3', 'audio/mpeg', audBytes),
      })
      assert.ok(audRes.status === 200 || audRes.status === 201)
      const audJson = await audRes.json()
      assert.equal(audJson.kind, 'audio')
      assert.equal(audJson.mimeType, 'audio/mpeg')
      assert.equal(audJson.size, audBytes.length)

      // 5) 管理员经兼容路由 POST /api/admin/academy/upload 以 JSON base64 上传通用文件 (.pdf 与 .glb)
      const pdfBytes = Buffer.from('%PDF-1.4\n% academy guide sample\n%%EOF\n')
      const pdfRes = await fetch(`${appSrv.base}/api/admin/academy/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          fileName: 'storyboard-template.pdf',
          mimeType: 'application/pdf',
          dataBase64: pdfBytes.toString('base64'),
        }),
      })
      assert.ok(pdfRes.status === 200 || pdfRes.status === 201)
      const pdfJson = await pdfRes.json()
      assert.equal(pdfJson.ok, true)
      assert.equal(pdfJson.kind, 'file')
      assert.equal(pdfJson.name, 'storyboard-template.pdf')
      assert.equal(pdfJson.size, pdfBytes.length)
      assert.equal(pdfJson.mimeType, 'application/pdf')

      const glbBytes = Buffer.from('glTF\x02\x00\x00\x00mock-glb-data')
      const glbRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          name: 'stage-prop.glb',
          base64: `data:model/gltf-binary;base64,${glbBytes.toString('base64')}`,
        }),
      })
      assert.ok(glbRes.status === 200 || glbRes.status === 201)
      const glbJson = await glbRes.json()
      assert.equal(glbJson.kind, 'file')
      assert.equal(glbJson.mimeType, 'model/gltf-binary')

      // 6) 拦截高危可执行脚本后缀 (.sh / .exe / .js / .html)
      for (const badName of ['evil.sh', 'trojan.exe', 'inject.js', 'xss.html']) {
        const badRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', cookie: adminCookie },
          body: JSON.stringify({
            fileName: badName,
            mimeType: 'text/plain',
            dataBase64: Buffer.from('echo pwned').toString('base64'),
          }),
        })
        assert.equal(badRes.status, 400, `高危后缀 ${badName} 必须被 400 拦截`)
        assert.equal((await badRes.json()).code, 'unsupported_file_type')
      }

      // 7) 超过 50MB 单文件上限返回 413
      const overBuf = Buffer.alloc(MAX_ACADEMY_UPLOAD_BYTES + 1024, 0x41)
      const bOver = '----AcademyTestBoundaryOver'
      const overRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
        method: 'POST',
        headers: {
          cookie: adminCookie,
          'Content-Type': `multipart/form-data; boundary=${bOver}`,
        },
        body: buildMultipartBody(bOver, 'file', 'too-large.mp4', 'video/mp4', overBuf),
      })
      assert.equal(overRes.status, 413, `超过 50MB 必须返回 413，实际 ${overRes.status}`)
      assert.equal((await overRes.json()).code, 'file_too_large')

      // 8) GET & HEAD /api/academy/uploads/:filename（公开只读，不带 cookie）
      const getImg = await fetch(`${appSrv.base}${imgJson.url}`)
      assert.equal(getImg.status, 200)
      assert.equal(getImg.headers.get('content-type'), 'image/png')
      assert.equal(getImg.headers.get('cache-control'), 'public, max-age=31536000, immutable')
      assert.equal(getImg.headers.get('accept-ranges'), 'bytes')
      assert.deepEqual(Buffer.from(await getImg.arrayBuffer()), pngBytes)

      const headVid = await fetch(`${appSrv.base}${vidJson.url}`, { method: 'HEAD' })
      assert.equal(headVid.status, 200)
      assert.equal(headVid.headers.get('content-type'), 'video/mp4')
      assert.equal(headVid.headers.get('content-length'), String(vidBytes.length))
      assert.equal((await headVid.arrayBuffer()).byteLength, 0)

      // 9) Range 206 拖动播放（显式区间 + 尾部 suffix + 越界 416）
      const r1 = await fetch(`${appSrv.base}${vidJson.url}`, { headers: { Range: 'bytes=0-1023' } })
      assert.equal(r1.status, 206)
      assert.equal(r1.headers.get('content-type'), 'video/mp4')
      assert.equal(r1.headers.get('content-range'), `bytes 0-1023/${vidBytes.length}`)
      assert.equal(r1.headers.get('content-length'), '1024')
      assert.deepEqual(Buffer.from(await r1.arrayBuffer()), vidBytes.subarray(0, 1024))

      const r2 = await fetch(`${appSrv.base}${vidJson.url}`, { headers: { Range: 'bytes=-512' } })
      assert.equal(r2.status, 206)
      assert.equal(r2.headers.get('content-range'), `bytes ${vidBytes.length - 512}-${vidBytes.length - 1}/${vidBytes.length}`)
      assert.deepEqual(Buffer.from(await r2.arrayBuffer()), vidBytes.subarray(vidBytes.length - 512))

      const r416 = await fetch(`${appSrv.base}${vidJson.url}`, { headers: { Range: 'bytes=99999-100000' } })
      assert.equal(r416.status, 416)

      // 10) 路径穿越拦截（400/404）与不存在文件（404）
      for (const travPath of [
        '/api/academy/uploads/..%2Fbilling.sqlite',
        '/api/academy/uploads/..%2F..%2Fetc%2Fpasswd',
        '/api/academy/uploads/nested/sub.png',
        '/api/academy/uploads/%2e%2e',
      ]) {
        const tr = await fetch(`${appSrv.base}${travPath}`)
        assert.ok(tr.status === 400 || tr.status === 404, `路径穿越 ${travPath} 应返 400/404，实际 ${tr.status}`)
      }
      const notFoundRes = await fetch(`${appSrv.base}/api/academy/uploads/does-not-exist-999.png`)
      assert.equal(notFoundRes.status, 404)
    })

    // 8. 存量旧版默认章节自动幂等升级 & 人工编辑过的不被覆盖
    await test('存量旧版默认章节自动幂等升级，管理员手工编辑过的章节绝不被覆盖', async () => {
      const legacyDbPath = path.join(tmpDir, 'legacy', 'billing.sqlite')
      const legacyDb = openBillingDbFile(legacyDbPath)
      const oldTs = '2026-10-01T00:00:00.000Z'
      const editedTs = '2026-11-15T08:30:00.000Z'

      legacyDb
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          oldTs,
          oldTs,
        )

      const legacyCh1Exact = `## 核心目标
在正式进入分镜出片前，先用**标准设定图 + 固定音色样本**把全剧最容易漂移的 4 个维度锁死：角色、场景、道具、音色。

## 1. 角色一致性与角色四视图
- **必做资产**：为每位核心角色先生成一张白底/浅灰底的**角色四视图（正面、左侧面、右侧面、背面）**，固定发型、五官特征、瞳色、服装纹理与配色锚点。
- **命名锚点**：在提示词中使用稳定的服装与外貌关键词（如「银灰齐肩短发、左耳银色耳扣、深青立领风衣配暗金盘扣」），不要在不同镜头临时改称呼。
- **画布连线**：在分镜画布将角色节点直接连线到对应出片镜的图片槽位，让模型持续读取同一视觉锚点。

## 2. 场景一致性、全局图与全景图
- **先全局后分镜**：先出 1 张高信息量的**场景全局图 / 360° 全景设定图**，明确主光源方向、建筑结构、门窗方位与主色调。
- **同景多角度**：拍摄特写或反打镜头时，同时连线「场景全局图 + 角色四视图」，并在提示词声明当前机位朝向（如「背靠落地窗，窗外霓虹冷光洒在右肩」）。

## 3. 道具一致性与道具三视图
- 对反复出现的关键道具（佩剑、手机、信物、载具）单独生成**道具三视图（正视、侧视、俯视/细节）**，材质与尺寸在提示词中保持一致描述。

## 4. 角色音色一致性绑定
- 在角色资产中绑定一段 **2–30 秒清晰无背景噪音的音色参考音频**，并在全剧保持同一角色对应同一音色文件，确保跨集跨镜声线统一。`

      const legacyCh2Feature = `## 核心目标
旧版默认正文摘要。

## 1. 镜头时长与台词字数黄金配比
- 5 秒镜头建议 12-20 字。`

      const manualEditedCh3 = `## 管理员自定义：团队内部视频工作流规范
- 这是运营管理员在后台手动改写的第 3 章教程，必须完整保留，不得被自动升级覆盖。`

      const legacyCh4Feature = `## 核心目标
把图变成影视镜头。

## 1. 景别阶梯与情绪对应
- 远景、中景、特写。`

      const manualAppendedCh5 = `## 核心目标
技术决定下限，剧本决定爆款上限。

## 1. 剧情创意：黄金 3 秒强钩子公式
- 反常识开局。

## 管理员补充：2026 爆款拆解案例
- 人工补充的独家讲义，不得覆盖。`

      const manualSameTsCh6 = `## 运营自定义动捕操作手册
- 即使时间戳未变化，非旧版默认内容也绝不可被覆盖。`

      const legacyCh7Feature = `## 核心目标
用 3D 导演台解决越轴。

## 1. 自建与导入 3D 场景与道具素材
- 拖入 GLB 模型。`

      const insertLegacy = legacyDb.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, '旧版摘要', ?, '旧版提示词', '[]', '[]', '[]', '{}', '{}', '[]', '[]', '[]', 1, ?, ?)`,
      )

      // 第 1 章：旧版原文精确匹配（即便 updated_at 曾被同步脚本碰过，内容原封不动仍应升级）
      insertLegacy.run('ch-01-visual-consistency', DEFAULT_ACADEMY_COURSE_ID, 1, '第 1 章', legacyCh1Exact, oldTs, editedTs)
      // 第 2 章：旧版骨架特征且未编辑（created_at === updated_at）-> 应升级
      insertLegacy.run('ch-02-dialogue-audio', DEFAULT_ACADEMY_COURSE_ID, 2, '第 2 章', legacyCh2Feature, oldTs, oldTs)
      // 第 3 章：管理员后台手工完全改写 -> 不得覆盖
      insertLegacy.run('ch-03-video-pipeline', DEFAULT_ACADEMY_COURSE_ID, 3, '第 3 章', manualEditedCh3, oldTs, editedTs)
      // 第 4 章：旧版骨架特征且未编辑 -> 应升级
      insertLegacy.run('ch-04-director-camera', DEFAULT_ACADEMY_COURSE_ID, 4, '第 4 章', legacyCh4Feature, oldTs, oldTs)
      // 第 5 章：管理员在旧版正文基础上人工追加并保存（updated_at !== created_at）-> 不得覆盖
      insertLegacy.run('ch-05-scriptwriting', DEFAULT_ACADEMY_COURSE_ID, 5, '第 5 章', manualAppendedCh5, oldTs, editedTs)
      // 第 6 章：同时间戳但正文已改为非旧版自定义内容 -> 不得覆盖
      insertLegacy.run('ch-06-depth-motion-ref', DEFAULT_ACADEMY_COURSE_ID, 6, '第 6 章', manualSameTsCh6, oldTs, oldTs)
      // 第 7 章：旧版骨架特征且未编辑 -> 应升级
      insertLegacy.run('ch-07-scene-3d-director', DEFAULT_ACADEMY_COURSE_ID, 7, '第 7 章', legacyCh7Feature, oldTs, oldTs)

      // 模拟老库启动时首次走 seed / 初始化逻辑
      const seededOrUpgraded = ensureAcademySeeded(legacyDb)
      assert.equal(seededOrUpgraded, true, '存量旧版默认章节应触发自动升级')

      const getRow = (id) =>
        legacyDb.prepare('SELECT id, content_md, created_at, updated_at FROM academy_chapters WHERE id = ?').get(id)

      // 应自动升级的 4 章：1, 2, 4, 7（升级为单源富媒体 Markdown 正文并清空旧独立 JSON 字段）
      for (const upgradedId of [
        'ch-01-visual-consistency',
        'ch-02-dialogue-audio',
        'ch-04-director-camera',
        'ch-07-scene-3d-director',
      ]) {
        const row = legacyDb
          .prepare(
            `SELECT id, content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                    good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
             FROM academy_chapters WHERE id = ?`,
          )
          .get(upgradedId)
        assert.deepEqual(
          extractNumberedH2Headings(row.content_md),
          EXPECTED_CHAPTER_SUBHEADINGS[upgradedId],
          `存量旧版章节 ${upgradedId} 应自动升级为带标准 ## <n>.<m> 二级小标题的单源 Markdown 正文`,
        )
        const media = extractRichMediaFromMarkdown(row.content_md)
        assert.ok(
          media.images.length + media.audios.length + media.videos.length >= 1,
          `存量旧版章节 ${upgradedId} 升级后 content_md 应内嵌真实 /academy-media/* 媒体`,
        )
        assert.ok(!row.content_md.includes('## 标准提示词示范'), `存量旧版章节 ${upgradedId} 升级后不得包含标准提示词示范`)
        assert.ok(!row.content_md.includes('## 正例 vs 反例对比'), `存量旧版章节 ${upgradedId} 升级后不得包含正反例对比`)
        assertClearedLegacyDbRow(row, `v1 升级章节 ${upgradedId}`)
      }

      // 管理员手工编辑过的 3 章：3, 5, 6 必须 100% 保持原样
      assert.equal(getRow('ch-03-video-pipeline').content_md, manualEditedCh3, '第 3 章管理员自定义正文不得被覆盖')
      assert.equal(getRow('ch-03-video-pipeline').updated_at, editedTs)
      assert.equal(getRow('ch-05-scriptwriting').content_md, manualAppendedCh5, '第 5 章管理员追加内容不得被覆盖')
      assert.equal(getRow('ch-05-scriptwriting').updated_at, editedTs)
      assert.equal(getRow('ch-06-depth-motion-ref').content_md, manualSameTsCh6, '第 6 章非旧版自定义内容不得被覆盖')
      assert.equal(getRow('ch-06-depth-motion-ref').updated_at, oldTs)

      // 幂等验证：再次运行 upgradeLegacyDefaultChapters 与 ensureAcademySeeded 均 0 变更
      const snapshotBefore = legacyDb.prepare('SELECT id, content_md, updated_at FROM academy_chapters ORDER BY sort_order').all()
      const secondUpgrade = upgradeLegacyDefaultChapters(legacyDb)
      assert.equal(secondUpgrade.upgradedCount, 0, '二次升级必须严格幂等（0 条更新）')
      assert.deepEqual(secondUpgrade.upgradedIds, [])
      assert.equal(ensureAcademySeeded(legacyDb), false)
      const snapshotAfter = legacyDb.prepare('SELECT id, content_md, updated_at FROM academy_chapters ORDER BY sort_order').all()
      assert.deepEqual(snapshotAfter, snapshotBefore, '幂等重复调用不得改动任何正文或时间戳')
    })

    // 9. 10 大章节单源 Markdown 富媒体语法（图片 ![]()、音频 [audio:]()、视频 [video:]()）与磁盘文件全量存在性断言
    await test('10 大章节 content_md 内嵌真实 /academy-media/* 富媒体语法、非第 2 章 0 音频、第 1 章 0 拆角色模型残留、4.5 Prompt Lens / 7.1 Sculta / 第 9-10 章全部完整', async () => {
      const publicDir = path.resolve(process.cwd(), 'public')
      const referencedUrls = new Set()
      let totalImages = 0
      let totalAudios = 0
      let totalVideos = 0
      let totalCodeBlocks = 0

      const assertValidAcademyUrl = (url, label) => {
        const s = String(url || '').trim()
        assert.ok(s.startsWith('/academy-media/'), `${label} 必须为 /academy-media/* 路径，实际：${JSON.stringify(url)}`)
        const absFile = path.join(publicDir, s.replace(/^\/+/, ''))
        assert.ok(fs.existsSync(absFile), `${label} 对应磁盘文件不存在：${absFile}`)
        const st = fs.statSync(absFile)
        assert.ok(st.isFile() && st.size > 0, `${label} 对应磁盘文件必须非空：${absFile}`)
        referencedUrls.add(s)
      }

      for (const ch of defaultChapters) {
        const { images, audios, videos } = extractRichMediaFromMarkdown(ch.contentMd)
        if (ch.id === 'ch-04-director-camera') {
          assert.deepEqual(
            images.map((i) => i.url),
            EXPECTED_CH4_ALL_IMAGES,
            `${ch.id} 应完整包含 4.1(6张)/4.2(5张)/4.3(6张)/4.4(1张) 纯净首帧参考图与 4.5 Prompt Lens 实拍图`,
          )
        } else {
          assert.ok(images.length >= 1, `${ch.id} content_md 必须内嵌真实图片语法 ![]()`)
        }
        if (ch.id === 'ch-02-dialogue-audio') {
          assert.ok(audios.length >= 1, `${ch.id}（配音与字幕）必须包含真实音频 [audio:]()`)
        } else {
          assert.equal(
            audios.length,
            0,
            `全学院仅第 2 章保留音频，${ch.id} 必须严格为 0 条 [audio:...] 引用，实际 ${audios.length}`,
          )
          assert.ok(
            !/\[audio:|\.mp3\b/i.test(ch.contentMd),
            `全学院仅第 2 章保留音频，${ch.id} content_md 不得包含任何 [audio:...] 或 .mp3 引用`,
          )
        }
        if (['ch-02-dialogue-audio', 'ch-03-video-pipeline', 'ch-04-director-camera', 'ch-06-depth-motion-ref', 'ch-07-scene-3d-director', 'ch-08-blender-whitebox', 'ch-11-experts-skills-tools'].includes(ch.id)) {
          assert.ok(videos.length >= 1, `${ch.id} content_md 必须内嵌真实视频 [video:]()`)
        }
        assert.ok(
          images.length + audios.length + videos.length >= 1,
          `${ch.id} content_md 必须内嵌真实富媒体`,
        )
        for (const [idx, m] of images.entries()) {
          assertValidAcademyUrl(m.url, `${ch.id}.md.images[${idx}]`)
        }
        for (const [idx, m] of audios.entries()) {
          assertValidAcademyUrl(m.url, `${ch.id}.md.audios[${idx}]`)
        }
        for (const [idx, m] of videos.entries()) {
          assertValidAcademyUrl(m.url, `${ch.id}.md.videos[${idx}]`)
        }
        totalImages += images.length
        totalAudios += audios.length
        totalVideos += videos.length

        const codeBlocks = [...ch.contentMd.matchAll(/```text\n[\s\S]+?\n```/g)]
        assert.ok(codeBlocks.length >= 3, `${ch.id} content_md 应包含各小节实战提示词代码块`)
        totalCodeBlocks += codeBlocks.length

        assert.ok(!ch.contentMd.includes('## 标准提示词示范'), `${ch.id} 不得包含 ## 标准提示词示范`)
        assert.ok(!ch.contentMd.includes('## 正例 vs 反例对比'), `${ch.id} 不得包含 ## 正例 vs 反例对比`)
        assert.ok(!/^###\s+正例：/m.test(ch.contentMd), `${ch.id} 不得包含 ### 正例：`)
        assert.ok(!/^###\s+反例：/m.test(ch.contentMd), `${ch.id} 不得包含 ### 反例：`)
        assert.ok(!ch.contentMd.includes('> **正例解析**：'), `${ch.id} 不得包含正例解析引用块`)
        assert.ok(!ch.contentMd.includes('> **反例剖析**：'), `${ch.id} 不得包含反例剖析引用块`)
      }

      // 第 3 章 3.1–3.5 专属画布/工作台实战截图 + 3.5 纯净参考原图/2x2原图/4切图 + 3.1–3.4 及 3.5 全 4 镜 GFlow + 总览示范视频专项断言
      const ch3 = defaultChapters.find((c) => c.id === 'ch-03-video-pipeline')
      assert.ok(ch3, '必须存在第 3 章 ch-03-video-pipeline')
      const expectedCh3Assets = [
        ['3.1', ['/academy-media/ch3-1-canvas-t2i.png'], ['/academy-media/ch3-1-t2i.mp4']],
        ['3.2', ['/academy-media/ch3-2-canvas-t2v.png'], ['/academy-media/ch3-2-t2v.mp4']],
        ['3.3', ['/academy-media/ch3-3-canvas-i2v.png'], ['/academy-media/ch3-3-i2v.mp4']],
        ['3.4', ['/academy-media/ch3-4-canvas-multimodal.png'], ['/academy-media/ch3-4-multimodal.mp4']],
        [
          '3.5',
          [
            '/academy-media/ch3-5-grid-workbench.png',
            '/academy-media/ch3-5-grid-reslice.png',
            '/academy-media/ch1-1-char-turnaround.png',
            '/academy-media/ch1-2-scene-panorama.png',
            '/academy-media/ch1-3-prop-turnaround.png',
            '/academy-media/ch3-5-grid-full-2x2.png',
            '/academy-media/ch3-5-grid-slice-01.png',
            '/academy-media/ch3-5-grid-slice-02.png',
            '/academy-media/ch3-5-grid-slice-03.png',
            '/academy-media/ch3-5-grid-slice-04.png',
          ],
          [
            '/academy-media/ch3-5-grid-demo.mp4',
            '/academy-media/ch3-5-shot-01.mp4',
            '/academy-media/ch3-5-shot-02.mp4',
            '/academy-media/ch3-5-shot-03.mp4',
            '/academy-media/ch3-5-shot-04.mp4',
          ],
        ],
      ]
      const ch3AllImages = extractRichMediaFromMarkdown(ch3.contentMd).images
      assert.equal(ch3AllImages.length, 14, '第 3 章应精确包含 14 张图（3.1–3.4 画布截图 + 3.5 工作台与全套多宫格纯净参考/切图）')
      for (const staleImg of [
        '/academy-media/ch3-1-storyboard-hub.png',
        '/academy-media/ch3-video-gen.png',
        '/academy-media/ch1-2-scene-assets.png',
        '/academy-media/ch1-assets-consistency.png',
      ]) {
        assert.ok(!ch3.contentMd.includes(staleImg), `第 3 章不得残留不搭边旧截图：${staleImg}`)
      }
      const ch3Parts = ch3.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, imgUrls, videoUrls] of expectedCh3Assets) {
        const sec = ch3Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 3 章必须包含二级小节 ${secKey}`)
        const { images, videos } = extractRichMediaFromMarkdown(sec)
        for (const imgUrl of imgUrls) {
          assert.ok(
            images.some((i) => i.url === imgUrl),
            `第 3 章小节 ${secKey} 必须嵌入对应画布实战截图 ${imgUrl}`,
          )
          const absPng = path.join(publicDir, imgUrl.replace(/^\/+/, ''))
          const pngStat = fs.statSync(absPng)
          assert.ok(
            pngStat.size >= 50 * 1024 && pngStat.size <= 5 * 1024 * 1024,
            `${imgUrl} 必须为高清清晰 PNG（50KB–5MB），实际 ${pngStat.size} bytes`,
          )
        }
        for (const videoUrl of videoUrls) {
          assert.ok(
            videos.some((v) => v.url === videoUrl),
            `第 3 章小节 ${secKey} 必须以 [video:标题](${videoUrl}) 嵌入真实示范视频`,
          )
          const absMp4 = path.join(publicDir, videoUrl.replace(/^\/+/, ''))
          const mp4Stat = fs.statSync(absMp4)
          const maxBytes = videoUrl === '/academy-media/ch3-5-grid-demo.mp4' ? 8 * 1024 * 1024 : 2.5 * 1024 * 1024
          assert.ok(
            mp4Stat.size >= 300 * 1024 && mp4Stat.size <= maxBytes,
            `${videoUrl} 必须为 Web 轻量 MP4（300KB–${(maxBytes / 1024 / 1024).toFixed(1)}MB），实际 ${mp4Stat.size} bytes`,
          )
        }
        assert.ok(/```text\n[\s\S]+?\n```/.test(sec), `第 3 章小节 ${secKey} 必须附带真实生成提示词代码块`)
      }
      // 3.5 四镜闭环专项断言：4 张切图下载 + 4 条 GFlow 提示词代码块 + 4 段 GFlow 视频播放与下载
      const sec35 = ch3Parts.find((p) => /^##\s+3\.5\b/.test(p))
      assert.ok(sec35, '第 3 章必须包含 3.5 小节')
      assert.equal(
        (sec35.match(/```text\n[\s\S]+?\n```/g) || []).length,
        5,
        '3.5 应精确包含 5 个可复制提示词代码块（1 个 2×2 多宫格方案 + 4 个 GFlow 分镜视频提示词）',
      )
      for (const num of ['01', '02', '03', '04']) {
        assert.ok(
          sec35.includes(`[file:下载 3.5 切出单镜 #${num} 参考图 (ch3-5-grid-slice-${num}.png)](/academy-media/ch3-5-grid-slice-${num}.png)`),
          `3.5 必须提供切图 #${num} 一键下载链接`,
        )
        assert.ok(
          sec35.includes(`[file:下载 3.5 镜 #${num} GFlow 示范视频 (ch3-5-shot-${num}.mp4)](/academy-media/ch3-5-shot-${num}.mp4)`),
          `3.5 必须提供镜 #${num} GFlow 示范视频一键下载链接`,
        )
      }

      // 第 4 章 4.1(6段)/4.2(5段)/4.3(6段) 全套 17 段 GFlow 分项示范 + 4.4 高阶示范与资产库/案例库实拍图（全章 0 独立音频）
      const ch4 = defaultChapters.find((c) => c.id === 'ch-04-director-camera')
      assert.ok(ch4, '必须存在第 4 章 ch-04-director-camera')
      assert.equal(
        extractRichMediaFromMarkdown(ch4.contentMd).images.length,
        EXPECTED_CH4_ALL_IMAGES.length,
        '第 4 章应含 4.1(6)+4.2(5)+4.3(6)+4.4(1) 纯净首帧参考图与 2 张资产/案例库实拍图（共 20 张）',
      )
      assert.equal(
        extractRichMediaFromMarkdown(ch4.contentMd).videos.length,
        EXPECTED_CH4_ALL_VIDEOS.length,
        '第 4 章应含 4.1(6)+4.2(5)+4.3(6)+4.4(1) 共 18 段示范视频',
      )
      const ch4Parts = ch4.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, pairs] of Object.entries(EXPECTED_CH4_SECTION_MEDIA)) {
        const sec = ch4Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 4 章必须包含二级小节 ${secKey}`)
        const { images, videos } = extractRichMediaFromMarkdown(sec)
        const expectedSecImages =
          secKey === '4.4'
            ? [...pairs.map(([refImgUrl]) => refImgUrl), '/academy-media/p1-vfx-action-tab.png', '/academy-media/p1-cases-library.png']
            : pairs.map(([refImgUrl]) => refImgUrl)
        assert.deepEqual(
          images.map((i) => i.url),
          expectedSecImages,
          `第 4 章小节 ${secKey} 必须完整展示所有纯净首帧参考图`,
        )
        assert.deepEqual(
          videos.map((v) => v.url),
          pairs.map(([, videoUrl]) => videoUrl),
          `第 4 章小节 ${secKey} 必须完整嵌入所有独立示范视频`,
        )
        const codeBlocks = [...sec.matchAll(/```text\n[\s\S]+?\n```/g)]
        assert.ok(
          codeBlocks.length >= pairs.length,
          `第 4 章小节 ${secKey} 每段示范均须配齐可复制完整提示词代码块（期望 >=${pairs.length}，实际 ${codeBlocks.length}）`,
        )
        for (const [refImgUrl, videoUrl] of pairs) {
          const refStat = fs.statSync(path.join(publicDir, refImgUrl.replace(/^\/+/, '')))
          assert.ok(
            refStat.size >= 50 * 1024 && refStat.size <= 5 * 1024 * 1024,
            `${refImgUrl} 必须为轻量清晰 PNG（50KB–350KB），实际 ${refStat.size} bytes`,
          )
          assert.ok(
            sec.includes(`(${refImgUrl})`),
            `第 4 章小节 ${secKey} 必须包含参考图下载/预览链接 ${refImgUrl}`,
          )
          const absMp4 = path.join(publicDir, videoUrl.replace(/^\/+/, ''))
          const stat = fs.statSync(absMp4)
          assert.ok(
            stat.size >= 300 * 1024 && stat.size <= 2 * 1024 * 1024,
            `${videoUrl} 必须为 Web 轻量 MP4（300KB–2MB），实际 ${stat.size} bytes`,
          )
          if (secKey !== '4.4') {
            assert.ok(
              sec.includes(`[file:`) && sec.includes(`(${videoUrl})`),
              `第 4 章小节 ${secKey} 必须为 ${videoUrl} 提供直接下载链接`,
            )
          }
        }
      }
      assert.ok(!ch4.contentMd.includes('## 4.5'), '第 4 章不应再包含已下线的 4.5 小节')

      // P0/P1 专项断言：第 1 章 1.1 清理「拆角色模型」+ 1.1–1.8 高清成品图 + 第 2 章精修 3 张新实拍图与 LipSync 视频
      const ch1 = defaultChapters.find((c) => c.id === 'ch-01-visual-consistency')
      assert.ok(ch1, '必须存在第 1 章 ch-01-visual-consistency')
      assert.ok(!ch1.contentMd.includes('拆角色模型'), '第 1 章不得残留「拆角色模型」字样')
      const ch1Parts = ch1.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, imgUrl, minKb, maxKb] of [
        ['1.1', '/academy-media/ch1-1-char-turnaround.png', 100, 280],
        ['1.1', '/academy-media/ch1-1-makeup-ui.png', 100, 280],
        ['1.1', '/academy-media/ch1-1-makeup-before-after.png', 100, 280],
        ['1.2', '/academy-media/ch1-2-scene-panorama.png', 100, 280],
        ['1.2', '/academy-media/ch1-2-scene-refine-ui.png', 100, 280],
        ['1.3', '/academy-media/ch1-3-prop-turnaround.png', 100, 280],
        ['1.3', '/academy-media/ch1-3-prop-refine-ui.png', 100, 280],
        ['1.5', '/academy-media/ch1-5-art-style.png', 120, 280],
        ['1.6', '/academy-media/ch1-6-lighting-tone.png', 120, 280],
        ['1.7', '/academy-media/ch1-7-costume-state.png', 120, 280],
        ['1.8', '/academy-media/ch1-8-axis-scale.png', 120, 280],
        ['1.9', '/academy-media/ch1-9-costume-library.png', 80, 5120],
        ['1.9', '/academy-media/ch1-9-costume-refine-ui.png', 80, 5120],
        ['1.9', '/academy-media/ch1-9-costume-tryon-ui.png', 80, 5120],
      ]) {
        const sec = ch1Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 1 章必须包含二级小节 ${secKey}`)
        const { images } = extractRichMediaFromMarkdown(sec)
        assert.ok(
          images.some((i) => i.url === imgUrl),
          `第 1 章小节 ${secKey} 必须嵌入真实成品图 ${imgUrl}`,
        )
        if (secKey !== '1.1') {
          assert.ok(
            !sec.includes('/academy-media/ch1-assets-consistency.png'),
            `第 1 章小节 ${secKey} 不得再重复使用旧界面图 ch1-assets-consistency.png`,
          )
        }
        const st = fs.statSync(path.join(publicDir, imgUrl.replace(/^\/+/, '')))
        assert.ok(
          st.size >= minKb * 1024 && st.size <= Math.max(maxKb, 5120) * 1024,
          `${imgUrl} 必须压缩至 ${minKb}–${maxKb}KB，实际 ${st.size} bytes`,
        )
      }

      const ch2 = defaultChapters.find((c) => c.id === 'ch-02-dialogue-audio')
      assert.ok(ch2, '必须存在第 2 章 ch-02-dialogue-audio')
      const ch2Parts = ch2.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, imgUrl] of [
        ['2.1', '/academy-media/ch2-1-voice-library.png'],
        ['2.2', '/academy-media/ch2-2-emotion-voice.png'],
        ['2.3', '/academy-media/ch2-3-subtitle-timeline.png'],
        ['2.4', '/academy-media/ch2-4-music-studio-bgm.png'],
        ['2.5', '/academy-media/ch2-5-music-studio-sfx.png'],
        ['2.6', '/academy-media/ch2-6-music-studio-lyrics.png'],
      ]) {
        const sec = ch2Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 2 章必须包含小节 ${secKey}`)
        assert.ok(
          extractRichMediaFromMarkdown(sec).images.some((i) => i.url === imgUrl),
          `第 2 章小节 ${secKey} 必须嵌入实拍图 ${imgUrl}`,
        )
        const st = fs.statSync(path.join(publicDir, imgUrl.replace(/^\/+/, '')))
        assert.ok(st.size >= 100 * 1024 && st.size <= 5 * 1024 * 1024, `${imgUrl} 必须压缩至 100–250KB，实际 ${st.size} bytes`)
      }
      const ch2Sec23 = ch2Parts.find((p) => /^##\s+2\.3\b/.test(p))
      assert.ok(ch2Sec23, '第 2 章必须包含小节 2.3')
      assert.ok(
        extractRichMediaFromMarkdown(ch2Sec23).videos.some((v) => v.url === '/academy-media/ch2-3-lipsync.mp4'),
        '第 2 章小节 2.3 必须嵌入 [video:...](/academy-media/ch2-3-lipsync.mp4)',
      )
      assert.ok(!ch2Sec23.includes('/academy-media/ch3-video-gen.png'), '第 2 章 2.3 不得残留无关旧图 ch3-video-gen.png')
      assert.ok(/```text\n[\s\S]+?\n```/.test(ch2Sec23), '第 2 章 2.3 必须附带对应视频/口型提示词代码块')
      {
        const st = fs.statSync(path.join(publicDir, 'academy-media/ch2-3-lipsync.mp4'))
        assert.ok(st.size >= 300 * 1024 && st.size <= 2.5 * 1024 * 1024, `ch2-3-lipsync.mp4 体积应为 300KB–2.5MB，实际 ${st.size}`)
      }
      // 2.4 剧情 BGM 对比（Flow Music 悬疑铺垫 vs Suno 高潮追逐）
      const ch2Sec24 = ch2Parts.find((p) => /^##\s+2\.4\b/.test(p))
      assert.ok(ch2Sec24, '第 2 章必须包含小节 2.4')
      for (const bgmUrl of ['/academy-media/ch2-4-bgm-suspense.mp3', '/academy-media/ch2-4-bgm-chase.mp3']) {
        assert.ok(
          extractRichMediaFromMarkdown(ch2Sec24).audios.some((a) => a.url === bgmUrl),
          `第 2 章 2.4 必须嵌入示范 BGM：${bgmUrl}`,
        )
        const st = fs.statSync(path.join(publicDir, bgmUrl.replace(/^\/+/, '')))
        assert.ok(st.size >= 100 * 1024 && st.size <= 2.5 * 1024 * 1024, `${bgmUrl} 体积应合理，实际 ${st.size}`)
      }
      assert.ok([...ch2Sec24.matchAll(/```text\n[\s\S]+?\n```/g)].length >= 2, '第 2 章 2.4 必须附带两首 BGM 对应可一键复制提示词代码块')
      // 2.5 环境底噪与动作音效（Suno sounds）
      const ch2Sec25 = ch2Parts.find((p) => /^##\s+2\.5\b/.test(p))
      assert.ok(ch2Sec25, '第 2 章必须包含小节 2.5')
      for (const sfxUrl of ['/academy-media/ch2-5-ambience-rain-cafe.mp3', '/academy-media/ch2-5-sfx-sprint-energy.mp3']) {
        assert.ok(
          extractRichMediaFromMarkdown(ch2Sec25).audios.some((a) => a.url === sfxUrl),
          `第 2 章 2.5 必须嵌入示范音效：${sfxUrl}`,
        )
        const st = fs.statSync(path.join(publicDir, sfxUrl.replace(/^\/+/, '')))
        assert.ok(st.size >= 80 * 1024 && st.size <= 2.0 * 1024 * 1024, `${sfxUrl} 体积应合理，实际 ${st.size}`)
      }
      assert.ok([...ch2Sec25.matchAll(/```text\n[\s\S]+?\n```/g)].length >= 2, '第 2 章 2.5 必须附带环境音与 SFX 对应可一键复制提示词代码块')
      // 2.6 漫剧主题曲歌词示例 + 真实演唱版音频试听 + 分轨去人声避让台词说明
      const ch2Sec26 = ch2Parts.find((p) => /^##\s+2\.6\b/.test(p))
      assert.ok(ch2Sec26, '第 2 章必须包含小节 2.6')
      assert.ok(
        extractRichMediaFromMarkdown(ch2Sec26).audios.some((a) => a.url === '/academy-media/ch2-6-theme-song-vocal.mp3'),
        '第 2 章 2.6 必须嵌入真实演唱版主题曲试听：/academy-media/ch2-6-theme-song-vocal.mp3',
      )
      {
        const st = fs.statSync(path.join(publicDir, 'academy-media/ch2-6-theme-song-vocal.mp3'))
        assert.ok(st.size >= 500 * 1024 && st.size <= 5 * 1024 * 1024, `ch2-6-theme-song-vocal.mp3 体积应合理，实际 ${st.size}`)
      }
      assert.ok(ch2Sec26.includes('[Verse 1]') && ch2Sec26.includes('[Chorus]'), '第 2 章 2.6 必须包含 [Verse] / [Chorus] 主题曲结构歌词')
      assert.ok(ch2Sec26.includes('词曲分轨') && ch2Sec26.includes('clip_id'), '第 2 章 2.6 必须说明 P1 词曲分轨去人声避让台词思路')
      assert.ok(/```text\n[\s\S]+?\n```/.test(ch2Sec26), '第 2 章 2.6 必须附带主题曲歌词代码块')
      // 确认第 2 章已移除 2.7 小节与 ch2-7-three-track-mix.mp4
      assert.ok(!ch2Parts.some((p) => /^##\s+2\.7\b/.test(p)), '第 2 章不应再包含小节 2.7')
      assert.ok(!ch2.contentMd.includes('ch2-7-three-track-mix.mp4'), '第 2 章不应再引用 ch2-7-three-track-mix.mp4')
      assert.ok(!fs.existsSync(path.join(publicDir, 'academy-media/ch2-7-three-track-mix.mp4')), '孤儿文件 ch2-7-three-track-mix.mp4 必须已删除')

      const ch5 = defaultChapters.find((c) => c.id === 'ch-05-scriptwriting')
      assert.ok(ch5, '必须存在第 5 章 ch-05-scriptwriting')
      const ch5AllImgs = extractRichMediaFromMarkdown(ch5.contentMd).images
      assert.deepEqual(
        ch5AllImgs.map((i) => i.url),
        [
          '/academy-media/ch5-1-creative-studio.png',
          '/academy-media/ch5-2-funny-dialogue.png',
          '/academy-media/ch5-3-project-overview.png',
          '/academy-media/ch5-4-kb-script-upload.png',
          '/academy-media/ch5-4-kb-bot-retrieve.png',
        ],
        '第 5 章必须精确仅引用 5.1/5.2/5.3/5.4 五张实拍图，严禁残留无关旧图',
      )
      for (const staleCh5Img of [
        '/academy-media/ch5-script-bots.png',
        '/academy-media/ch3-1-storyboard-hub.png',
        '/academy-media/ch3-video-gen.png',
      ]) {
        assert.ok(!ch5.contentMd.includes(staleCh5Img), `第 5 章不得残留无关旧图：${staleCh5Img}`)
      }
      assert.equal(
        extractRichMediaFromMarkdown(ch5.contentMd).audios.length,
        0,
        '第 5 章必须严守 0 音频引用',
      )
      assert.ok(!/\[audio:|\.mp3\b/i.test(ch5.contentMd), '第 5 章正文不得包含任何 [audio:...] 或 .mp3 引用')
      const ch5Parts = ch5.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, imgUrls] of [
        ['5.1', ['/academy-media/ch5-1-creative-studio.png']],
        ['5.2', ['/academy-media/ch5-2-funny-dialogue.png']],
        ['5.3', ['/academy-media/ch5-3-project-overview.png']],
        ['5.4', ['/academy-media/ch5-4-kb-script-upload.png', '/academy-media/ch5-4-kb-bot-retrieve.png']],
      ]) {
        const sec = ch5Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 5 章必须包含小节 ${secKey}`)
        const secImgs = extractRichMediaFromMarkdown(sec).images
        assert.deepEqual(
          secImgs.map((i) => i.url),
          imgUrls,
          `第 5 章小节 ${secKey} 必须且仅嵌入对应实拍图 ${imgUrls.join(', ')}`,
        )
        for (const imgUrl of imgUrls) {
          const st = fs.statSync(path.join(publicDir, imgUrl.replace(/^\/+/, '')))
          assert.ok(
            st.size >= 100 * 1024 && st.size <= 5 * 1024 * 1024,
            `${imgUrl} 必须压缩至 100–250KB，实际 ${st.size} bytes`,
          )
        }
      }

      const ch6 = defaultChapters.find((c) => c.id === 'ch-06-depth-motion-ref')
      assert.ok(ch6, '必须存在第 6 章 ch-06-depth-motion-ref')
      const ch6Parts = ch6.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, vidUrl] of [
        ['6.1', '/academy-media/ch6-origin.mp4'],
        ['6.2', '/academy-media/ch6-depth.mp4'],
        ['6.3', '/academy-media/ch6-3-driven-result.mp4'],
      ]) {
        const sec = ch6Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 6 章必须包含小节 ${secKey}`)
        assert.ok(
          extractRichMediaFromMarkdown(sec).videos.some((v) => v.url === vidUrl),
          `第 6 章小节 ${secKey} 必须嵌入 ${vidUrl} 构成三联闭环`,
        )
      }
      const ch6Sec63 = ch6Parts.find((p) => /^##\s+6\.3\b/.test(p))
      assert.ok(!ch6Sec63.includes('/academy-media/ch3-video-gen.png'), '第 6 章 6.3 不得残留无关旧图 ch3-video-gen.png')
      for (const ch6RefImg of [
        '/academy-media/ch6-3-swordsman-turnaround.png',
        '/academy-media/ch6-3-corridor-scene.png',
        '/academy-media/ch6-3-ref-first.png',
        '/academy-media/ch6-3-ref-last.png',
      ]) {
        assert.ok(
          extractRichMediaFromMarkdown(ch6Sec63).images.some((i) => i.url === ch6RefImg),
          `第 6 章 6.3 必须展示纯净参考图 ${ch6RefImg}`,
        )
      }
      assert.ok(/```text\n[\s\S]+?\n```/.test(ch6Sec63), '第 6 章 6.3 必须附带对应深度反哺提示词代码块')
      assert.equal(
        extractRichMediaFromMarkdown(ch6.contentMd).audios.length,
        0,
        '第 6 章（深度捕捉）必须彻底移除所有不相关的音频引用（0 条 [audio:...]）',
      )
      assert.ok(
        !/\[audio:|\.mp3\b/i.test(ch6.contentMd),
        '第 6 章（深度捕捉）content_md 不得包含任何 [audio:...] 或 .mp3 引用',
      )
      for (const ch6Vid of ['ch6-origin.mp4', 'ch6-depth.mp4', 'ch6-3-driven-result.mp4']) {
        const st = fs.statSync(path.join(publicDir, 'academy-media', ch6Vid))
        assert.ok(st.size >= 300 * 1024 && st.size <= 2.5 * 1024 * 1024, `${ch6Vid} 体积应为 300KB–2.5MB，实际 ${st.size}`)
      }

      const ch7 = defaultChapters.find((c) => c.id === 'ch-07-scene-3d-director')
      assert.ok(ch7, '必须存在第 7 章 ch-07-scene-3d-director')
      const ch7Parts = ch7.contentMd.split(/(?=^##\s+)/m)
      const ch7Sec71 = ch7Parts.find((p) => /^##\s+7\.1\b/.test(p))
      assert.ok(ch7Sec71, '第 7 章必须包含小节 7.1')
      assert.ok(ch7Sec71.includes('Sculta') && ch7Sec71.includes('.glb'), '第 7 章 7.1 必须包含 Sculta .glb 3D 道具建模实操讲解')
      assert.ok(
        extractRichMediaFromMarkdown(ch7Sec71).images.some((i) => i.url === '/academy-media/ch7-1-sculta-3d.png'),
        '第 7 章 7.1 必须嵌入 Sculta 实拍截图 ch7-1-sculta-3d.png',
      )
      {
        const st = fs.statSync(path.join(publicDir, 'academy-media/ch7-1-sculta-3d.png'))
        assert.ok(st.size >= 100 * 1024 && st.size <= 5 * 1024 * 1024, `ch7-1-sculta-3d.png 必须压缩至 100–250KB，实际 ${st.size} bytes`)
      }
      const ch7Sec73 = ch7Parts.find((p) => /^##\s+7\.3\b/.test(p))
      assert.ok(ch7Sec73, '第 7 章必须包含小节 7.3')
      assert.ok(
        ch7Sec73.includes('[video:室内三维机位参考生成成片示例](/academy-media/ch7-3-interior-ref-video.mp4)'),
        '第 7 章 7.3 必须嵌入 [video:室内三维机位参考生成成片示例](/academy-media/ch7-3-interior-ref-video.mp4)',
      )
      assert.ok(
        !ch7Sec73.includes('/academy-media/ch6-depth.mp4'),
        '第 7 章 7.3 不得继续使用 ch6-depth.mp4 占位视频',
      )
      assert.ok(ch7Sec73.includes('ch7-3-studio3d-camera.png'), '第 7 章 7.3 必须附带 ch7-3-studio3d-camera.png 界面说明')
      assert.ok(
        extractRichMediaFromMarkdown(ch7Sec73).images.some((i) => i.url === '/academy-media/ch7-3-viewport-ref.png'),
        '第 7 章 7.3 必须单独展示纯净去 UI/Gizmo 3D 视口参考图 ch7-3-viewport-ref.png',
      )
      assert.ok(/```text\n[\s\S]+?\n```/.test(ch7Sec73), '第 7 章 7.3 必须附带真实使用的生成提示词代码块')
      {
        const mp4Path = path.join(publicDir, 'academy-media/ch7-3-interior-ref-video.mp4')
        assert.ok(fs.existsSync(mp4Path), '磁盘必须存在 public/academy-media/ch7-3-interior-ref-video.mp4')
        const st = fs.statSync(mp4Path)
        assert.ok(st.size >= 300 * 1024 && st.size <= 2.5 * 1024 * 1024, `ch7-3-interior-ref-video.mp4 体积应为 300KB–2.5MB，实际 ${st.size}`)
      }

      // 第 8 章 8.1–8.4 专属 6 个素材（4 PNG + 2 MP4）、0 音频与核心要点专项断言
      const ch8 = defaultChapters.find((c) => c.id === 'ch-08-blender-whitebox')
      assert.ok(ch8, '必须存在第 8 章 ch-08-blender-whitebox')
      assert.equal(extractRichMediaFromMarkdown(ch8.contentMd).audios.length, 0, '第 8 章必须严格为 0 音频引用')
      assert.ok(!/\[audio:|\.mp3\b/i.test(ch8.contentMd), '第 8 章不得包含任何 [audio:...] 或 .mp3 引用')
      const ch8Parts = ch8.contentMd.split(/(?=^##\s+)/m)
      const ch8PngAssets = [
        ['8.1', '/academy-media/ch8-1-blender-blockout.png'],
        ['8.2', '/academy-media/ch8-2-blender-camera-rig.png'],
        ['8.3', '/academy-media/ch8-3-canvas-ref-setup.png'],
        ['8.3', '/academy-media/ch1-1-char-turnaround.png'],
        ['8.3', '/academy-media/ch1-3-prop-turnaround.png'],
        ['8.3', '/academy-media/ch8-3-ref-first.png'],
        ['8.3', '/academy-media/ch8-3-ref-last.png'],
        ['8.4', '/academy-media/ch8-4-whitebox-pitfall.png'],
        ['8.5', '/academy-media/ch8-5-inspector-previs.png'],
        ['8.5', '/academy-media/ch8-5-animatic-modal.png'],
        ['8.5', '/academy-media/ch8-5-ref-first.png'],
        ['8.5', '/academy-media/ch8-5-ref-last.png'],
      ]
      for (const [secKey, imgUrl] of ch8PngAssets) {
        const sec = ch8Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 8 章必须包含二级小节 ${secKey}`)
        assert.ok(
          extractRichMediaFromMarkdown(sec).images.some((i) => i.url === imgUrl),
          `第 8 章小节 ${secKey} 必须嵌入 ${imgUrl}`,
        )
        const absPng = path.join(publicDir, imgUrl.replace(/^\/+/, ''))
        assert.ok(fs.existsSync(absPng), `磁盘必须存在 ${absPng}`)
        const st = fs.statSync(absPng)
        assert.ok(
          st.size >= 80 * 1024 && st.size <= 5 * 1024 * 1024,
          `${imgUrl} 必须压缩至 80–350KB，实际 ${st.size} bytes`,
        )
      }
      assert.ok(
        ch8Parts.find((p) => /^##\s+8\.3\b/.test(p)).includes('[file:下载 8.2 白模参考视频 (ch8-2-whitebox-motion.mp4)](/academy-media/ch8-2-whitebox-motion.mp4)'),
        '第 8 章 8.3 必须提供 8.2 白模视频直接下载入口',
      )
      const ch8Mp4Assets = [
        ['8.2', '/academy-media/ch8-2-whitebox-motion.mp4'],
        ['8.3', '/academy-media/ch8-3-whitebox-to-final.mp4'],
        ['8.5', '/academy-media/ch8-5-previs-whitebox.mp4'],
        ['8.5', '/academy-media/ch8-5-previs-to-final.mp4'],
      ]
      for (const [secKey, vidUrl] of ch8Mp4Assets) {
        const sec = ch8Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 8 章必须包含二级小节 ${secKey}`)
        assert.ok(
          extractRichMediaFromMarkdown(sec).videos.some((v) => v.url === vidUrl),
          `第 8 章小节 ${secKey} 必须嵌入 ${vidUrl}`,
        )
        const absMp4 = path.join(publicDir, vidUrl.replace(/^\/+/, ''))
        assert.ok(fs.existsSync(absMp4), `磁盘必须存在 ${absMp4}`)
        const st = fs.statSync(absMp4)
        assert.ok(
          st.size >= 300 * 1024 && st.size <= 2.5 * 1024 * 1024,
          `${vidUrl} 体积应为 300KB–2.5MB，实际 ${st.size} bytes`,
        )
      }
      assert.ok(ch8Parts.find((p) => /^##\s+8\.1\b/.test(p)).includes('expert-blender'), '第 8 章 8.1 必须包含 expert-blender 提示词示范')
      assert.ok(ch8Parts.find((p) => /^##\s+8\.4\b/.test(p)).includes('深度捕捉'), '第 8 章 8.4 必须包含第 6 章深度捕捉 vs 第 8 章 Blender 白模选型对照')

      // 第 9 章（Bots 协作编排）与第 10 章（多渠道模型与积分省钱）专项断言：0 音频 + 真实实拍图
      const ch9 = defaultChapters.find((c) => c.id === 'ch-09-bots-orchestration')
      assert.ok(ch9, '必须存在第 9 章 ch-09-bots-orchestration')
      assert.equal(ch9.sortOrder, 9)
      assert.equal(extractRichMediaFromMarkdown(ch9.contentMd).audios.length, 0, '第 9 章必须严格 0 音频')
      for (const imgUrl of ['/academy-media/ch9-1-bots-group.png', '/academy-media/ch9-2-bots-roster.png']) {
        assert.ok(ch9.contentMd.includes(imgUrl), `第 9 章必须嵌入 ${imgUrl}`)
        const st = fs.statSync(path.join(publicDir, imgUrl.replace(/^\/+/, '')))
        assert.ok(st.size >= 100 * 1024 && st.size <= 5 * 1024 * 1024, `${imgUrl} 必须压缩至 100–250KB，实际 ${st.size} bytes`)
      }

      const ch10 = defaultChapters.find((c) => c.id === 'ch-10-models-pricing')
      assert.ok(ch10, '必须存在第 10 章 ch-10-models-pricing')
      assert.equal(ch10.sortOrder, 10)
      assert.equal(extractRichMediaFromMarkdown(ch10.contentMd).audios.length, 0, '第 10 章必须严格 0 音频')
      for (const imgUrl of ['/academy-media/ch10-1-model-pricing.png', '/academy-media/ch10-2-billing-ledger.png']) {
        assert.ok(ch10.contentMd.includes(imgUrl), `第 10 章必须嵌入 ${imgUrl}`)
        const st = fs.statSync(path.join(publicDir, imgUrl.replace(/^\/+/, '')))
        assert.ok(st.size >= 100 * 1024 && st.size <= 5 * 1024 * 1024, `${imgUrl} 必须压缩至 100–250KB，实际 ${st.size} bytes`)
      }

      // 第 11 章（内置专家、技能与工具实战）专项断言：0 音频 + 5 份 ch11-* 真实素材 + 12 技能全覆盖
      const ch11 = defaultChapters.find((c) => c.id === 'ch-11-experts-skills-tools')
      assert.ok(ch11, '必须存在第 11 章 ch-11-experts-skills-tools')
      assert.equal(ch11.sortOrder, 11)
      assert.equal(extractRichMediaFromMarkdown(ch11.contentMd).audios.length, 0, '第 11 章必须严格 0 音频')
      assert.ok(!/\[audio:|\.mp3\b/i.test(ch11.contentMd), '第 11 章不得包含任何 [audio:...] 或 .mp3 引用')
      const ch11Parts = ch11.contentMd.split(/(?=^##\s+)/m)
      for (const [secKey, imgUrl, minKb] of [
        ['11.1', '/academy-media/ch11-1-builtin-experts.png', 90],
        ['11.2', '/academy-media/ch11-2-skills-catalog.png', 90],
        ['11.2', '/academy-media/ch11-2-skill-ref.png', 90],
        ['11.3', '/academy-media/ch11-3-skill-case.png', 90],
        ['11.3', '/academy-media/ch11-3-ref-frame.png', 90],
        ['11.4', '/academy-media/ch11-4-builtin-tools.png', 90],
        ['11.4', '/academy-media/ch11-4-tool-canvas-shots.png', 90],
        ['11.4', '/academy-media/ch11-4-tool-assets-gen.png', 90],
        ['11.4', '/academy-media/ch11-4-tool-orch-artifacts.png', 90],
        ['11.4', '/academy-media/ch11-4-tool-memory-kb.png', 35],
        ['11.4', '/academy-media/ch11-4-tool-ref.png', 90],
      ]) {
        const sec = ch11Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 11 章必须包含二级小节 ${secKey}`)
        assert.ok(
          extractRichMediaFromMarkdown(sec).images.some((i) => i.url === imgUrl),
          `第 11 章小节 ${secKey} 必须嵌入 ${imgUrl}`,
        )
        const absPng = path.join(publicDir, imgUrl.replace(/^\/+/, ''))
        assert.ok(fs.existsSync(absPng), `磁盘必须存在 ${absPng}`)
        const st = fs.statSync(absPng)
        assert.ok(st.size >= minKb * 1024 && st.size <= 5 * 1024 * 1024, `${imgUrl} 必须压缩至 ${minKb}–260KB，实际 ${st.size} bytes`)
      }
      for (const [secKey, vidUrl] of [
        ['11.2', '/academy-media/ch11-2-skills-overview.mp4'],
        ['11.3', '/academy-media/ch11-3-skill-video.mp4'],
        ['11.4', '/academy-media/ch11-4-tools-demo.mp4'],
      ]) {
        const sec = ch11Parts.find((p) => new RegExp(`^##\\s+${secKey.replace('.', '\\.')}\\b`).test(p))
        assert.ok(sec, `第 11 章必须包含小节 ${secKey}`)
        assert.ok(
          extractRichMediaFromMarkdown(sec).videos.some((v) => v.url === vidUrl),
          `第 11 章小节 ${secKey} 必须以 [video:...] 嵌入 ${vidUrl}`,
        )
        const absMp4 = path.join(publicDir, vidUrl.replace(/^\/+/, ''))
        assert.ok(fs.existsSync(absMp4), `磁盘必须存在 ${absMp4}`)
        const st = fs.statSync(absMp4)
        assert.ok(st.size >= 300 * 1024 && st.size <= 2.5 * 1024 * 1024, `${vidUrl} 体积应为 300KB–2.5MB，实际 ${st.size}`)
      }
      for (const skillId of [
        'addictive-story-hooks',
        'blender-modeling',
        'hell-grind-ai-cinema-suite',
        'manim-video',
        'orchestration',
        'scenario-blender-blockout',
        'scenario-blender-previs-storyboard',
        'sculta',
        'seedance-prompt-expert',
        'shot-by-shot-visualization',
        'video-superres-realesrgan',
        'whitebox-to-video-pipeline',
      ]) {
        assert.ok(ch11.contentMd.includes(skillId), `第 11 章必须详解内置技能：${skillId}`)
      }
      assert.ok(ch11.contentMd.includes('expert-omni') && ch11.contentMd.includes('expert-blender'), '第 11 章必须详解 expert-omni 与 expert-blender')

      assert.ok(totalImages >= 40, `11 大章节图片内嵌总数应 >= 40，实际 ${totalImages}`)
      assert.equal(totalAudios, 9, `全学院仅第 2 章保留音频（9 条：配音 4 条 + BGM/环境音/SFX 4 条 + 2.6 人声主题曲 1 条），其余 1/3/4/5/6/7/8/9/10/11 章严格为 0，实际总数 ${totalAudios}`)
      assert.ok(totalVideos >= 20, `11 大章节视频内嵌总数应 >= 20，实际 ${totalVideos}`)
      assert.ok(totalCodeBlocks >= 41, `11 大章节 Prompt 代码块总数应 >= 41，实际 ${totalCodeBlocks}`)

      const requiredFiles = [
        '/academy-media/ch1-assets-consistency.png',
        '/academy-media/ch1-1-char-turnaround.png',
        '/academy-media/ch1-1-makeup-ui.png',
        '/academy-media/ch1-1-makeup-before-after.png',
        '/academy-media/ch1-2-scene-assets.png',
        '/academy-media/ch1-2-scene-panorama.png',
        '/academy-media/ch1-2-scene-refine-ui.png',
        '/academy-media/ch1-3-prop-assets.png',
        '/academy-media/ch1-3-prop-turnaround.png',
        '/academy-media/ch1-3-prop-refine-ui.png',
        '/academy-media/ch1-5-art-style.png',
        '/academy-media/ch1-6-lighting-tone.png',
        '/academy-media/ch1-7-costume-state.png',
        '/academy-media/ch1-8-axis-scale.png',
        '/academy-media/ch2-voice-timeline.png',
        '/academy-media/ch2-1-voice-library.png',
        '/academy-media/ch2-2-emotion-voice.png',
        '/academy-media/ch2-3-subtitle-timeline.png',
        '/academy-media/ch2-4-music-studio-bgm.png',
        '/academy-media/ch2-5-music-studio-sfx.png',
        '/academy-media/ch2-6-music-studio-lyrics.png',
        '/academy-media/ch2-pos.mp3',
        '/academy-media/ch2-neg.mp3',
        '/academy-media/ch2-4-bgm-suspense.mp3',
        '/academy-media/ch2-4-bgm-chase.mp3',
        '/academy-media/ch2-5-ambience-rain-cafe.mp3',
        '/academy-media/ch2-5-sfx-sprint-energy.mp3',
        '/academy-media/ch2-6-theme-song-vocal.mp3',
        '/academy-media/ch2-3-lipsync.mp4',
        '/academy-media/ch3-1-canvas-t2i.png',
        '/academy-media/ch3-2-canvas-t2v.png',
        '/academy-media/ch3-3-canvas-i2v.png',
        '/academy-media/ch3-4-canvas-multimodal.png',
        '/academy-media/ch3-5-grid-workbench.png',
        '/academy-media/ch3-5-grid-reslice.png',
        '/academy-media/ch3-5-grid-full-2x2.png',
        '/academy-media/ch3-5-grid-slice-01.png',
        '/academy-media/ch3-5-grid-slice-02.png',
        '/academy-media/ch3-5-grid-slice-03.png',
        '/academy-media/ch3-5-grid-slice-04.png',
        '/academy-media/ch3-1-t2i.mp4',
        '/academy-media/ch3-2-t2v.mp4',
        '/academy-media/ch3-3-i2v.mp4',
        '/academy-media/ch3-4-multimodal.mp4',
        '/academy-media/ch3-5-grid-demo.mp4',
        '/academy-media/ch3-5-shot-01.mp4',
        '/academy-media/ch3-5-shot-02.mp4',
        '/academy-media/ch3-5-shot-03.mp4',
        '/academy-media/ch3-5-shot-04.mp4',
        ...EXPECTED_CH4_ALL_IMAGES,
        ...EXPECTED_CH4_ALL_VIDEOS,
        '/academy-media/ch5-1-creative-studio.png',
        '/academy-media/ch5-2-funny-dialogue.png',
        '/academy-media/ch5-3-project-overview.png',
        '/academy-media/ch5-4-kb-script-upload.png',
        '/academy-media/ch5-4-kb-bot-retrieve.png',
        '/academy-media/ch6-1-video-import.png',
        '/academy-media/ch6-depth-capture.png',
        '/academy-media/ch6-3-swordsman-turnaround.png',
        '/academy-media/ch6-3-corridor-scene.png',
        '/academy-media/ch6-3-ref-first.png',
        '/academy-media/ch6-3-ref-last.png',
        '/academy-media/ch6-origin.mp4',
        '/academy-media/ch6-depth.mp4',
        '/academy-media/ch6-3-driven-result.mp4',
        '/academy-media/ch7-1-studio3d-assets.png',
        '/academy-media/ch7-1-sculta-3d.png',
        '/academy-media/ch7-studio3d.png',
        '/academy-media/ch7-3-studio3d-camera.png',
        '/academy-media/ch7-3-viewport-ref.png',
        '/academy-media/ch7-3-interior-ref-video.mp4',
        '/academy-media/ch8-1-blender-blockout.png',
        '/academy-media/ch8-2-blender-camera-rig.png',
        '/academy-media/ch8-2-whitebox-motion.mp4',
        '/academy-media/ch8-3-canvas-ref-setup.png',
        '/academy-media/ch8-3-ref-first.png',
        '/academy-media/ch8-3-ref-last.png',
        '/academy-media/ch8-3-whitebox-to-final.mp4',
        '/academy-media/ch8-4-whitebox-pitfall.png',
        '/academy-media/ch8-5-inspector-previs.png',
        '/academy-media/ch8-5-animatic-modal.png',
        '/academy-media/ch8-5-previs-whitebox.mp4',
        '/academy-media/ch8-5-ref-first.png',
        '/academy-media/ch8-5-ref-last.png',
        '/academy-media/ch8-5-previs-to-final.mp4',
        '/academy-media/ch11-2-skill-ref.png',
        '/academy-media/ch11-3-ref-frame.png',
        '/academy-media/ch11-4-tool-ref.png',
        '/academy-media/ch8-5-animatic-modal.png',
        '/academy-media/ch8-5-previs-to-final.mp4',
        '/academy-media/ch9-1-bots-group.png',
        '/academy-media/ch9-2-bots-roster.png',
        '/academy-media/ch10-1-model-pricing.png',
        '/academy-media/ch10-2-billing-ledger.png',
        '/academy-media/ch11-1-builtin-experts.png',
        '/academy-media/ch11-2-skills-catalog.png',
        '/academy-media/ch11-2-skills-overview.mp4',
        '/academy-media/ch11-3-skill-case.png',
        '/academy-media/ch11-3-skill-video.mp4',
        '/academy-media/ch11-4-builtin-tools.png',
        '/academy-media/ch11-4-tool-canvas-shots.png',
        '/academy-media/ch11-4-tool-assets-gen.png',
        '/academy-media/ch11-4-tool-orch-artifacts.png',
        '/academy-media/ch11-4-tool-memory-kb.png',
        '/academy-media/ch11-4-tools-demo.mp4',
      ]
      for (const reqUrl of requiredFiles) {
        assert.ok(referencedUrls.has(reqUrl), `必须有章节 content_md 引用核心媒体文件：${reqUrl}`)
      }
    })

    // 9.5 全部 46 个标准 ## <n>.<m> 小节（1.1–11.4，含 3.5 与 8.5）内嵌媒体与实战案例 46/46 全覆盖 & 规范化工具校验
    await test('全部 50 个标准 ## <n>.<m> 二级小节（1.1–11.4）均内嵌媒体与实战案例 50/50 全覆盖', async () => {
      // 保留纯函数规范化透传 sectionKey / section_key 兼容性断言
      assert.equal(normalizeSectionKey({ sectionKey: ' 1.1 ' }), '1.1')
      assert.equal(normalizeSectionKey({ section_key: '2.3' }), '2.3')
      const normMedia = normalizeMediaList([
        { id: 'nm-1', section_key: '3.2', type: 'video', url: '/academy-media/ch6-origin.mp4', title: '测试视频', caption: '说明' },
      ])
      assert.equal(normMedia[0].sectionKey, '3.2')
      assert.equal('section_key' in normMedia[0], false)
      const normCases = normalizeCaseList([
        { id: 'nc-1', section_key: '4.4', title: '测试案例', summary: '简介', video_url: '/academy-media/ch6-origin.mp4', prompt: '词', ref_images: ['/academy-media/ch4-camera-lens.png'], ref_audio_url: '/academy-media/ch2-pos.mp3' },
      ])
      assert.equal(normCases[0].sectionKey, '4.4')
      assert.equal(normCases[0].description, '简介')
      assert.equal('section_key' in normCases[0], false)

      const allCoveredMediaKeys = new Set()
      const allCoveredCaseKeys = new Set()
      let totalExpectedKeys = 0

      for (const ch of defaultChapters) {
        const expectedKeys = EXPECTED_CHAPTER_SECTION_KEYS[ch.id]
        assert.ok(Array.isArray(expectedKeys) && expectedKeys.length >= 3, `${ch.id} 必须配置预期 sectionKey`)
        totalExpectedKeys += expectedKeys.length

        // 按 ## 二级标题切分章节正文，逐小节校验内嵌媒体与 ### 实战案例
        const parts = ch.contentMd.split(/(?=^##\s+)/m)
        const secMap = new Map()
        for (const p of parts) {
          const m = p.match(/^##\s+(\d+\.\d+)\b/)
          if (m) secMap.set(m[1], p)
        }

        for (const sk of expectedKeys) {
          const secMd = secMap.get(sk)
          assert.ok(secMd, `${ch.id} 缺少标准二级小节 ${sk}`)
          const { images, audios, videos } = extractRichMediaFromMarkdown(secMd)
          assert.ok(
            images.length + audios.length + videos.length >= 1,
            `${ch.id} 小节 ${sk} 必须内嵌至少 1 个 /academy-media/* 媒体`,
          )
          allCoveredMediaKeys.add(sk)

          assert.ok(/^###\s+实战案例：/m.test(secMd), `${ch.id} 小节 ${sk} 必须内嵌「### 实战案例：」`)
          assert.ok(/```text\n[\s\S]+?\n```/.test(secMd), `${ch.id} 小节 ${sk} 实战案例必须包含 Prompt 代码块`)
          allCoveredCaseKeys.add(sk)
        }
      }

      assert.equal(totalExpectedKeys, 50, '11 章合计必须精确包含 50 个二级小节（1.1–11.4，含 1.9、2.4–2.6、3.5、6.4 与 8.5）')
      assert.equal(allCoveredMediaKeys.size, 50, '50 个小节必须 50/50 全部内嵌媒体')
      assert.equal(allCoveredCaseKeys.size, 50, '50 个小节必须 50/50 全部内嵌实战案例')
    })

    // 10. 存量 v2 默认章节（已含 ## <n>.1 但媒体为空占位）幂等升级为单源 Markdown + 管理员手改媒体受保护
    await test('存量 v2 空媒体占位默认章节可幂等升级为单源 Markdown 并清空旧 JSON，管理员手改媒体绝不被覆盖', async () => {
      const v2DbPath = path.join(tmpDir, 'v2-placeholder', 'billing.sqlite')
      const v2Db = openBillingDbFile(v2DbPath)
      const tsOld = '2026-12-01T00:00:00.000Z'
      const tsAdmin = '2026-12-10T10:00:00.000Z'

      v2Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, '', 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          tsOld,
          tsOld,
        )

      const insertV2 = v2Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )

      const customAdminMedia = JSON.stringify([{ id: 'custom-1', type: 'image', title: '管理员自定义示范图', url: '/generated/admin-custom.png' }])
      const customAdminGood = JSON.stringify({ title: '管理员自定义正例', mediaType: 'image', mediaUrl: '' })

      const legacySevenChapters = DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)
      for (const ch of legacySevenChapters) {
        const legacyV2Md = LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD[ch.id]
        const v5Snap = LEGACY_V5_DEFAULT_SNAPSHOTS[ch.id]
        if (ch.id === 'ch-02-dialogue-audio') {
          // 管理员已上传自定义媒体 URL -> 必须严格保留
          insertV2.run(
            ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, legacyV2Md, v5Snap.prompt_text,
            customAdminMedia, customAdminMedia, '{}', '{}', '[]', '[]', '[]', tsOld, tsAdmin,
          )
        } else if (ch.id === 'ch-05-scriptwriting') {
          // 管理员改写了正例标题（即使未填 URL）-> 必须严格保留
          insertV2.run(
            ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, legacyV2Md, v5Snap.prompt_text,
            '[]', '[]', customAdminGood, '{}', `[${customAdminGood}]`, '[]', '[]', tsOld, tsAdmin,
          )
        } else {
          // 典型 v2 默认空占位行（含空 url: '' / mediaUrl: '' / videoUrl: ''）
          const placeholderMedia = JSON.stringify([{ id: 'ph-1', type: 'image', title: v5Snap.showcase_media[0].title, url: '' }])
          const placeholderGood = JSON.stringify({ title: v5Snap.positive_examples[0].title, mediaType: 'image', mediaUrl: '' })
          const placeholderBad = JSON.stringify({ title: v5Snap.negative_examples[0].title, mediaType: 'image', mediaUrl: '' })
          const placeholderCases = JSON.stringify([{ id: 'ph-c', title: v5Snap.cases[0].title, videoUrl: '', refImages: [], refAudioUrl: '' }])
          insertV2.run(
            ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, legacyV2Md, v5Snap.prompt_text,
            placeholderMedia, placeholderMedia, placeholderGood, placeholderBad,
            `[${placeholderGood}]`, `[${placeholderBad}]`, placeholderCases, tsOld, tsOld,
          )
        }
      }

      const first = upgradeLegacyDefaultChapters(v2Db)
      assert.equal(first.upgradedCount, 5, '5 个未编辑空占位默认章节应被自动升级为单源 Markdown')
      assert.ok(!first.upgradedIds.includes('ch-02-dialogue-audio'), '管理员手改媒体 URL 的第 2 章不得被覆盖')
      assert.ok(!first.upgradedIds.includes('ch-05-scriptwriting'), '管理员手改正例标题的第 5 章不得被覆盖')

      const courseAfter = v2Db.prepare('SELECT cover_url FROM academy_courses WHERE id = ?').get(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(courseAfter.cover_url, DEFAULT_ACADEMY_COURSE.cover_url, '空课程封面应幂等补齐')

      const ch2Row = v2Db.prepare('SELECT showcase_media_json, content_md, updated_at FROM academy_chapters WHERE id = ?').get('ch-02-dialogue-audio')
      assert.equal(ch2Row.showcase_media_json, customAdminMedia)
      assert.equal(ch2Row.content_md, LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-02-dialogue-audio'])
      assert.equal(ch2Row.updated_at, tsAdmin)

      const ch5Row = v2Db.prepare('SELECT good_example_json, content_md, updated_at FROM academy_chapters WHERE id = ?').get('ch-05-scriptwriting')
      assert.equal(ch5Row.good_example_json, customAdminGood)
      assert.equal(ch5Row.content_md, LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-05-scriptwriting'])
      assert.equal(ch5Row.updated_at, tsAdmin)

      const ch6Row = v2Db
        .prepare(
          `SELECT content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                  good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
           FROM academy_chapters WHERE id = ?`,
        )
        .get('ch-06-depth-motion-ref')
      assert.ok(ch6Row.content_md.includes('[video:') && ch6Row.content_md.includes('/academy-media/ch6-origin.mp4'))
      assert.ok(ch6Row.content_md.includes('/academy-media/ch6-depth.mp4'))
      assert.ok(!ch6Row.content_md.includes('## 标准提示词示范'))
      assert.ok(!ch6Row.content_md.includes('## 正例 vs 反例对比'))
      assertClearedLegacyDbRow(ch6Row, 'v2 升级后 ch-06')

      // 二次升级严格幂等
      const second = upgradeLegacyDefaultChapters(v2Db)
      assert.equal(second.upgradedCount, 0)
      assert.deepEqual(second.upgradedIds, [])
    })

    // 10.5 存量 v3（有真实 /academy-media/* 但无 sectionKey 的旧版）幂等升级为单源 Markdown + 管理员手改保护
    await test('存量 v3 无 sectionKey 默认章节可幂等升级为单源 Markdown 并清空旧 JSON，管理员手改内容严格受保护', async () => {
      const v3DbPath = path.join(tmpDir, 'v3-no-section-key', 'billing.sqlite')
      const v3Db = openBillingDbFile(v3DbPath)
      const tsOld = '2026-12-20T00:00:00.000Z'
      const tsAutoUpgraded = '2026-12-24T12:00:00.000Z'
      const tsAdmin = '2026-12-25T09:00:00.000Z'

      v3Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsAutoUpgraded,
        )

      const v3SeedMedia = {
        'ch-01-visual-consistency': [
          { id: 'm-01-1', type: 'image', title: '素材库角色与三视图一致性管理界面', url: '/academy-media/ch1-assets-consistency.png', caption: 'c1' },
          { id: 'm-01-2', type: 'audio', title: '角色绑定音色参考样本（稳定干声示范）', url: '/academy-media/ch2-pos.mp3', caption: 'c2' },
        ],
        'ch-02-dialogue-audio': [
          { id: 'm-02-0', type: 'image', title: '项目音色库与角色音色绑定管理界面', url: '/academy-media/ch2-voice-timeline.png', caption: 'c' },
          { id: 'm-02-1', type: 'audio', title: '正例示范：同一角色稳定音色连续台词', url: '/academy-media/ch2-pos.mp3', caption: 'c' },
          { id: 'm-02-2', type: 'audio', title: '反例对比：未绑音色导致的声线拼接漂移', url: '/academy-media/ch2-neg.mp3', caption: 'c' },
        ],
        'ch-03-video-pipeline': [
          { id: 'm-03-1', type: 'image', title: '分镜画布四槽位出片与多模态参考控制面板', url: '/academy-media/ch3-video-gen.png', caption: 'c' },
          { id: 'm-03-2', type: 'video', title: '多模态参考出片动态示范（雨夜廊道跟拍）', url: '/academy-media/ch6-origin.mp4', caption: 'c' },
        ],
        'ch-04-director-camera': [
          { id: 'm-04-1', type: 'image', title: '提示词透视（Prompt Lens）运镜与景别样例画廊', url: '/academy-media/ch4-camera-lens.png', caption: 'c' },
          { id: 'm-04-2', type: 'video', title: '推轨与纵深廊道运镜动态示范', url: '/academy-media/ch6-origin.mp4', caption: 'c' },
        ],
        'ch-05-scriptwriting': [
          { id: 'm-05-1', type: 'image', title: '剧本拆解与多智能体（Bot 协作）编排工作台', url: '/academy-media/ch5-script-bots.png', caption: 'c' },
        ],
        'ch-06-depth-motion-ref': [
          { id: 'm-06-0', type: 'image', title: '素材库「深度捕捉」Depth Anything V2 双屏对比面板', url: '/academy-media/ch6-depth-capture.png', caption: 'c' },
          { id: 'm-06-1', type: 'video', title: '步骤 1：动态动作参考原视频（3.5 秒）', url: '/academy-media/ch6-origin.mp4', caption: 'c' },
          { id: 'm-06-2', type: 'video', title: '步骤 2：Depth Anything V2 真实推理生成的深度动作参考视频', url: '/academy-media/ch6-depth.mp4', caption: 'c' },
        ],
        'ch-07-scene-3d-director': [
          { id: 'm-07-1', type: 'image', title: '场景三维（Studio3D）导演舞台：GLB 模型布局与机位编排', url: '/academy-media/ch7-studio3d.png', caption: 'c' },
          { id: 'm-07-2', type: 'video', title: '基于空间纵深层次驱动的多机位透视参考示范', url: '/academy-media/ch6-depth.mp4', caption: 'c' },
        ],
      }

      const v3SeedCases = {
        'ch-01-visual-consistency': [{
          id: 'case-01-1',
          title: '实战案例：雨夜侦探事务所三镜连贯出片',
          videoUrl: '/academy-media/ch1-assets-consistency.png',
          prompt: '参考图1角色四视图、图2侦探事务所全景图、图3古铜怀表三视图，中近景推进，银灰短发女侦探站在红木桌旁抬手打开掌心古铜怀表，左侧百叶窗冷蓝雨夜光映在风衣肩头，神情笃定低声说出线索，电影质感',
          refImages: ['/academy-media/ch1-assets-consistency.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
        'ch-02-dialogue-audio': [{
          id: 'case-02-1',
          title: '实战案例：侦探与助手雨夜交锋双镜对白',
          videoUrl: '/academy-media/ch2-voice-timeline.png',
          prompt: '镜1（5秒，绑定女侦探音色）：中近景，女侦探推开档案夹平静说道：“线索指向码头三号仓。”；镜2（5秒，绑定男助手音色）：反打近景，男助手挠头苦笑回道：“我就知道今晚又睡不成了。”',
          refImages: ['/academy-media/ch2-voice-timeline.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
        'ch-03-video-pipeline': [{
          id: 'case-03-1',
          title: '实战案例：从文生图定妆到多模态成片的完整流水线',
          videoUrl: '/academy-media/ch6-origin.mp4',
          prompt: '参考图1角色设定与图2雨夜霓虹街景，中景跟拍，银灰短发女侦探撑伞缓步穿行，停步侧眸低语“游戏开始了”，镜头缓推至近景，霓虹倒影随水波晃动，电影级光影',
          refImages: ['/academy-media/ch3-video-gen.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
        'ch-04-director-camera': [{
          id: 'case-04-1',
          title: '实战案例：雨夜拔剑 3 镜导演级组合（全景 → 环绕 → 匹配转场）',
          videoUrl: '/academy-media/ch6-origin.mp4',
          prompt: '低角度中景 90 度缓慢环绕，青衣剑客立于雨夜屋脊，长剑微震震散剑身雨水，慢动作水滴悬浮反射远处灯火，随后镜头推进至剑锋反光处切入室内烛火，电影宽银幕构图',
          refImages: ['/academy-media/ch4-camera-lens.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
        'ch-05-scriptwriting': [{
          id: 'case-05-1',
          title: '实战案例：《仙尊的试用期》第 1 集从剧本到分镜落地',
          videoUrl: '/academy-media/ch5-script-bots.png',
          prompt: '中景，仙尊面无表情单指点向封口机，机器瞬间发出佛光嗡鸣自动封好二十杯奶茶，旁边店长目瞪口呆手中的扫把掉在地上，喜剧夸张光效与清脆音效卡点',
          refImages: ['/academy-media/ch5-script-bots.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
        'ch-06-depth-motion-ref': [{
          id: 'case-06-1',
          title: '实战案例：抖音武术原片 → DKT 下载 → 深度捕捉 → 漫剧主角高燃出片',
          videoUrl: '/academy-media/ch6-depth.mp4',
          prompt: '严格复刻参考深度视频的拔剑转身与收势节奏，主体为图1青衣剑客，场景为图2薄雾晨光竹林，竹叶随剑气飘落，镜头平稳跟随，服饰发丝与人物面容严格忠于图1',
          refImages: ['/academy-media/ch6-depth-capture.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
        'ch-07-scene-3d-director': [{
          id: 'case-07-1',
          title: '实战案例：3D 室内审讯室搭建 → 3 机位站位图 → 连贯谈判成片',
          videoUrl: '/academy-media/ch7-studio3d.png',
          prompt: '严格遵循图1三维过肩机位布局与透视，替换为图2银灰短发女侦探与图3嫌疑人，顶部单一暖白吊灯在桌面投下清晰光圈，背景铁门与单面镜位置严格一致，镜头缓慢推进，映画级暗调悬疑质感',
          refImages: ['/academy-media/ch7-studio3d.png'],
          refAudioUrl: '/academy-media/ch2-pos.mp3',
        }],
      }

      const insertV3 = v3Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )

      // 第 3 章：管理员在 v3 基础上仅改写了一条案例 prompt -> 必须严格受保护
      const adminEditedCh3Cases = JSON.stringify([
        {
          ...v3SeedCases['ch-03-video-pipeline'][0],
          prompt: '管理员自定义改写后的多模态提示词，绝不能被升级脚本覆盖',
        },
      ])
      // 第 6 章：管理员在 v3 基础上新增了一条自定义媒体 -> 必须严格受保护
      const adminEditedCh6Media = JSON.stringify([
        ...v3SeedMedia['ch-06-depth-motion-ref'],
        { id: 'admin-extra', type: 'image', title: '团队自定义动捕规范图', url: '/academy-media/ch6-depth-capture.png' },
      ])

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const legacyV3Md = LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD[ch.id]
        const v5Snap = LEGACY_V5_DEFAULT_SNAPSHOTS[ch.id]
        const mediaJson = ch.id === 'ch-06-depth-motion-ref' ? adminEditedCh6Media : JSON.stringify(v3SeedMedia[ch.id])
        const casesJson = ch.id === 'ch-03-video-pipeline' ? adminEditedCh3Cases : JSON.stringify(v3SeedCases[ch.id])
        const posArr = v5Snap.positive_examples || []
        const negArr = v5Snap.negative_examples || []
        const rowUpdatedAt =
          ch.id === 'ch-03-video-pipeline' || ch.id === 'ch-06-depth-motion-ref' ? tsAdmin : tsAutoUpgraded
        insertV3.run(
          ch.id,
          ch.course_id,
          ch.sort_order,
          ch.title,
          ch.summary,
          legacyV3Md,
          v5Snap.prompt_text,
          mediaJson,
          mediaJson,
          JSON.stringify(posArr[0] || {}),
          JSON.stringify(negArr[0] || {}),
          JSON.stringify(posArr),
          JSON.stringify(negArr),
          casesJson,
          tsOld,
          rowUpdatedAt,
        )
      }

      // 首次升级：未人工修改的 5 章（1, 2, 4, 5, 7）自动升级为单源 Markdown 并清空旧 JSON；管理员手改的 3, 6 严格保留
      const firstV3 = upgradeLegacyDefaultChapters(v3Db)
      assert.equal(firstV3.upgradedCount, 5, '未手改的 5 个 v3 默认章节应自动升级为单源 Markdown')
      assert.deepEqual(
        [...firstV3.upgradedIds].sort(),
        [
          'ch-01-visual-consistency',
          'ch-02-dialogue-audio',
          'ch-04-director-camera',
          'ch-05-scriptwriting',
          'ch-07-scene-3d-director',
        ],
      )

      for (const upId of firstV3.upgradedIds) {
        const row = v3Db
          .prepare(
            `SELECT content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                    good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
             FROM academy_chapters WHERE id = ?`,
          )
          .get(upId)
        assert.deepEqual(extractNumberedH2Headings(row.content_md), EXPECTED_CHAPTER_SUBHEADINGS[upId])
        assert.ok(!row.content_md.includes('## 标准提示词示范'))
        assert.ok(!row.content_md.includes('## 正例 vs 反例对比'))
        assertClearedLegacyDbRow(row, `v3 升级后 ${upId}`)
      }

      // 保护断言：第 3 章案例 prompt 与第 6 章新增媒体 100% 保持原样
      const ch3After = v3Db.prepare('SELECT cases_json, content_md, updated_at FROM academy_chapters WHERE id = ?').get('ch-03-video-pipeline')
      assert.equal(ch3After.cases_json, adminEditedCh3Cases, '管理员在 v3 改写案例 prompt 的第 3 章不得被覆盖')
      assert.equal(ch3After.content_md, LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-03-video-pipeline'])
      assert.equal(ch3After.updated_at, tsAdmin)

      const ch6After = v3Db.prepare('SELECT showcase_media_json, content_md, updated_at FROM academy_chapters WHERE id = ?').get('ch-06-depth-motion-ref')
      assert.equal(ch6After.showcase_media_json, adminEditedCh6Media, '管理员在 v3 新增自定义媒体的第 6 章不得被覆盖')
      assert.equal(ch6After.content_md, LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-06-depth-motion-ref'])
      assert.equal(ch6After.updated_at, tsAdmin)

      // 二次升级严格幂等（0 条更新）
      const snapBefore = v3Db.prepare('SELECT id, content_md, showcase_media_json, cases_json, updated_at FROM academy_chapters ORDER BY sort_order').all()
      const secondV3 = upgradeLegacyDefaultChapters(v3Db)
      assert.equal(secondV3.upgradedCount, 0, 'v3 升级后二次调用必须严格幂等（0 条更新）')
      assert.deepEqual(secondV3.upgradedIds, [])
      const snapAfter = v3Db.prepare('SELECT id, content_md, showcase_media_json, cases_json, updated_at FROM academy_chapters ORDER BY sort_order').all()
      assert.deepEqual(snapAfter, snapBefore)
    })

    // 10.6 存量 v4/v5（含 24 sectionKey 独立 JSON 的上一代默认章节）幂等升级为单源 Markdown + 管理员手改保护
    await test('存量 v4/v5 独立 JSON 默认章节可自动幂等升级为单源 Markdown 并清空旧 JSON，管理员手改正文/提示词/案例严格受保护', async () => {
      const v5DbPath = path.join(tmpDir, 'v5-structured-json', 'billing.sqlite')
      const v5Db = openBillingDbFile(v5DbPath)
      const tsOld = '2026-12-22T00:00:00.000Z'
      const tsPrevUpgrade = '2026-12-25T08:00:00.000Z'
      const tsAdmin = '2026-12-25T11:30:00.000Z'

      v5Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsPrevUpgrade,
        )

      const insertV5 = v5Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )

      const adminEditedCh1Md = `${LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-01-visual-consistency']}\n\n## 1.5 管理员手工追加的内部规范\n- 严禁自动覆盖`
      const adminEditedCh4Prompts = JSON.stringify([
        { id: 'custom-p4', title: '管理员自定义运镜词', prompt: '内部专用自定义运镜模板' },
      ])
      const adminEditedCh7Cases = JSON.stringify([
        {
          ...LEGACY_V5_DEFAULT_SNAPSHOTS['ch-07-scene-3d-director'].cases[0],
          title: '管理员改写的三维片场内部案例',
        },
      ])

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const snap = LEGACY_V5_DEFAULT_SNAPSHOTS[ch.id]
        const legacyTitle = [...(LEGACY_DEFAULT_CHAPTER_TITLES[ch.id] || [])][0]
        const isV4LongTitle = ch.id === 'ch-02-dialogue-audio'
        const contentMd = ch.id === 'ch-01-visual-consistency' ? adminEditedCh1Md : LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD[ch.id]
        const promptsJson = ch.id === 'ch-04-director-camera' ? adminEditedCh4Prompts : JSON.stringify(snap.prompts)
        const casesJson = ch.id === 'ch-07-scene-3d-director' ? adminEditedCh7Cases : JSON.stringify(snap.cases)
        const mediaJson = JSON.stringify(snap.showcase_media)
        const posArr = snap.positive_examples
        const negArr = snap.negative_examples
        const rowUpdated =
          ch.id === 'ch-01-visual-consistency' ||
          ch.id === 'ch-04-director-camera' ||
          ch.id === 'ch-07-scene-3d-director'
            ? tsAdmin
            : tsPrevUpgrade

        insertV5.run(
          ch.id,
          ch.course_id,
          ch.sort_order,
          isV4LongTitle ? legacyTitle : ch.title,
          ch.summary,
          contentMd,
          snap.prompt_text,
          promptsJson,
          mediaJson,
          mediaJson,
          JSON.stringify(posArr[0] || {}),
          JSON.stringify(negArr[0] || {}),
          JSON.stringify(posArr),
          JSON.stringify(negArr),
          casesJson,
          tsOld,
          rowUpdated,
        )
      }

      const firstV5 = upgradeLegacyDefaultChapters(v5Db)
      assert.equal(firstV5.upgradedCount, 4, '未手改的 4 个 v4/v5 章节（2, 3, 5, 6）应自动升级为单源 Markdown')
      assert.deepEqual(
        [...firstV5.upgradedIds].sort(),
        [
          'ch-02-dialogue-audio',
          'ch-03-video-pipeline',
          'ch-05-scriptwriting',
          'ch-06-depth-motion-ref',
        ],
      )

      // 升级后的 4 章均完整迁移为单源 Markdown 并清空全部旧 JSON，且 ch-02 的 v4 旧长标题同步精简
      for (const upId of firstV5.upgradedIds) {
        const row = v5Db
          .prepare(
            `SELECT id, title, content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                    good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
             FROM academy_chapters WHERE id = ?`,
          )
          .get(upId)
        const expectedDef = DEFAULT_ACADEMY_CHAPTERS.find((c) => c.id === upId)
        assert.equal(row.title, expectedDef.title)
        assert.equal(row.content_md, expectedDef.content_md)
        assertClearedLegacyDbRow(row, `v4/v5 升级后 ${upId}`)
      }

      // 管理员手改的 3 章（1 改正文、4 改 prompts、7 改 cases）100% 保持原样
      const ch1After = v5Db.prepare('SELECT content_md, showcase_media_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency')
      assert.equal(ch1After.content_md, adminEditedCh1Md)
      assert.equal(ch1After.showcase_media_json, JSON.stringify(LEGACY_V5_DEFAULT_SNAPSHOTS['ch-01-visual-consistency'].showcase_media))
      assert.equal(ch1After.updated_at, tsAdmin)

      const ch4After = v5Db.prepare('SELECT content_md, prompts_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-04-director-camera')
      assert.equal(ch4After.content_md, LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-04-director-camera'])
      assert.equal(ch4After.prompts_json, adminEditedCh4Prompts)
      assert.equal(ch4After.updated_at, tsAdmin)

      const ch7After = v5Db.prepare('SELECT content_md, cases_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-07-scene-3d-director')
      assert.equal(ch7After.content_md, LEGACY_V2_TO_V5_CHAPTER_CONTENT_MD['ch-07-scene-3d-director'])
      assert.equal(ch7After.cases_json, adminEditedCh7Cases)
      assert.equal(ch7After.updated_at, tsAdmin)

      // 二次升级严格幂等
      const snapBefore = v5Db.prepare('SELECT id, content_md, prompts_json, showcase_media_json, cases_json, updated_at FROM academy_chapters ORDER BY sort_order').all()
      const secondV5 = upgradeLegacyDefaultChapters(v5Db)
      assert.equal(secondV5.upgradedCount, 0, 'v4/v5 升级后二次调用必须严格幂等（0 条更新）')
      assert.deepEqual(secondV5.upgradedIds, [])
      const snapAfter = v5Db.prepare('SELECT id, content_md, prompts_json, showcase_media_json, cases_json, updated_at FROM academy_chapters ORDER BY sort_order').all()
      assert.deepEqual(snapAfter, snapBefore)
    })

    // 10.8 存量旧版长标题与长描述自动幂等升级为精简 7 大章节标题与一句话描述，管理员手改内容严格受保护
    await test('存量旧版 7 大章节长标题/长描述自动幂等精简升级，管理员手改标题或描述绝不被覆盖', async () => {
      const conciseDbPath = path.join(tmpDir, 'v4-concise-titles', 'billing.sqlite')
      const conciseDb = openBillingDbFile(conciseDbPath)
      const tsOld = '2026-12-20T00:00:00.000Z'
      const tsPrevUpgrade = '2026-12-24T18:00:00.000Z'
      const tsAdmin = '2026-12-25T10:00:00.000Z'

      conciseDb
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsPrevUpgrade,
        )

      const insertRow = conciseDb.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )

      const customCh2Title = '2. 运营手改配音专章'
      const customCh2Summary = '管理员手写的一句话简介，绝不能被升级脚本覆盖'
      const customCh5Title = '5. 团队内部爆款剧本手册'

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const legacyTitle = [...(LEGACY_DEFAULT_CHAPTER_TITLES[ch.id] || [])][0]
        const legacySummary = [...(LEGACY_DEFAULT_CHAPTER_SUMMARIES[ch.id] || [])][0]
        assert.ok(legacyTitle && legacySummary, `${ch.id} 必须存在旧版标题与描述定义`)

        const mediaJson = JSON.stringify(ch.showcase_media || [])
        const posArr = ch.positive_examples || []
        const negArr = ch.negative_examples || []
        const titleToSeed =
          ch.id === 'ch-02-dialogue-audio'
            ? customCh2Title
            : ch.id === 'ch-05-scriptwriting'
              ? customCh5Title
              : legacyTitle
        const summaryToSeed = ch.id === 'ch-02-dialogue-audio' ? customCh2Summary : legacySummary
        const rowUpdated = ch.id === 'ch-02-dialogue-audio' || ch.id === 'ch-05-scriptwriting' ? tsAdmin : tsPrevUpgrade

        insertRow.run(
          ch.id,
          ch.course_id,
          ch.sort_order,
          titleToSeed,
          summaryToSeed,
          ch.content_md,
          ch.prompt_text,
          JSON.stringify(ch.prompts || []),
          mediaJson,
          mediaJson,
          JSON.stringify(posArr[0] || {}),
          JSON.stringify(negArr[0] || {}),
          JSON.stringify(posArr),
          JSON.stringify(negArr),
          JSON.stringify(ch.cases || []),
          tsOld,
          rowUpdated,
        )
      }

      const first = upgradeLegacyDefaultChapters(conciseDb)
      assert.equal(first.upgradedCount, 6, '除 ch-02 标题与描述均手改外，其余 6 章应升级（ch-05 仅升级未手改的旧描述）')
      assert.ok(!first.upgradedIds.includes('ch-02-dialogue-audio'), '标题与描述均手改的 ch-02 不得被触碰')

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const row = conciseDb
          .prepare('SELECT title, summary, updated_at FROM academy_chapters WHERE id = ?')
          .get(ch.id)
        if (ch.id === 'ch-02-dialogue-audio') {
          assert.equal(row.title, customCh2Title)
          assert.equal(row.summary, customCh2Summary)
          assert.equal(row.updated_at, tsAdmin)
        } else if (ch.id === 'ch-05-scriptwriting') {
          assert.equal(row.title, customCh5Title, '管理员手改的第 5 章标题必须保留')
          assert.equal(row.summary, ch.summary, '未手改的旧版第 5 章描述应自动精简升级')
        } else {
          assert.equal(row.title, ch.title, `${ch.id} 应自动升级为精简标题`)
          assert.equal(row.summary, ch.summary, `${ch.id} 应自动升级为精简描述`)
        }
      }

      // 幂等验证：再次运行 0 更新
      const snapBefore = conciseDb.prepare('SELECT id, title, summary, updated_at FROM academy_chapters ORDER BY sort_order').all()
      const second = upgradeLegacyDefaultChapters(conciseDb)
      assert.equal(second.upgradedCount, 0, '精简标题与描述二次升级必须严格幂等（0 条更新）')
      assert.deepEqual(second.upgradedIds, [])
      const snapAfter = conciseDb.prepare('SELECT id, title, summary, updated_at FROM academy_chapters ORDER BY sort_order').all()
      assert.deepEqual(snapAfter, snapBefore)
    })

    // 10.9 存量上一代单源第 7 章（v6 旧版默认正文与摘要）自动幂等升级为室内装修实战教程，管理员手改严格受保护
    await test('存量 v6 单源旧版第 7 章自动幂等升级为室内装修教程，管理员手改正文或摘要绝不被覆盖', async () => {
      const v6DbPath = path.join(tmpDir, 'v6-ch7-interior', 'billing.sqlite')
      const v6Db = openBillingDbFile(v6DbPath)
      const tsOld = '2026-12-24T10:00:00.000Z'
      const tsPrevUpgrade = '2026-12-25T15:10:00.000Z'
      const tsAdmin = '2026-12-25T16:30:00.000Z'

      v6Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsPrevUpgrade,
        )

      const insertRow = v6Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const legacyV6Ch7Md = LEGACY_V6_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-07-scene-3d-director']
      assert.ok(legacyV6Ch7Md && legacyV6Ch7Md.includes('## 7.1 自建 3D 素材'), '必须保留 v6 第 7 章正文指纹')

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const isCh7 = ch.id === 'ch-07-scene-3d-director'
        insertRow.run(
          ch.id,
          ch.course_id,
          ch.sort_order,
          ch.title,
          isCh7 ? 'Sculta 3D 素材、场景站位布局与机位参考生成' : ch.summary,
          isCh7 ? legacyV6Ch7Md : ch.content_md,
          tsOld,
          tsPrevUpgrade,
        )
      }

      // 首次升级：仅未手改的 v6 第 7 章被自动升级为室内装修教程
      const first = upgradeLegacyDefaultChapters(v6Db)
      assert.equal(first.upgradedCount, 1, '存量 v6 未编辑第 7 章应精确触发 1 条升级')
      assert.deepEqual(first.upgradedIds, ['ch-07-scene-3d-director'])

      const ch7After = v6Db
        .prepare(
          `SELECT title, summary, content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                  good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
           FROM academy_chapters WHERE id = ?`,
        )
        .get('ch-07-scene-3d-director')
      const defCh7 = DEFAULT_ACADEMY_CHAPTERS.find((c) => c.id === 'ch-07-scene-3d-director')
      assert.equal(ch7After.summary, defCh7.summary)
      assert.equal(ch7After.content_md, defCh7.content_md)
      assert.deepEqual(extractNumberedH2Headings(ch7After.content_md), EXPECTED_CHAPTER_SUBHEADINGS['ch-07-scene-3d-director'])
      assert.ok(ch7After.content_md.includes('/academy-media/ch7-1-studio3d-assets.png'))
      assert.ok(ch7After.content_md.includes('/academy-media/ch7-studio3d.png'))
      assert.ok(ch7After.content_md.includes('/academy-media/ch7-3-studio3d-camera.png'))
      assertClearedLegacyDbRow(ch7After, 'v6 升级后 ch-07')

      // 二次升级严格幂等
      const second = upgradeLegacyDefaultChapters(v6Db)
      assert.equal(second.upgradedCount, 0, 'v6 第 7 章升级后二次调用必须严格幂等（0 条更新）')
      assert.deepEqual(second.upgradedIds, [])

      // 管理员手改场景保护：若管理员在 v6 第 7 章正文或摘要做了手工修改，则绝不可被覆盖
      const v6AdminDbPath = path.join(tmpDir, 'v6-ch7-admin-protected', 'billing.sqlite')
      const v6AdminDb = openBillingDbFile(v6AdminDbPath)
      v6AdminDb
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsAdmin,
        )
      const customSummary = '管理员手改第 7 章自定义室内规范'
      const customMd = `${legacyV6Ch7Md}\n\n## 7.4 管理员自定义室内补充\n- 禁止覆盖`
      v6AdminDb
        .prepare(
          `INSERT INTO academy_chapters
           (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
            media_json, showcase_media_json, good_example_json, bad_example_json,
            positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
           VALUES (?, ?, 7, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
        )
        .run('ch-07-scene-3d-director', DEFAULT_ACADEMY_COURSE_ID, defCh7.title, customSummary, customMd, tsOld, tsAdmin)

      const adminRes = upgradeLegacyDefaultChapters(v6AdminDb)
      assert.equal(adminRes.upgradedCount, 0, '管理员手改过的第 7 章绝对不得被覆盖')
      const adminRow = v6AdminDb
        .prepare('SELECT summary, content_md, updated_at FROM academy_chapters WHERE id = ?')
        .get('ch-07-scene-3d-director')
      assert.equal(adminRow.summary, customSummary)
      assert.equal(adminRow.content_md, customMd)
      assert.equal(adminRow.updated_at, tsAdmin)
    })

    // 10.10 存量 v7 单源 7 章（含旧「标准提示词示范」「正例 vs 反例对比」及旧第 4 章）幂等升级为 v8 + 管理员手改保护
    await test('存量 v7 单源 7 章自动幂等去除标准提示词/正反例区块并回填第 4 章 4 段视频，管理员手改正文严格受保护', async () => {
      const v7DbPath = path.join(tmpDir, 'v7-to-v8-upgrade', 'billing.sqlite')
      const v7Db = openBillingDbFile(v7DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsPrevUpgrade = '2026-12-25T18:05:00.000Z'
      const tsAdmin = '2026-12-26T09:00:00.000Z'

      v7Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsPrevUpgrade,
        )

      const insertV7 = v7Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const adminEditedCh1Md = `${LEGACY_V7_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency']}\n\n## 1.5 管理员手工追加补充\n- 严禁被 v8 升级覆盖`

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const legacyV7Md = LEGACY_V7_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id]
        assert.ok(legacyV7Md && legacyV7Md.includes('## 标准提示词示范'), `${ch.id} 必须保留 v7 单源正文指纹`)
        const isEdited = ch.id === 'ch-01-visual-consistency'
        insertV7.run(
          ch.id,
          ch.course_id,
          ch.sort_order,
          ch.title,
          ch.summary,
          isEdited ? adminEditedCh1Md : legacyV7Md,
          tsOld,
          isEdited ? tsAdmin : tsPrevUpgrade,
        )
      }

      const first = upgradeLegacyDefaultChapters(v7Db)
      assert.equal(first.upgradedCount, 6, '未手改的 6 个 v7 默认章节（2–7）应全部自动幂等升级为 v8')
      assert.ok(!first.upgradedIds.includes('ch-01-visual-consistency'), '管理员手改过的第 1 章绝不可被覆盖')
      assert.ok(first.upgradedIds.includes('ch-04-director-camera'), '未手改的 v7 第 4 章必须自动升级并回填 4 段 ch4-*.mp4')

      // 管理员手改第 1 章保持原样
      const ch1After = v7Db.prepare('SELECT content_md, updated_at FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency')
      assert.equal(ch1After.content_md, adminEditedCh1Md)
      assert.equal(ch1After.updated_at, tsAdmin)

      // 升级后的 6 章全部去除标准提示词示范与正反例区块，且第 4 章含 4 段 ch4-*.mp4
      for (const upId of first.upgradedIds) {
        const row = v7Db
          .prepare(
            `SELECT content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                    good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
             FROM academy_chapters WHERE id = ?`,
          )
          .get(upId)
        assert.ok(!row.content_md.includes('## 标准提示词示范'), `${upId} v8 升级后不得含标准提示词示范`)
        assert.ok(!row.content_md.includes('## 正例 vs 反例对比'), `${upId} v8 升级后不得含正反例对比`)
        assertClearedLegacyDbRow(row, `v7->v8 升级后 ${upId}`)
      }
      const ch3After = v7Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-03-video-pipeline')
      for (const asset of [
        '/academy-media/ch3-1-canvas-t2i.png',
        '/academy-media/ch3-2-canvas-t2v.png',
        '/academy-media/ch3-3-canvas-i2v.png',
        '/academy-media/ch3-4-canvas-multimodal.png',
        '/academy-media/ch3-1-t2i.mp4',
        '/academy-media/ch3-2-t2v.mp4',
        '/academy-media/ch3-3-i2v.mp4',
        '/academy-media/ch3-4-multimodal.mp4',
      ]) {
        assert.ok(ch3After.content_md.includes(asset), `v7 升级后第 3 章必须引用 ${asset}`)
      }
      const ch4After = v7Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-04-director-camera')
      assert.deepEqual(
        extractRichMediaFromMarkdown(ch4After.content_md).images.map((i) => i.url),
        EXPECTED_CH4_ALL_IMAGES,
        'v7 升级后第 4 章应含 4.1–4.4 全套纯净首帧参考图与 4.5 Prompt Lens 实拍图',
      )
      for (const mp4 of EXPECTED_CH4_ALL_VIDEOS) {
        assert.ok(ch4After.content_md.includes(mp4), `v7 升级后第 4 章必须引用 ${mp4}`)
      }

      // 二次升级严格幂等（0 条更新）
      const second = upgradeLegacyDefaultChapters(v7Db)
      assert.equal(second.upgradedCount, 0, 'v7 升级后二次调用必须严格幂等（0 条更新）')
      assert.deepEqual(second.upgradedIds, [])
    })

    // 10.11 存量 v8 单源章节（第 3 章无 ch3-*.mp4/新画布图，第 4 章仍含静态图）自动幂等升级 + 管理员手改保护
    await test('存量 v8 默认第 3 章与第 4 章自动幂等升级（第 3 章回填四图四视频、第 4 章清零静态图），管理员手改严格受保护', async () => {
      const v8DbPath = path.join(tmpDir, 'v8-to-v9-upgrade', 'billing.sqlite')
      const v8Db = openBillingDbFile(v8DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsV8 = '2026-12-26T05:00:00.000Z'
      const tsAdmin = '2026-12-26T05:20:00.000Z'

      v8Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV8,
        )

      const insertV8 = v8Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const legacyV8Ch3 = LEGACY_V8_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-03-video-pipeline']
      const legacyV8Ch4 = LEGACY_V8_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-04-director-camera']
      assert.ok(legacyV8Ch3 && !legacyV8Ch3.includes('/academy-media/ch3-1-t2i.mp4'), '必须保留 v8 第 3 章指纹')
      assert.ok(legacyV8Ch4 && legacyV8Ch4.includes('/academy-media/ch4-camera-lens.png'), '必须保留 v8 第 4 章指纹')

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const md =
          ch.id === 'ch-03-video-pipeline'
            ? legacyV8Ch3
            : ch.id === 'ch-04-director-camera'
              ? legacyV8Ch4
              : ch.content_md
        insertV8.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV8)
      }

      const first = upgradeLegacyDefaultChapters(v8Db)
      assert.equal(first.upgradedCount, 2, '存量 v8 未编辑的第 3 章与第 4 章应精确触发 2 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), ['ch-03-video-pipeline', 'ch-04-director-camera'])

      const ch3Row = v8Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-03-video-pipeline')
      for (const url of [
        '/academy-media/ch3-1-canvas-t2i.png',
        '/academy-media/ch3-2-canvas-t2v.png',
        '/academy-media/ch3-3-canvas-i2v.png',
        '/academy-media/ch3-4-canvas-multimodal.png',
        '/academy-media/ch3-1-t2i.mp4',
        '/academy-media/ch3-2-t2v.mp4',
        '/academy-media/ch3-3-i2v.mp4',
        '/academy-media/ch3-4-multimodal.mp4',
      ]) {
        assert.ok(ch3Row.content_md.includes(url), `v8 升级后第 3 章必须包含 ${url}`)
      }
      const ch4Row = v8Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-04-director-camera')
      assert.deepEqual(
        extractRichMediaFromMarkdown(ch4Row.content_md).images.map((i) => i.url),
        EXPECTED_CH4_ALL_IMAGES,
        'v8 升级后第 4 章应含 4.1–4.4 全套纯净首帧参考图与 4.5 Prompt Lens 实拍图',
      )

      // 二次升级严格幂等
      const second = upgradeLegacyDefaultChapters(v8Db)
      assert.equal(second.upgradedCount, 0, 'v8 升级后二次调用必须严格幂等')

      // 管理员手改保护：手改 v8 第 3 章或第 4 章绝不被覆盖
      const customCh3Md = `${legacyV8Ch3}\n\n## 3.5 管理员手工追加补充\n- 严禁覆盖`
      const customCh4Md = `${legacyV8Ch4}\n\n## 4.5 管理员手工追加运镜规范\n- 严禁覆盖`
      v8Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customCh3Md, tsAdmin, 'ch-03-video-pipeline')
      v8Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customCh4Md, tsAdmin, 'ch-04-director-camera')
      const protectedRes = upgradeLegacyDefaultChapters(v8Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改过的 v8 第 3/4 章绝不可被覆盖')
      assert.equal(v8Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-03-video-pipeline').content_md, customCh3Md)
      assert.equal(v8Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-04-director-camera').content_md, customCh4Md)
    })

    // 10.12 存量 v9 单源章节（第 1/2/5/6 章未补齐 P0 成品图/LipSync/搞笑台词截图/深度驱动成品视频）自动幂等升级为 v10 + 管理员手改保护
    await test('存量 v9 默认第 1/2/5/6 章自动幂等升级为 v10（回填全部 P0 新素材），管理员手改严格受保护', async () => {
      const v9DbPath = path.join(tmpDir, 'v9-to-v10-upgrade', 'billing.sqlite')
      const v9Db = openBillingDbFile(v9DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsV9 = '2026-12-26T05:55:00.000Z'
      const tsAdmin = '2026-12-26T06:10:00.000Z'

      v9Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV9,
        )

      const insertV9 = v9Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v9TargetIds = [
        'ch-01-visual-consistency',
        'ch-02-dialogue-audio',
        'ch-05-scriptwriting',
        'ch-06-depth-motion-ref',
      ]
      for (const id of v9TargetIds) {
        assert.ok(LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id], `必须保留 v9 默认正文指纹：${id}`)
      }

      // 模拟第 5 章被管理员手工编辑过 -> 严禁覆盖；其余 1/2/6 章为未编辑 v9 默认内容 -> 自动升级
      const customCh5Md = `${LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-05-scriptwriting']}\n\n## 5.4 管理员自定义喜剧补充\n- 禁止覆盖`

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const isAdminEdited = ch.id === 'ch-05-scriptwriting'
        const md = isAdminEdited
          ? customCh5Md
          : LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV9.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, isAdminEdited ? tsAdmin : tsV9)
      }

      const first = upgradeLegacyDefaultChapters(v9Db)
      assert.equal(first.upgradedCount, 3, '存量 v9 未手改的第 1/2/6 章应精确触发 3 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), [
        'ch-01-visual-consistency',
        'ch-02-dialogue-audio',
        'ch-06-depth-motion-ref',
      ])

      const ch1Row = v9Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency')
      for (const url of [
        '/academy-media/ch1-1-char-turnaround.png',
        '/academy-media/ch1-2-scene-panorama.png',
        '/academy-media/ch1-3-prop-turnaround.png',
      ]) {
        assert.ok(ch1Row.content_md.includes(url), `v9->v10 升级后第 1 章必须包含 ${url}`)
      }
      const ch2Row = v9Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-02-dialogue-audio')
      assert.ok(ch2Row.content_md.includes('/academy-media/ch2-3-lipsync.mp4'), 'v9->v10 升级后第 2 章必须包含 ch2-3-lipsync.mp4')
      const ch6Row = v9Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-06-depth-motion-ref')
      assert.ok(ch6Row.content_md.includes('/academy-media/ch6-3-driven-result.mp4'), 'v9->v10 升级后第 6 章必须包含 ch6-3-driven-result.mp4')

      // 管理员手改第 5 章严格受保护
      const ch5Row = v9Db.prepare('SELECT content_md, updated_at FROM academy_chapters WHERE id = ?').get('ch-05-scriptwriting')
      assert.equal(ch5Row.content_md, customCh5Md, '管理员手改过的 v9 第 5 章绝不可被覆盖')
      assert.equal(ch5Row.updated_at, tsAdmin)

      // 二次升级严格幂等
      const second = upgradeLegacyDefaultChapters(v9Db)
      assert.equal(second.upgradedCount, 0, 'v9->v10 升级后二次调用必须严格幂等（0 条更新）')

      // 将第 5 章还原为未手改 v9 指纹后，再跑一次升级应精确补齐 ch5-2-funny-dialogue.png
      v9Db
        .prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?')
        .run(LEGACY_V9_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-05-scriptwriting'], tsV9, 'ch-05-scriptwriting')
      const third = upgradeLegacyDefaultChapters(v9Db)
      assert.equal(third.upgradedCount, 1)
      assert.deepEqual(third.upgradedIds, ['ch-05-scriptwriting'])
      assert.ok(
        v9Db
          .prepare('SELECT content_md FROM academy_chapters WHERE id = ?')
          .get('ch-05-scriptwriting')
          .content_md.includes('/academy-media/ch5-2-funny-dialogue.png'),
        '未手改 v9 第 5 章升级后必须包含 ch5-2-funny-dialogue.png',
      )
    })

    // 10.13 存量 v10 单源第 1/5/6/7 章自动幂等升级为 v11（清零 1/5/6/7 全部无关音频引用、第 7 章嵌入 ch7-3-interior-ref-video.mp4）+ 管理员手改保护
    await test('存量 v10 默认第 1/5/6/7 章自动幂等升级为 v11（非第 2 章全清 0 音频 + 第 7 章回填 ch7-3-interior-ref-video.mp4），管理员手改严格受保护', async () => {
      const v10DbPath = path.join(tmpDir, 'v10-to-v11-upgrade', 'billing.sqlite')
      const v10Db = openBillingDbFile(v10DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsV10 = '2026-12-26T06:25:00.000Z'
      const tsAdmin = '2026-12-26T07:00:00.000Z'

      v10Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV10,
        )

      const insertV10 = v10Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v10TargetIds = [
        'ch-01-visual-consistency',
        'ch-05-scriptwriting',
        'ch-06-depth-motion-ref',
        'ch-07-scene-3d-director',
      ]
      for (const id of v10TargetIds) {
        assert.ok(
          LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id] &&
            LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id].includes('/academy-media/ch2-pos.mp3'),
          `必须保留 v10 正文指纹：${id}`,
        )
      }
      assert.ok(
        LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-07-scene-3d-director'].includes('/academy-media/ch6-depth.mp4') &&
          !LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-07-scene-3d-director'].includes('/academy-media/ch7-3-interior-ref-video.mp4'),
        'v10 第 7 章指纹应为替换参考视频前的旧内容',
      )

      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        const md = LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV10.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV10)
      }

      // 首次升级：未手改的 v10 第 1/5/6/7 章精确触发 4 条升级
      const first = upgradeLegacyDefaultChapters(v10Db)
      assert.equal(first.upgradedCount, 4, '存量 v10 未手改第 1/5/6/7 章应精确触发 4 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), [...v10TargetIds].sort())

      // 升级后全 7 章校验：仅第 2 章含音频，第 1/3/4/5/6/7 章严格为 0 音频；第 7 章含 ch7-3-interior-ref-video.mp4
      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const row = v10Db
          .prepare(
            `SELECT content_md, prompt_text, prompts_json, media_json, showcase_media_json,
                    good_example_json, bad_example_json, positive_examples_json, negative_examples_json, cases_json
             FROM academy_chapters WHERE id = ?`,
          )
          .get(ch.id)
        if (ch.id === 'ch-02-dialogue-audio') {
          assert.ok(extractRichMediaFromMarkdown(row.content_md).audios.length >= 1, 'v11 第 2 章必须保留音频引用')
        } else {
          assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, `v10->v11 升级后 ${ch.id} 必须为 0 音频引用`)
          assert.ok(!/\[audio:|\.mp3\b/i.test(row.content_md), `v10->v11 升级后 ${ch.id} 不得残留 [audio:...] 或 .mp3`)
        }
        assertClearedLegacyDbRow(row, `v10->v11 升级后 ${ch.id}`)
      }
      const ch6After = v10Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-06-depth-motion-ref')
      assert.ok(ch6After.content_md.includes('/academy-media/ch6-origin.mp4'))
      assert.ok(ch6After.content_md.includes('/academy-media/ch6-depth.mp4'))
      assert.ok(ch6After.content_md.includes('/academy-media/ch6-3-driven-result.mp4'))

      const ch7After = v10Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-07-scene-3d-director')
      assert.ok(
        ch7After.content_md.includes('[video:室内三维机位参考生成成片示例](/academy-media/ch7-3-interior-ref-video.mp4)'),
        'v10->v11 升级后第 7 章必须嵌入 ch7-3-interior-ref-video.mp4',
      )
      assert.ok(!ch7After.content_md.includes('/academy-media/ch6-depth.mp4'), 'v10->v11 升级后第 7 章不得残留 ch6-depth.mp4')

      // 二次升级严格幂等（0 条更新）
      const second = upgradeLegacyDefaultChapters(v10Db)
      assert.equal(second.upgradedCount, 0, 'v10->v11 升级后二次调用必须严格幂等（0 条更新）')
      assert.deepEqual(second.upgradedIds, [])

      // 管理员手改保护：手改 v10 第 1/5/6/7 章后均绝不被覆盖
      const customSnapshots = new Map()
      for (const id of v10TargetIds) {
        const customMd = `${LEGACY_V10_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id]}\n\n## 管理员自定义补充(${id})\n- 严禁覆盖`
        customSnapshots.set(id, customMd)
        v10Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, id)
      }
      const protectedRes = upgradeLegacyDefaultChapters(v10Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改过的 v10 第 1/5/6/7 章绝不可被覆盖')
      for (const id of v10TargetIds) {
        const protectedRow = v10Db.prepare('SELECT content_md, updated_at FROM academy_chapters WHERE id = ?').get(id)
        assert.equal(protectedRow.content_md, customSnapshots.get(id))
        assert.equal(protectedRow.updated_at, tsAdmin)
      }
    })

    // 10.14 存量 7 章默认主课程（v11 已有 1–7 章、缺少第 8 章）自动幂等补齐第 8 章 + 管理员手改严格受保护
    await test('存量 7 章默认主课程启动/读取自动幂等补齐第 8 章（ch-08-blender-whitebox），管理员手改第 8 章与课程文案严格受保护', async () => {
      const legacy7DbPath = path.join(tmpDir, 'legacy-7-to-8-backfill', 'billing.sqlite')
      const legacy7Db = openBillingDbFile(legacy7DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsV11 = '2026-12-26T07:20:00.000Z'
      const tsAdmin = '2026-12-26T08:00:00.000Z'

      const oldSevenSubtitle = '7 大核心模块：一致性规范、台词音频、多模态视频、导演运镜、剧本打磨、深度捕捉与场景三维'
      const oldSevenDesc =
        '专为 AI 漫剧创作者打造的免费体系化实战课程。涵盖角色/场景/道具/音色四维一致性、台词与字幕时间轴对齐、文生图/图生视频/多模态参考全链路、导演级转场与运镜、喜剧与强钩子剧本创作、DKT/yt-dlp 下载加深度捕捉动作参考、以及场景三维导演台站位出片。完全免费报名，30 天内动手完成平台真实创作并打勾全章节即可自动领取 1 积分奖励。'

      legacy7Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          oldSevenSubtitle,
          oldSevenDesc,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV11,
        )

      const insert7 = legacy7Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )
      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 7)) {
        insert7.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, ch.content_md, tsOld, tsV11)
      }
      assert.equal(
        legacy7Db.prepare('SELECT COUNT(*) AS cnt FROM academy_chapters WHERE course_id = ?').get(DEFAULT_ACADEMY_COURSE_ID).cnt,
        7,
      )

      // 模拟存量库首次升级：自动补齐第 8/9/10/11 章，且前 7 章已是最新无冗余更新
      const first = upgradeLegacyDefaultChapters(legacy7Db)
      assert.equal(first.upgradedCount, 0, '前 7 章已是最新，不应触发旧章覆盖')
      assert.equal(first.insertedCount, 4, '应自动幂等补齐 4 条新增默认章节（8/9/10/11）')
      assert.deepEqual(first.insertedIds, [
        'ch-08-blender-whitebox',
        'ch-09-bots-orchestration',
        'ch-10-models-pricing',
        'ch-11-experts-skills-tools',
      ])

      const allAfter = legacy7Db
        .prepare('SELECT id, sort_order, title, summary, content_md FROM academy_chapters WHERE course_id = ? ORDER BY sort_order ASC')
        .all(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(allAfter.length, 11, '补齐后默认课程应完整包含 11 大章节')
      const ch8Row = allAfter[7]
      assert.equal(ch8Row.id, 'ch-08-blender-whitebox')
      assert.equal(ch8Row.sort_order, 8)
      assert.equal(ch8Row.title, '8. Blender 白模参考视频')
      assert.deepEqual(extractNumberedH2Headings(ch8Row.content_md), EXPECTED_CHAPTER_SUBHEADINGS['ch-08-blender-whitebox'])
      assert.equal(extractRichMediaFromMarkdown(ch8Row.content_md).audios.length, 0)

      // 未手改的旧版 7 模块课程副标题/简介同步幂等升级为 8 模块文案
      const courseAfter = legacy7Db
        .prepare('SELECT subtitle, description FROM academy_courses WHERE id = ?')
        .get(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(courseAfter.subtitle, DEFAULT_ACADEMY_COURSE.subtitle)
      assert.equal(courseAfter.description, DEFAULT_ACADEMY_COURSE.description)

      // 二次升级严格幂等（0 更新、0 插入）
      const snapBefore = legacy7Db
        .prepare('SELECT id, title, summary, content_md, updated_at FROM academy_chapters ORDER BY sort_order')
        .all()
      const second = upgradeLegacyDefaultChapters(legacy7Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)
      assert.deepEqual(second.insertedIds, [])
      const snapAfter = legacy7Db
        .prepare('SELECT id, title, summary, content_md, updated_at FROM academy_chapters ORDER BY sort_order')
        .all()
      assert.deepEqual(snapAfter, snapBefore)

      // 管理员手改第 8 章内容与课程副标题后再次运行 upgradeLegacyDefaultChapters -> 严格受保护不被覆盖
      const customCh8Title = '8. 内部定制 Blender 白模管线'
      const customCh8Md = `${ch8Row.content_md}\n\n## 8.5 管理员自定义补充\n- 严禁覆盖`
      const customSubtitle = '管理员手改课程副标题'
      legacy7Db
        .prepare('UPDATE academy_chapters SET title = ?, content_md = ?, updated_at = ? WHERE id = ?')
        .run(customCh8Title, customCh8Md, tsAdmin, 'ch-08-blender-whitebox')
      legacy7Db
        .prepare('UPDATE academy_courses SET subtitle = ?, updated_at = ? WHERE id = ?')
        .run(customSubtitle, tsAdmin, DEFAULT_ACADEMY_COURSE_ID)

      const third = upgradeLegacyDefaultChapters(legacy7Db)
      assert.equal(third.upgradedCount, 0)
      assert.equal(third.insertedCount, 0)
      const ch8Protected = legacy7Db
        .prepare('SELECT title, content_md, updated_at FROM academy_chapters WHERE id = ?')
        .get('ch-08-blender-whitebox')
      assert.equal(ch8Protected.title, customCh8Title)
      assert.equal(ch8Protected.content_md, customCh8Md)
      assert.equal(ch8Protected.updated_at, tsAdmin)
      const courseProtected = legacy7Db
        .prepare('SELECT subtitle, updated_at FROM academy_courses WHERE id = ?')
        .get(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(courseProtected.subtitle, customSubtitle)
      assert.equal(courseProtected.updated_at, tsAdmin)
    })

    // 10.15 存量 v11 单源第 1 章（仅 1.1–1.4）与第 5 章（含旧图 ch5-script-bots.png / ch3-1-storyboard-hub.png）自动幂等升级为 v12 + 管理员手改保护
    await test('存量 v11 默认第 1 章与第 5 章自动幂等升级（第 1 章扩充 1.5–1.8 与 4 张新图、第 5 章清零无关旧图），管理员手改严格受保护', async () => {
      const v11DbPath = path.join(tmpDir, 'v11-to-v12-upgrade', 'billing.sqlite')
      const v11Db = openBillingDbFile(v11DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsV11 = '2026-12-26T08:00:00.000Z'
      const tsAdmin = '2026-12-26T08:30:00.000Z'

      v11Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV11,
        )

      const insertV11 = v11Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const legacyV11Ch1 = LEGACY_V11_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency']
      const legacyV11Ch5 = LEGACY_V11_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-05-scriptwriting']
      assert.ok(legacyV11Ch1 && !legacyV11Ch1.includes('## 1.5'), '必须保留 v11 第 1 章正文指纹')
      assert.ok(legacyV11Ch5 && legacyV11Ch5.includes('/academy-media/ch5-script-bots.png'), '必须保留 v11 第 5 章正文指纹')

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md =
          ch.id === 'ch-01-visual-consistency'
            ? legacyV11Ch1
            : ch.id === 'ch-05-scriptwriting'
              ? legacyV11Ch5
              : ch.content_md
        insertV11.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV11)
      }

      // 首次升级：未手改的 v11 第 1 章与第 5 章精确触发 2 条升级
      const first = upgradeLegacyDefaultChapters(v11Db)
      assert.equal(first.upgradedCount, 2, '存量 v11 未手改第 1/5 章应精确触发 2 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), ['ch-01-visual-consistency', 'ch-05-scriptwriting'])

      const ch1After = v11Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency')
      assert.deepEqual(extractNumberedH2Headings(ch1After.content_md), EXPECTED_CHAPTER_SUBHEADINGS['ch-01-visual-consistency'])
      for (const url of [
        '/academy-media/ch1-5-art-style.png',
        '/academy-media/ch1-6-lighting-tone.png',
        '/academy-media/ch1-7-costume-state.png',
        '/academy-media/ch1-8-axis-scale.png',
      ]) {
        assert.ok(ch1After.content_md.includes(url), `v11->v12 升级后第 1 章必须包含 ${url}`)
      }
      assert.equal(extractRichMediaFromMarkdown(ch1After.content_md).audios.length, 0, '第 1 章升级后必须 0 音频')

      const ch5After = v11Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-05-scriptwriting')
      assert.deepEqual(
        extractRichMediaFromMarkdown(ch5After.content_md).images.map((i) => i.url),
        [
          '/academy-media/ch5-1-creative-studio.png',
          '/academy-media/ch5-2-funny-dialogue.png',
          '/academy-media/ch5-3-project-overview.png',
          '/academy-media/ch5-4-kb-script-upload.png',
          '/academy-media/ch5-4-kb-bot-retrieve.png',
        ],
        'v11->最新升级后第 5 章必须含 5.1/5.2/5.3/5.4 五张实拍图，清零无关旧图',
      )
      assert.ok(!ch5After.content_md.includes('ch5-script-bots.png'))
      assert.ok(!ch5After.content_md.includes('ch3-1-storyboard-hub.png'))
      assert.equal(extractRichMediaFromMarkdown(ch5After.content_md).audios.length, 0, '第 5 章升级后必须 0 音频')

      // 二次升级严格幂等
      const second = upgradeLegacyDefaultChapters(v11Db)
      assert.equal(second.upgradedCount, 0, 'v11->v12 升级后二次调用必须严格幂等')

      // 管理员手改保护：手改 v11 第 1 章与第 5 章均绝不被覆盖
      const customCh1 = `${legacyV11Ch1}\n\n## 1.5 管理员手工定制视觉规范\n- 严禁覆盖`
      const customCh5 = `${legacyV11Ch5}\n\n## 5.4 管理员手工定制剧本规范\n- 严禁覆盖`
      v11Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customCh1, tsAdmin, 'ch-01-visual-consistency')
      v11Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customCh5, tsAdmin, 'ch-05-scriptwriting')
      const protectedRes = upgradeLegacyDefaultChapters(v11Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改过的 v11 第 1/5 章绝不可被覆盖')
      assert.equal(v11Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency').content_md, customCh1)
      assert.equal(v11Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-05-scriptwriting').content_md, customCh5)
    })

    // 10.16 存量 8 章 v12 默认主课程（含旧第 1/2/4/7 章、缺第 9/10 章）自动幂等升级第 1/2/4/7 章并补齐第 9/10 章 + 管理员手改保护
    await test('存量 8 章 v12 默认主课程自动幂等升级第 1/2/4/7 章并补齐第 9/10 章，管理员手改严格受保护', async () => {
      const v12DbPath = path.join(tmpDir, 'v12-to-v13-upgrade', 'billing.sqlite')
      const v12Db = openBillingDbFile(v12DbPath)
      const tsOld = '2026-12-25T10:00:00.000Z'
      const tsV12 = '2026-12-26T08:30:00.000Z'
      const tsAdmin = '2026-12-26T08:45:00.000Z'

      const oldEightSubtitle =
        '8 大核心模块：一致性规范、台词音频、多模态视频、导演运镜、剧本打磨、深度捕捉、场景三维与 Blender 白模'
      const oldEightDesc =
        '专为 AI 漫剧创作者打造的免费体系化实战课程。涵盖角色/场景/道具/音色四维一致性、台词与字幕时间轴对齐、文生图/图生视频/多模态参考全链路、导演级转场与运镜、喜剧与强钩子剧本创作、DKT/yt-dlp 下载加深度捕捉动作参考、场景三维导演台站位出片、以及 Blender 白模动作与摄像机运镜参考出片。完全免费报名，30 天内动手完成平台真实创作并打勾全章节即可自动领取 1 积分奖励。'

      v12Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          oldEightSubtitle,
          oldEightDesc,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV12,
        )

      const insertV12 = v12Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v12Summaries = {
        'ch-02-dialogue-audio': '角色音色绑定、批量配音与字幕口型同步',
        'ch-04-director-camera': '景别、推拉摇移运镜、导演转场与特效融合',
        'ch-07-scene-3d-director': '室内装修 3D 素材选件、空间布局搭配与多机位出图参考',
      }
      const v12TargetIds = [
        'ch-01-visual-consistency',
        'ch-02-dialogue-audio',
        'ch-04-director-camera',
        'ch-07-scene-3d-director',
      ]
      for (const id of v12TargetIds) {
        assert.ok(LEGACY_V12_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id], `必须保留 v12 默认正文指纹：${id}`)
      }
      assert.ok(
        LEGACY_V12_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency'].includes('拆角色模型'),
        'v12 第 1 章指纹应为清理「拆角色模型」前版本',
      )

      // 模拟管理员手改过 v12 第 2 章正文 -> 严禁覆盖；其余 1/4/7 章为未编辑 v12 默认版 -> 自动升级；同时缺第 9/10 章 -> 自动补齐
      const customCh2Md = `${LEGACY_V12_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-02-dialogue-audio']}\n\n## 2.4 管理员自定义配音补充\n- 严禁覆盖`
      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 8)) {
        const isEdited = ch.id === 'ch-02-dialogue-audio'
        const md = isEdited
          ? customCh2Md
          : LEGACY_V12_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        const sum = v12Summaries[ch.id] || ch.summary
        insertV12.run(ch.id, ch.course_id, ch.sort_order, ch.title, sum, md, tsOld, isEdited ? tsAdmin : tsV12)
      }

      const first = upgradeLegacyDefaultChapters(v12Db)
      assert.deepEqual([...first.insertedIds], ['ch-09-bots-orchestration', 'ch-10-models-pricing', 'ch-11-experts-skills-tools'], '存量 8 章应自动补齐第 9/10/11 章')
      assert.ok(first.upgradedIds.includes('ch-01-visual-consistency'), 'v12 第 1 章应自动升级并清理拆角色模型')
      assert.ok(first.upgradedIds.includes('ch-04-director-camera'), 'v12 第 4 章应自动升级')
      assert.ok(first.upgradedIds.includes('ch-07-scene-3d-director'), 'v12 第 7 章应自动升级并深化 7.1 Sculta')

      // 管理员手改第 2 章正文严格受保护
      const ch2Row = v12Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-02-dialogue-audio')
      assert.equal(ch2Row.content_md, customCh2Md, '管理员手改过的 v12 第 2 章正文绝不可被覆盖')

      // 验证升级后的第 1/4/7 章与补齐后的第 9/10/11 章
      const allRows = v12Db
        .prepare('SELECT id, sort_order, content_md FROM academy_chapters WHERE course_id = ? ORDER BY sort_order ASC')
        .all(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(allRows.length, 11, '存量 8 章升级后应完整包含 11 大章节')
      assert.ok(!allRows[0].content_md.includes('拆角色模型'), '第 1 章升级后不得残留拆角色模型')
      assert.ok(!allRows[3].content_md.includes('## 4.5 Prompt Lens 视频反推拆解'), '第 4 章升级后不应再含已下线的 4.5 Prompt Lens')
      assert.ok(allRows[6].content_md.includes('/academy-media/ch7-1-sculta-3d.png'), '第 7 章升级后应含 Sculta 实拍图')
      assert.equal(allRows[8].id, 'ch-09-bots-orchestration')
      assert.equal(allRows[9].id, 'ch-10-models-pricing')
      assert.equal(allRows[10].id, 'ch-11-experts-skills-tools')
      assert.equal(extractRichMediaFromMarkdown(allRows[8].content_md).audios.length, 0)
      assert.equal(extractRichMediaFromMarkdown(allRows[9].content_md).audios.length, 0)
      assert.equal(extractRichMediaFromMarkdown(allRows[10].content_md).audios.length, 0)

      // 课程副标题/简介同步幂等升级为 10 模块文案
      const cRow = v12Db.prepare('SELECT subtitle, description FROM academy_courses WHERE id = ?').get(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(cRow.subtitle, DEFAULT_ACADEMY_COURSE.subtitle)
      assert.equal(cRow.description, DEFAULT_ACADEMY_COURSE.description)

      // 还原第 2 章为未手改 v12 默认版再升级，应精确升级第 2 章为新版配音与字幕
      v12Db
        .prepare('UPDATE academy_chapters SET summary = ?, content_md = ?, updated_at = ? WHERE id = ?')
        .run(
          v12Summaries['ch-02-dialogue-audio'],
          LEGACY_V12_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-02-dialogue-audio'],
          tsV12,
          'ch-02-dialogue-audio',
        )
      const second = upgradeLegacyDefaultChapters(v12Db)
      assert.equal(second.upgradedCount, 1)
      assert.deepEqual(second.upgradedIds, ['ch-02-dialogue-audio'])
      const ch2Upgraded = v12Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-02-dialogue-audio')
      assert.ok(ch2Upgraded.content_md.includes('/academy-media/ch2-1-voice-library.png'))
      assert.ok(ch2Upgraded.content_md.includes('/academy-media/ch2-2-emotion-voice.png'))
      assert.ok(ch2Upgraded.content_md.includes('/academy-media/ch2-3-subtitle-timeline.png'))

      // 再次调用严格幂等（0 更新、0 插入）
      const third = upgradeLegacyDefaultChapters(v12Db)
      assert.equal(third.upgradedCount, 0)
      assert.equal(third.insertedCount, 0)
    })

    // 10.6 v13 存量默认第 1 章自动幂等升级（补齐 1.1 林小橘面部真实感微调教程与 2 张实拍图，严格保护管理员手改）
    await test('v13 存量默认第 1 章自动幂等升级（1.1 角色脸部真实感微调 + 2 张新图 + 0 音频），且管理员手改绝对不受覆盖', async () => {
      const v13Db = openBillingDbFile(path.join(tmpDir, 'state', 'data', 'billing-v13-upgrade.sqlite'))
      const tsOld = '2026-12-26T10:00:00.000Z'
      const tsV13 = '2026-12-26T16:52:00.000Z'
      const tsAdmin = '2026-12-26T22:00:00.000Z'

      v13Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV13,
        )

      const insertV13 = v13Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const legacyV13Ch1 = LEGACY_V13_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency']
      assert.ok(legacyV13Ch1, '必须保留 v13 第 1 章默认正文指纹')
      assert.ok(!legacyV13Ch1.includes('/academy-media/ch1-1-face-refine-ui.png'), 'v13 指纹应为增补面部微调图前的版本')

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = ch.id === 'ch-01-visual-consistency' ? legacyV13Ch1 : ch.content_md
        insertV13.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV13)
      }

      const first = upgradeLegacyDefaultChapters(v13Db)
      assert.equal(first.upgradedCount, 1)
      assert.deepEqual(first.upgradedIds, ['ch-01-visual-consistency'])

      const ch1After = v13Db
        .prepare('SELECT content_md FROM academy_chapters WHERE id = ?')
        .get('ch-01-visual-consistency')
      assert.deepEqual(extractNumberedH2Headings(ch1After.content_md), EXPECTED_CHAPTER_SUBHEADINGS['ch-01-visual-consistency'])
      assert.ok(
        ch1After.content_md.includes('### 角色脸部真实感微调（去 AI 塑料脸 + 局部涂抹精修 + 回写四视图）'),
        '第 1 章 1.1 应含角色脸部真实感微调小节',
      )
      assert.ok(
        ch1After.content_md.includes('![林小橘面部真实感微调界面与卷帘对比](/academy-media/ch1-1-face-refine-ui.png)'),
        '第 1 章 1.1 应嵌入 ch1-1-face-refine-ui.png',
      )
      assert.ok(
        ch1After.content_md.includes('![林小橘微调前 vs 微调后真实肤质对比](/academy-media/ch1-1-face-before-after.png)'),
        '第 1 章 1.1 应嵌入 ch1-1-face-before-after.png',
      )
      assert.equal(extractRichMediaFromMarkdown(ch1After.content_md).audios.length, 0, '第 1 章必须严守 0 音频')

      // 确认 2 张新图磁盘存在且落在合理体积范围
      const uiStat = fs.statSync(path.resolve(process.cwd(), 'public/academy-media/ch1-1-face-refine-ui.png'))
      const baStat = fs.statSync(path.resolve(process.cwd(), 'public/academy-media/ch1-1-face-before-after.png'))
      assert.ok(uiStat.size >= 120 * 1024 && uiStat.size <= 5 * 1024 * 1024, `UI 图应在 120-260KB，实际 ${uiStat.size}`)
      assert.ok(baStat.size >= 150 * 1024 && baStat.size <= 5 * 1024 * 1024, `对比图应在 150-300KB，实际 ${baStat.size}`)

      // 再次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v13Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改第 1 章正文后再次运行 -> 严格受保护不被覆盖
      const customCh1Md = `${legacyV13Ch1}\n\n## 1.9 管理员自定义角色微调规范\n- 严禁覆盖`
      v13Db
        .prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?')
        .run(customCh1Md, tsAdmin, 'ch-01-visual-consistency')
      const protectedRes = upgradeLegacyDefaultChapters(v13Db)
      assert.equal(protectedRes.upgradedCount, 0)
      assert.equal(
        v13Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency').content_md,
        customCh1Md,
        '管理员手改过的第 1 章正文绝不可被覆盖',
      )
    })

    // 10.16c 存量 v14 默认第 5 章（含 5.1–5.3、无 5.4 知识库托管剧本）自动幂等升级增补 5.4 与 2 张实拍图 + 管理员手改严格受保护
    await test('存量 v14 默认第 5 章自动幂等升级增补 5.4 知识库托管剧本与 2 张实拍图，管理员手改严格受保护', async () => {
      const v14DbPath = path.join(tmpDir, 'v14-ch5-kb-upgrade', 'billing.sqlite')
      const v14Db = openBillingDbFile(v14DbPath)
      const tsOld = '2026-12-26T10:00:00.000Z'
      const tsV14 = '2026-12-27T11:00:00.000Z'
      const tsAdmin = '2026-12-27T12:00:00.000Z'

      v14Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV14,
        )

      const insertV14 = v14Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const legacyV14Ch5 = LEGACY_V14_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-05-scriptwriting']
      assert.ok(legacyV14Ch5, '必须保留 v14 第 5 章默认正文指纹')
      assert.ok(!legacyV14Ch5.includes('## 5.4'), 'v14 第 5 章指纹应为增补 5.4 前的版本')
      assert.ok(!legacyV14Ch5.includes('/academy-media/ch5-4-kb-script-upload.png'), 'v14 第 5 章指纹不应含 5.4 截图')

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = ch.id === 'ch-05-scriptwriting' ? legacyV14Ch5 : ch.content_md
        insertV14.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV14)
      }

      const first = upgradeLegacyDefaultChapters(v14Db)
      assert.equal(first.upgradedCount, 1)
      assert.deepEqual(first.upgradedIds, ['ch-05-scriptwriting'])

      const ch5After = v14Db
        .prepare('SELECT content_md FROM academy_chapters WHERE id = ?')
        .get('ch-05-scriptwriting')
      assert.deepEqual(extractNumberedH2Headings(ch5After.content_md), EXPECTED_CHAPTER_SUBHEADINGS['ch-05-scriptwriting'])
      assert.ok(
        ch5After.content_md.includes('## 5.4 知识库托管剧本（MD 上传、动态修改与大模型实时检索）'),
        '第 5 章升级后应含 5.4 二级小节标题',
      )
      assert.ok(
        ch5After.content_md.includes('![知识库上传与动态编辑剧本 MD 文档](/academy-media/ch5-4-kb-script-upload.png)'),
        '第 5 章 5.4 应嵌入 ch5-4-kb-script-upload.png',
      )
      assert.ok(
        ch5After.content_md.includes('![Bot 绑定剧本知识库实时检索与拆镜](/academy-media/ch5-4-kb-bot-retrieve.png)'),
        '第 5 章 5.4 应嵌入 ch5-4-kb-bot-retrieve.png',
      )
      assert.equal(extractRichMediaFromMarkdown(ch5After.content_md).audios.length, 0, '第 5 章必须严守 0 音频')

      // 校验 2 张 5.4 实拍图磁盘存在且落在 100–250KB 区间
      for (const rel of ['public/academy-media/ch5-4-kb-script-upload.png', 'public/academy-media/ch5-4-kb-bot-retrieve.png']) {
        const st = fs.statSync(path.resolve(process.cwd(), rel))
        assert.ok(st.size >= 100 * 1024 && st.size <= 250 * 1024, `${rel} 应压缩至 100–250KB，实际 ${st.size} bytes`)
      }

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v14Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改第 5 章正文后再次运行 -> 严格受保护不被覆盖
      const customCh5Md = `${legacyV14Ch5}\n\n## 5.4 管理员自定义剧本知识库规范\n- 严禁覆盖`
      v14Db
        .prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?')
        .run(customCh5Md, tsAdmin, 'ch-05-scriptwriting')
      const protectedRes = upgradeLegacyDefaultChapters(v14Db)
      assert.equal(protectedRes.upgradedCount, 0)
      assert.equal(
        v14Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-05-scriptwriting').content_md,
        customCh5Md,
        '管理员手改过的第 5 章正文绝不可被覆盖',
      )
    })

    // 10.17 存量 10 章默认主课程（缺第 11 章）自动幂等补齐第 11 章 ch-11-experts-skills-tools + 管理员手改严格受保护
    await test('存量 10 章默认主课程自动幂等补齐第 11 章（ch-11-experts-skills-tools）并升级课程简介，管理员手改严格受保护', async () => {
      const legacy10DbPath = path.join(tmpDir, 'legacy-10-to-11-backfill', 'billing.sqlite')
      const legacy10Db = openBillingDbFile(legacy10DbPath)
      const tsOld = '2026-12-26T10:00:00.000Z'
      const tsV13 = '2026-12-26T22:00:00.000Z'
      const tsAdmin = '2026-12-27T02:00:00.000Z'

      const oldTenSubtitle =
        '10 大核心模块：一致性规范、配音字幕、多模态视频、运镜反推、剧本打磨、深度捕捉、三维与 Sculta、Blender 白模、多智能体协作与渠道费率省钱'
      const oldTenDesc =
        '专为 AI 漫剧创作者打造的免费体系化实战课程。涵盖角色/场景/道具/音色四维一致性、素材音色库与画布逐句情绪配音及字幕对齐、文生图/图生视频/多模态参考全链路、导演级转场运镜与 Prompt Lens 视频反推、喜剧与强钩子剧本创作、DKT/yt-dlp 下载加深度捕捉动作参考、场景三维导演台与 Sculta 3D 道具建模、Blender 白模动作与摄像机运镜参考出片、多智能体 Bot 群聊协作编排、以及多渠道模型选型与积分省钱账单控制。完全免费报名，30 天内动手完成平台真实创作并打勾全章节即可自动领取 1 积分奖励。'

      legacy10Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          oldTenSubtitle,
          oldTenDesc,
          DEFAULT_ACADEMY_COURSE.cover_url,
          tsOld,
          tsV13,
        )

      const insert10 = legacy10Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )
      for (const ch of DEFAULT_ACADEMY_CHAPTERS.slice(0, 10)) {
        insert10.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, ch.content_md, tsOld, tsV13)
      }
      assert.equal(
        legacy10Db.prepare('SELECT COUNT(*) AS cnt FROM academy_chapters WHERE course_id = ?').get(DEFAULT_ACADEMY_COURSE_ID).cnt,
        10,
      )

      const first = upgradeLegacyDefaultChapters(legacy10Db)
      assert.equal(first.upgradedCount, 0, '存量前 10 章已是最新，不应触发旧章覆盖')
      assert.equal(first.insertedCount, 1, '存量 10 章应精确幂等补齐第 11 章')
      assert.deepEqual(first.insertedIds, ['ch-11-experts-skills-tools'])

      const allRows = legacy10Db
        .prepare('SELECT id, sort_order, title, summary, content_md FROM academy_chapters WHERE course_id = ? ORDER BY sort_order ASC')
        .all(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(allRows.length, 11)
      const ch11Row = allRows[10]
      assert.equal(ch11Row.id, 'ch-11-experts-skills-tools')
      assert.equal(ch11Row.sort_order, 11)
      assert.equal(ch11Row.title, '11. 内置专家、技能与工具实战')
      assert.deepEqual(extractNumberedH2Headings(ch11Row.content_md), EXPECTED_CHAPTER_SUBHEADINGS['ch-11-experts-skills-tools'])
      assert.equal(extractRichMediaFromMarkdown(ch11Row.content_md).audios.length, 0)

      const courseAfter = legacy10Db
        .prepare('SELECT subtitle, description FROM academy_courses WHERE id = ?')
        .get(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(courseAfter.subtitle, DEFAULT_ACADEMY_COURSE.subtitle)
      assert.equal(courseAfter.description, DEFAULT_ACADEMY_COURSE.description)

      // 二次调用严格幂等
      const second = upgradeLegacyDefaultChapters(legacy10Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)
      assert.deepEqual(second.insertedIds, [])

      // 管理员手改第 11 章与课程副标题严格受保护
      const customCh11Md = `${ch11Row.content_md}\n\n## 11.5 管理员手工追加定制规范\n- 严禁覆盖`
      const customSubtitle = '管理员手改 11 章副标题'
      legacy10Db
        .prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?')
        .run(customCh11Md, tsAdmin, 'ch-11-experts-skills-tools')
      legacy10Db
        .prepare('UPDATE academy_courses SET subtitle = ?, updated_at = ? WHERE id = ?')
        .run(customSubtitle, tsAdmin, DEFAULT_ACADEMY_COURSE_ID)

      const third = upgradeLegacyDefaultChapters(legacy10Db)
      assert.equal(third.upgradedCount, 0)
      assert.equal(third.insertedCount, 0)
      assert.equal(
        legacy10Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-11-experts-skills-tools').content_md,
        customCh11Md,
      )
      assert.equal(
        legacy10Db.prepare('SELECT subtitle FROM academy_courses WHERE id = ?').get(DEFAULT_ACADEMY_COURSE_ID).subtitle,
        customSubtitle,
      )
    })

    // 10.17b 存量 v15 默认第 1/3/8/11 章自动幂等升级（1.1 美妆精调 + 3.5 多宫格切格 + 8.5 画布白模预演 + 11.2/11.4 图文视频），管理员手改严格受保护
    await test('存量 v15 默认第 1/3/8/11 章自动幂等升级（美妆/多宫格/画布白模/11章工具图文视频），管理员手改严格受保护', async () => {
      const v15DbPath = path.join(tmpDir, 'v15-multi-chapter-upgrade', 'billing.sqlite')
      const v15Db = openBillingDbFile(v15DbPath)
      const tsOld = '2026-12-27T10:00:00.000Z'
      const tsV15 = '2026-12-27T20:00:00.000Z'
      const tsAdmin = '2026-12-28T10:00:00.000Z'

      v15Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV15,
        )

      const insertV15 = v15Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v15Ids = [
        'ch-01-visual-consistency',
        'ch-03-video-pipeline',
        'ch-08-blender-whitebox',
        'ch-11-experts-skills-tools',
      ]
      for (const id of v15Ids) {
        assert.ok(LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id], `必须保留 v15 默认正文指纹：${id}`)
      }
      assert.ok(!LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency'].includes('ch1-1-makeup-ui.png'))
      assert.ok(!LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-03-video-pipeline'].includes('## 3.5'))
      assert.ok(!LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-08-blender-whitebox'].includes('## 8.5'))
      assert.ok(!LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-11-experts-skills-tools'].includes('ch11-2-skills-overview.mp4'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV15.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV15)
      }

      const first = upgradeLegacyDefaultChapters(v15Db)
      assert.equal(first.upgradedCount, 4, '存量 v15 未手改第 1/3/8/11 章应精确触发 4 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), [...v15Ids].sort())

      for (const [id, mustInclude] of [
        ['ch-01-visual-consistency', ['/academy-media/ch1-1-makeup-ui.png', '/academy-media/ch1-1-makeup-before-after.png']],
        ['ch-03-video-pipeline', ['## 3.5 分镜多宫格出图与智能切格实战', '/academy-media/ch3-5-grid-workbench.png', '/academy-media/ch3-5-grid-reslice.png', '/academy-media/ch3-5-grid-demo.mp4']],
        ['ch-08-blender-whitebox', ['## 8.5 画布白模动作预演（0 积分彩排 → 一键参考出片）', '/academy-media/ch8-5-inspector-previs.png', '/academy-media/ch8-5-animatic-modal.png', '/academy-media/ch8-5-previs-to-final.mp4']],
        ['ch-11-experts-skills-tools', ['/academy-media/ch11-2-skills-overview.mp4', '/academy-media/ch11-4-tool-canvas-shots.png', '/academy-media/ch11-4-tool-assets-gen.png', '/academy-media/ch11-4-tool-orch-artifacts.png', '/academy-media/ch11-4-tool-memory-kb.png', '/academy-media/ch11-4-tools-demo.mp4']],
      ]) {
        const row = v15Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(id)
        for (const token of mustInclude) {
          assert.ok(row.content_md.includes(token), `v15 升级后 ${id} 应包含 ${token}`)
        }
        assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, `${id} 必须严守 0 音频`)
      }

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v15Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v15 并追加手改内容后绝不被覆盖
      for (const id of v15Ids) {
        const customMd = `${LEGACY_V15_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id]}\n\n## 管理员定制补充 (${id})\n- 严禁覆盖`
        v15Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, id)
        const res = upgradeLegacyDefaultChapters(v15Db)
        assert.equal(res.upgradedCount, 0, `管理员手改后的 ${id} 绝不可被覆盖`)
        assert.equal(v15Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(id).content_md, customMd)
      }
    })

    // 10.10 存量 v16（第 1 章 1.2/1.3 增补场景/道具标注精修前）自动幂等升级 + 管理员手改保护 + 第 1 章严守 0 音频
    await test('存量 v16 自动幂等升级至含第 1 章 1.2/1.3 场景与道具标注精修实战教程，管理员手改严格受保护', async () => {
      const v16DbPath = path.join(tmpDir, 'state', 'data', 'billing-legacy-v16.sqlite')
      const v16Db = openBillingDbFile(v16DbPath)
      const tsOld = '2026-12-27T08:00:00.000Z'
      const tsV16 = '2026-12-28T16:40:00.000Z'
      const tsAdmin = '2026-12-28T18:30:00.000Z'

      v16Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV16,
        )

      const insertV16 = v16Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      assert.ok(
        LEGACY_V16_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency'],
        '必须保留 v16 第 1 章默认正文指纹',
      )
      assert.ok(!LEGACY_V16_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency'].includes('ch1-2-scene-refine-ui.png'))
      assert.ok(!LEGACY_V16_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency'].includes('ch1-3-prop-refine-ui.png'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = LEGACY_V16_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV16.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV16)
      }

      const first = upgradeLegacyDefaultChapters(v16Db)
      assert.equal(first.upgradedCount, 1, '存量 v16 未手改第 1 章应精确触发 1 条升级')
      assert.deepEqual(first.upgradedIds, ['ch-01-visual-consistency'])

      const row = v16Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency')
      for (const token of [
        '### 场景标注精修',
        '/academy-media/ch1-2-scene-refine-ui.png',
        '### 道具标注精修',
        '/academy-media/ch1-3-prop-refine-ui.png',
      ]) {
        assert.ok(row.content_md.includes(token), `v16 升级后第 1 章应包含 ${token}`)
      }
      assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, '第 1 章必须严守 0 音频')

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v16Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v16 并追加手改内容后绝不被覆盖
      const customMd = `${LEGACY_V16_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency']}\n\n## 管理员定制补充 (v16)\n- 严禁覆盖`
      v16Db
        .prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?')
        .run(customMd, tsAdmin, 'ch-01-visual-consistency')
      const protectedRes = upgradeLegacyDefaultChapters(v16Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改后的 v16 第 1 章绝不可被覆盖')
      assert.equal(
        v16Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get('ch-01-visual-consistency').content_md,
        customMd,
      )
    })

    // 10.11 存量 v17（P1+P2 真机示范视频重制与纯净参考素材补齐前）自动幂等升级 + 管理员手改保护 + 非第 2 章严守 0 音频
    await test('存量 v17 自动幂等升级至 P1+P2 全量纯净参考图与真机示范视频闭环，管理员手改严格受保护', async () => {
      const v17DbPath = path.join(tmpDir, 'state', 'data', 'billing-legacy-v17.sqlite')
      const v17Db = openBillingDbFile(v17DbPath)
      const tsOld = '2026-12-27T08:00:00.000Z'
      const tsV17 = '2026-12-28T18:45:00.000Z'
      const tsAdmin = '2026-12-28T20:10:00.000Z'

      v17Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV17,
        )

      const insertV17 = v17Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v17Ids = [
        'ch-03-video-pipeline',
        'ch-04-director-camera',
        'ch-06-depth-motion-ref',
        'ch-07-scene-3d-director',
        'ch-08-blender-whitebox',
        'ch-11-experts-skills-tools',
      ]
      for (const id of v17Ids) {
        assert.ok(LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id], `必须保留 v17 默认正文指纹：${id}`)
      }
      assert.ok(!LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-03-video-pipeline'].includes('ch3-5-grid-full-2x2.png'))
      assert.ok(!LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-04-director-camera'].includes('ch4-1-ref.png'))
      assert.ok(!LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-06-depth-motion-ref'].includes('ch6-3-swordsman-turnaround.png'))
      assert.ok(!LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-07-scene-3d-director'].includes('ch7-3-viewport-ref.png'))
      assert.ok(!LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-08-blender-whitebox'].includes('ch8-5-previs-whitebox.mp4'))
      assert.ok(!LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-11-experts-skills-tools'].includes('ch11-3-ref-frame.png'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV17.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV17)
      }

      const first = upgradeLegacyDefaultChapters(v17Db)
      assert.equal(first.upgradedCount, 6, '存量 v17 未手改第 3/4/6/7/8/11 章应精确触发 6 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), [...v17Ids].sort())

      for (const [id, mustInclude] of [
        ['ch-03-video-pipeline', ['/academy-media/ch3-5-grid-full-2x2.png', '/academy-media/ch3-5-grid-slice-03.png', '/academy-media/ch3-5-grid-demo.mp4']],
        ['ch-04-director-camera', ['/academy-media/ch4-1-els-ref.png', '/academy-media/ch4-2-push-ref.png', '/academy-media/ch4-3-wipe-ref.png', '/academy-media/ch4-4-ref.png']],
        ['ch-06-depth-motion-ref', ['/academy-media/ch6-3-swordsman-turnaround.png', '/academy-media/ch6-3-corridor-scene.png', '/academy-media/ch6-3-driven-result.mp4']],
        ['ch-07-scene-3d-director', ['/academy-media/ch7-3-viewport-ref.png']],
        ['ch-08-blender-whitebox', ['/academy-media/ch8-3-ref-first.png', '/academy-media/ch8-5-previs-whitebox.mp4', '/academy-media/ch8-5-ref-first.png', '/academy-media/ch8-5-ref-last.png']],
        ['ch-11-experts-skills-tools', ['/academy-media/ch11-2-skill-ref.png', '/academy-media/ch11-3-ref-frame.png', '/academy-media/ch11-4-tool-ref.png']],
      ]) {
        const row = v17Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(id)
        for (const token of mustInclude) {
          assert.ok(row.content_md.includes(token), `v17 升级后 ${id} 应包含 ${token}`)
        }
        assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, `${id} 必须严守 0 音频`)
      }

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v17Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v17 并追加手改内容后绝不被覆盖
      for (const id of v17Ids) {
        const customMd = `${LEGACY_V17_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id]}\n\n## 管理员定制补充 (v17-${id})\n- 严禁覆盖`
        v17Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, id)
        const res = upgradeLegacyDefaultChapters(v17Db)
        assert.equal(res.upgradedCount, 0, `管理员手改后的 v17 ${id} 绝不可被覆盖`)
        assert.equal(v17Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(id).content_md, customMd)
      }
    })

    // 10.12 存量 v18（3.5 与 4.4 升级 Kling v3 Pro 1080p 高阶模型重制示范视频前）自动幂等升级 + 管理员手改保护 + 0 独立音频
    await test('存量 v18 自动幂等升级至 3.5 与 4.4 的 Kling v3 Pro 1080p 高阶示范与一键复现提示词，管理员手改严格受保护', async () => {
      const v18DbPath = path.join(tmpDir, 'state', 'data', 'billing-legacy-v18.sqlite')
      const v18Db = openBillingDbFile(v18DbPath)
      const tsOld = '2026-12-27T08:00:00.000Z'
      const tsV18 = '2026-12-28T21:30:00.000Z'
      const tsAdmin = '2026-12-28T22:20:00.000Z'

      v18Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV18,
        )

      const insertV18 = v18Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v18Ids = ['ch-03-video-pipeline', 'ch-04-director-camera']
      for (const id of v18Ids) {
        assert.ok(LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id], `必须保留 v18 默认正文指纹：${id}`)
      }
      assert.ok(LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-03-video-pipeline'].includes('seedance-1-0-pro-fast'))
      assert.ok(!LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-03-video-pipeline'].includes('Kling v3 Pro · 5s · 1080p'))
      assert.ok(LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-04-director-camera'].includes('高速撑桌飞跃滑行'))
      assert.ok(!LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-04-director-camera'].includes('Kling v3 Pro · 6s · 1080p'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV18.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV18)
      }

      const first = upgradeLegacyDefaultChapters(v18Db)
      assert.equal(first.upgradedCount, 2, '存量 v18 未手改第 3/4 章应精确触发 2 条升级')
      assert.deepEqual([...first.upgradedIds].sort(), [...v18Ids].sort())

      for (const [id, mustInclude] of [
        [
          'ch-03-video-pipeline',
          [
            'omni_1_2_flash',
            '[file:下载 3.5 切出单镜 #01 参考图 (ch3-5-grid-slice-01.png)](/academy-media/ch3-5-grid-slice-01.png)',
            '[file:下载 3.5 切出单镜 #02 参考图 (ch3-5-grid-slice-02.png)](/academy-media/ch3-5-grid-slice-02.png)',
            '[file:下载 3.5 切出单镜 #03 参考图 (ch3-5-grid-slice-03.png)](/academy-media/ch3-5-grid-slice-03.png)',
            '[file:下载 3.5 切出单镜 #04 参考图 (ch3-5-grid-slice-04.png)](/academy-media/ch3-5-grid-slice-04.png)',
            '/academy-media/ch3-5-grid-demo.mp4',
            '/academy-media/ch3-5-shot-01.mp4',
            '/academy-media/ch3-5-shot-02.mp4',
            '/academy-media/ch3-5-shot-03.mp4',
            '/academy-media/ch3-5-shot-04.mp4',
          ],
        ],
        [
          'ch-04-director-camera',
          [
            'Kling v3 Pro · 6s · 1080p · 16:9',
            '[file:下载 4.4 纯净首帧参考图 (ch4-4-ref.png)](/academy-media/ch4-4-ref.png)',
            '/academy-media/ch4-4-action-vfx.mp4',
            '动作与流体粒子特效融合示范：低角度 24mm 广角高速动态追拍',
            'Speed Ramp',
          ],
        ],
      ]) {
        const row = v18Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(id)
        for (const token of mustInclude) {
          assert.ok(row.content_md.includes(token), `v18 升级后 ${id} 应包含 ${token}`)
        }
        assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, `${id} 必须严守 0 独立音频`)
      }

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v18Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v18 并追加手改内容后绝不被覆盖
      for (const id of v18Ids) {
        const customMd = `${LEGACY_V18_SINGLE_SOURCE_CHAPTER_CONTENT_MD[id]}\n\n## 管理员定制补充 (v18-${id})\n- 严禁覆盖`
        v18Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, id)
        const res = upgradeLegacyDefaultChapters(v18Db)
        assert.equal(res.upgradedCount, 0, `管理员手改后的 v18 ${id} 绝不可被覆盖`)
        assert.equal(v18Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(id).content_md, customMd)
      }
    })

    // 10.13 存量 v19（3.5 升级 GFlow omni_1_2_flash 全部 4 镜示范视频前）自动幂等升级 + 管理员手改保护 + 0 独立音频
    await test('存量 v19 自动幂等升级至 3.5 GFlow omni_1_2_flash 全 4 镜示范与三要素闭环，管理员手改严格受保护', async () => {
      const v19DbPath = path.join(tmpDir, 'state', 'data', 'billing-legacy-v19.sqlite')
      const v19Db = openBillingDbFile(v19DbPath)
      const tsOld = '2026-12-27T08:00:00.000Z'
      const tsV19 = '2026-12-28T22:25:00.000Z'
      const tsAdmin = '2026-12-28T22:55:00.000Z'

      v19Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV19,
        )

      const insertV19 = v19Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v19Id = 'ch-03-video-pipeline'
      assert.ok(LEGACY_V19_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v19Id], `必须保留 v19 默认正文指纹：${v19Id}`)
      assert.ok(LEGACY_V19_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v19Id].includes('Kling v3 Pro · 5s · 1080p · 16:9'))
      assert.ok(!LEGACY_V19_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v19Id].includes('ch3-5-shot-01.mp4'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = LEGACY_V19_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV19.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV19)
      }

      const first = upgradeLegacyDefaultChapters(v19Db)
      assert.equal(first.upgradedCount, 1, '存量 v19 未手改第 3 章应精确触发 1 条升级')
      assert.deepEqual(first.upgradedIds, [v19Id])

      const row = v19Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(v19Id)
      for (const token of [
        'omni_1_2_flash',
        '/academy-media/ch3-5-grid-demo.mp4',
        '/academy-media/ch3-5-shot-01.mp4',
        '/academy-media/ch3-5-shot-02.mp4',
        '/academy-media/ch3-5-shot-03.mp4',
        '/academy-media/ch3-5-shot-04.mp4',
        '[file:下载 3.5 切出单镜 #01 参考图 (ch3-5-grid-slice-01.png)](/academy-media/ch3-5-grid-slice-01.png)',
        '[file:下载 3.5 切出单镜 #02 参考图 (ch3-5-grid-slice-02.png)](/academy-media/ch3-5-grid-slice-02.png)',
        '[file:下载 3.5 切出单镜 #03 参考图 (ch3-5-grid-slice-03.png)](/academy-media/ch3-5-grid-slice-03.png)',
        '[file:下载 3.5 切出单镜 #04 参考图 (ch3-5-grid-slice-04.png)](/academy-media/ch3-5-grid-slice-04.png)',
        '[file:下载 3.5 镜 #01 GFlow 示范视频 (ch3-5-shot-01.mp4)](/academy-media/ch3-5-shot-01.mp4)',
        '[file:下载 3.5 镜 #02 GFlow 示范视频 (ch3-5-shot-02.mp4)](/academy-media/ch3-5-shot-02.mp4)',
        '[file:下载 3.5 镜 #03 GFlow 示范视频 (ch3-5-shot-03.mp4)](/academy-media/ch3-5-shot-03.mp4)',
        '[file:下载 3.5 镜 #04 GFlow 示范视频 (ch3-5-shot-04.mp4)](/academy-media/ch3-5-shot-04.mp4)',
        '固定机位衔接极其平稳的缓慢前推全景镜头',
        '中景镜头平稳缓慢向左微移并轻幅推近',
        '电影级近景特写镜头极其平稳地缓慢微推并伴随柔和景深呼吸',
        '低角度中全景镜头平稳缓慢前推并伴随轻微张力微摇',
      ]) {
        assert.ok(row.content_md.includes(token), `v19 升级后 ${v19Id} 应包含 ${token}`)
      }
      assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, `${v19Id} 必须严守 0 独立音频`)

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v19Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v19 并追加手改内容后绝不被覆盖
      const customMd = `${LEGACY_V19_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v19Id]}\n\n## 管理员定制补充 (v19-${v19Id})\n- 严禁覆盖`
      v19Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, v19Id)
      const res = upgradeLegacyDefaultChapters(v19Db)
      assert.equal(res.upgradedCount, 0, `管理员手改后的 v19 ${v19Id} 绝不可被覆盖`)
      assert.equal(v19Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(v19Id).content_md, customMd)
    })

    // 10.14 存量 v20（第 4 章 4.1/4.2/4.3 升级 GFlow omni_1_2_flash 全套 17 段分项示范视频前）自动幂等升级 + 管理员手改保护 + 0 独立音频
    await test('存量 v20 自动幂等升级至第 4 章 4.1/4.2/4.3 全套 17 段 GFlow 分项示范与纯净参考图，管理员手改严格受保护', async () => {
      const v20DbPath = path.join(tmpDir, 'state', 'data', 'billing-legacy-v20.sqlite')
      const v20Db = openBillingDbFile(v20DbPath)
      const tsOld = '2026-12-27T08:00:00.000Z'
      const tsV20 = '2026-12-28T23:30:00.000Z'
      const tsAdmin = '2026-12-29T01:00:00.000Z'

      v20Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV20,
        )

      const insertV20 = v20Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v20Id = 'ch-04-director-camera'
      assert.ok(LEGACY_V20_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v20Id], `必须保留 v20 默认正文指纹：${v20Id}`)
      assert.ok(LEGACY_V20_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v20Id].includes('/academy-media/ch4-1-shot-sizes.mp4'))
      assert.ok(!LEGACY_V20_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v20Id].includes('/academy-media/ch4-1-els.mp4'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const md = LEGACY_V20_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] || ch.content_md
        insertV20.run(ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, md, tsOld, tsV20)
      }

      const first = upgradeLegacyDefaultChapters(v20Db)
      assert.equal(first.upgradedCount, 1, '存量 v20 未手改第 4 章应精确触发 1 条升级')
      assert.deepEqual(first.upgradedIds, [v20Id])

      const row = v20Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(v20Id)
      for (const token of [
        'omni_1_2_flash',
        ...EXPECTED_CH4_ALL_IMAGES,
        ...EXPECTED_CH4_ALL_VIDEOS,
      ]) {
        assert.ok(row.content_md.includes(token), `v20 升级后 ${v20Id} 应包含 ${token}`)
      }
      assert.equal(extractRichMediaFromMarkdown(row.content_md).audios.length, 0, `${v20Id} 必须严守 0 独立音频`)

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v20Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v20 并追加手改内容后绝不被覆盖
      const customMd = `${LEGACY_V20_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v20Id]}\n\n## 管理员定制补充 (v20-${v20Id})\n- 严禁覆盖`
      v20Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, v20Id)
      const res = upgradeLegacyDefaultChapters(v20Db)
      assert.equal(res.upgradedCount, 0, `管理员手改后的 v20 ${v20Id} 绝不可被覆盖`)
      assert.equal(v20Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(v20Id).content_md, customMd)
    })

    // 10.15 存量 v21（第 2 章扩充 2.4 BGM、2.5 环境音/SFX、2.6 主题曲与分轨、2.7 三轨混音对比视频前）自动幂等升级 + 管理员手改保护
    await test('存量 v21 自动幂等升级至第 2 章 2.4–2.7 配乐音效与三轨混音实战，管理员手改严格受保护', async () => {
      const v21DbPath = path.join(tmpDir, 'state', 'data', 'billing-legacy-v21.sqlite')
      const v21Db = openBillingDbFile(v21DbPath)
      const tsOld = '2026-12-27T08:00:00.000Z'
      const tsV21 = '2026-12-29T09:50:00.000Z'
      const tsAdmin = '2026-12-29T10:30:00.000Z'

      v21Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE.id,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          DEFAULT_ACADEMY_COURSE.sort_order,
          tsOld,
          tsV21,
        )

      const insertV21 = v21Db.prepare(
        `INSERT INTO academy_chapters
         (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
          media_json, showcase_media_json, good_example_json, bad_example_json,
          positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
      )

      const v21Id = 'ch-02-dialogue-audio'
      assert.ok(LEGACY_V21_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v21Id], `必须保留 v21 默认正文指纹：${v21Id}`)
      assert.ok(LEGACY_V21_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v21Id].includes('/academy-media/ch2-3-lipsync.mp4'))
      assert.ok(!LEGACY_V21_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v21Id].includes('/academy-media/ch2-7-three-track-mix.mp4'))

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const isV21Target = ch.id === v21Id
        const title = isV21Target ? '2. 配音与字幕' : ch.title
        const summary = isV21Target ? '音色库管理、逐句情绪精细配音与字幕时间轴对齐' : ch.summary
        const md = isV21Target ? LEGACY_V21_SINGLE_SOURCE_CHAPTER_CONTENT_MD[ch.id] : ch.content_md
        insertV21.run(ch.id, ch.course_id, ch.sort_order, title, summary, md, tsOld, tsV21)
      }

      const first = upgradeLegacyDefaultChapters(v21Db)
      assert.equal(first.upgradedCount, 1, '存量 v21 未手改第 2 章应精确触发 1 条升级')
      assert.deepEqual(first.upgradedIds, [v21Id])

      const row = v21Db.prepare('SELECT title, summary, content_md FROM academy_chapters WHERE id = ?').get(v21Id)
      assert.equal(row.title, DEFAULT_ACADEMY_CHAPTERS[1].title)
      assert.equal(row.summary, DEFAULT_ACADEMY_CHAPTERS[1].summary)
      for (const token of [
        '## 2.4 剧情 BGM 配乐实战（Flow Music 与 Suno 双引擎对比）',
        '## 2.5 环境底噪（Ambience）与动作音效（SFX）声场搭建',
        '## 2.6 漫剧主题曲歌词创作、演唱模式与分轨避让台词',
        '/academy-media/ch2-4-music-studio-bgm.png',
        '/academy-media/ch2-5-music-studio-sfx.png',
        '/academy-media/ch2-6-music-studio-lyrics.png',
        '/academy-media/ch2-4-bgm-suspense.mp3',
        '/academy-media/ch2-4-bgm-chase.mp3',
        '/academy-media/ch2-5-ambience-rain-cafe.mp3',
        '/academy-media/ch2-5-sfx-sprint-energy.mp3',
      ]) {
        assert.ok(row.content_md.includes(token), `v21 升级后 ${v21Id} 应包含 ${token}`)
      }
      assert.ok(!row.content_md.includes('## 2.7 '), `v21 升级后 ${v21Id} 不应包含 2.7`)
      assert.ok(!row.content_md.includes('/academy-media/ch2-7-three-track-mix.mp4'), `v21 升级后 ${v21Id} 不应包含 ch2-7-three-track-mix.mp4`)

      // 二次调用严格幂等（0 更新）
      const second = upgradeLegacyDefaultChapters(v21Db)
      assert.equal(second.upgradedCount, 0)
      assert.equal(second.insertedCount, 0)

      // 管理员手改保护：回退到 v21 并追加手改内容后绝不被覆盖
      const customMd = `${LEGACY_V21_SINGLE_SOURCE_CHAPTER_CONTENT_MD[v21Id]}\n\n## 管理员定制补充 (v21-${v21Id})\n- 严禁覆盖`
      v21Db.prepare('UPDATE academy_chapters SET content_md = ?, updated_at = ? WHERE id = ?').run(customMd, tsAdmin, v21Id)
      const res = upgradeLegacyDefaultChapters(v21Db)
      assert.equal(res.upgradedCount, 0, `管理员手改后的 v21 ${v21Id} 绝不可被覆盖`)
      assert.equal(v21Db.prepare('SELECT content_md FROM academy_chapters WHERE id = ?').get(v21Id).content_md, customMd)
    })

    // 11. 静态资源服务验证：/academy-media/* 正确返回 PNG/MP4/MP3、缓存头与 HTTP 206 Range 拖动播放
    await test('static-serve 正确托管 /academy-media/*（PNG/MP4/MP3、Cache-Control、Range 206 与 404 防回退）', async () => {
      const emptyDist = path.join(tmpDir, 'empty-dist')
      fs.mkdirSync(emptyDist, { recursive: true })
      fs.writeFileSync(path.join(emptyDist, 'index.html'), '<!doctype html><html><body>SPA</body></html>')

      // 模拟 server/index.mjs 仅传 publicDirs: ['presets']，验证 academy-media 仍始终正确兜底提供
      const staticHandler = createStaticHandler({
        distDir: emptyDist,
        staticRoot: path.resolve(process.cwd(), 'public'),
        publicDirs: ['presets'],
      })
      const staticSrv = await listenServer((req, res) => {
        void staticHandler(req, res)
      })
      try {
        // PNG（含第 1 章 3 张成品图、第 3 章 4 张画布案例截图、第 5 章搞笑台词专属截图）
        for (const pngName of [
          'ch1-assets-consistency.png',
          'ch1-1-char-turnaround.png',
          'ch1-1-face-refine-ui.png',
          'ch1-1-face-before-after.png',
          'ch1-1-makeup-ui.png',
          'ch1-1-makeup-before-after.png',
          'ch1-2-scene-panorama.png',
          'ch1-2-scene-refine-ui.png',
          'ch1-3-prop-turnaround.png',
          'ch1-3-prop-refine-ui.png',
          'ch1-5-art-style.png',
          'ch1-6-lighting-tone.png',
          'ch1-7-costume-state.png',
          'ch1-8-axis-scale.png',
          'ch2-1-voice-library.png',
          'ch2-2-emotion-voice.png',
          'ch2-3-subtitle-timeline.png',
          'ch2-4-music-studio-bgm.png',
          'ch2-5-music-studio-sfx.png',
          'ch2-6-music-studio-lyrics.png',
          'ch3-1-canvas-t2i.png',
          'ch3-2-canvas-t2v.png',
          'ch3-3-canvas-i2v.png',
          'ch3-4-canvas-multimodal.png',
          'ch3-5-grid-workbench.png',
          'ch3-5-grid-reslice.png',
          'ch3-5-grid-full-2x2.png',
          'ch3-5-grid-slice-01.png',
          'ch3-5-grid-slice-02.png',
          'ch3-5-grid-slice-03.png',
          'ch3-5-grid-slice-04.png',
          'ch4-1-els-ref.png',
          'ch4-1-wide-ref.png',
          'ch4-1-medium-ref.png',
          'ch4-1-close-ref.png',
          'ch4-1-closeup-ref.png',
          'ch4-1-ecu-ref.png',
          'ch4-2-push-ref.png',
          'ch4-2-pull-ref.png',
          'ch4-2-pan-ref.png',
          'ch4-2-truck-ref.png',
          'ch4-2-track-ref.png',
          'ch4-3-wipe-ref.png',
          'ch4-3-whip-ref.png',
          'ch4-3-match-ref.png',
          'ch4-3-flash-ref.png',
          'ch4-3-blur-ref.png',
          'ch4-3-zoom-ref.png',
          'ch4-4-ref.png',
          'ch5-1-creative-studio.png',
          'ch5-2-funny-dialogue.png',
          'ch5-3-project-overview.png',
          'ch5-4-kb-script-upload.png',
          'ch5-4-kb-bot-retrieve.png',
          'ch6-3-swordsman-turnaround.png',
          'ch6-3-corridor-scene.png',
          'ch6-3-ref-first.png',
          'ch6-3-ref-last.png',
          'ch7-1-sculta-3d.png',
          'ch7-3-viewport-ref.png',
          'ch8-1-blender-blockout.png',
          'ch8-2-blender-camera-rig.png',
          'ch8-3-canvas-ref-setup.png',
          'ch8-3-ref-first.png',
          'ch8-3-ref-last.png',
          'ch8-4-whitebox-pitfall.png',
          'ch8-5-inspector-previs.png',
          'ch8-5-animatic-modal.png',
          'ch8-5-ref-first.png',
          'ch8-5-ref-last.png',
          'ch9-1-bots-group.png',
          'ch9-2-bots-roster.png',
          'ch10-1-model-pricing.png',
          'ch10-2-billing-ledger.png',
          'ch11-1-builtin-experts.png',
          'ch11-2-skills-catalog.png',
          'ch11-2-skill-ref.png',
          'ch11-3-skill-case.png',
          'ch11-3-ref-frame.png',
          'ch11-4-builtin-tools.png',
          'ch11-4-tool-canvas-shots.png',
          'ch11-4-tool-assets-gen.png',
          'ch11-4-tool-orch-artifacts.png',
          'ch11-4-tool-memory-kb.png',
          'ch11-4-tool-ref.png',
        ]) {
          const pngRes = await fetch(`${staticSrv.base}/academy-media/${pngName}`)
          assert.equal(pngRes.status, 200, `${pngName} 应返回 200`)
          assert.equal(pngRes.headers.get('content-type'), 'image/png')
          assert.ok((pngRes.headers.get('cache-control') || '').includes('max-age='))
          assert.equal(pngRes.headers.get('accept-ranges'), 'bytes')
          const pngBuf = Buffer.from(await pngRes.arrayBuffer())
          assert.equal(
            pngBuf.length,
            fs.statSync(path.resolve(process.cwd(), 'public/academy-media', pngName)).size,
          )
        }

        // MP4 full + 206 Range（含第 2 章 LipSync、第 3 章 4 段、第 4 章 4 段与第 6 章深度驱动成品视频）
        for (const mp4Name of [
          'ch2-3-lipsync.mp4',
          'ch6-depth.mp4',
          'ch6-3-driven-result.mp4',
          'ch3-1-t2i.mp4',
          'ch3-2-t2v.mp4',
          'ch3-3-i2v.mp4',
          'ch3-4-multimodal.mp4',
          'ch3-5-grid-demo.mp4',
          'ch3-5-shot-01.mp4',
          'ch3-5-shot-02.mp4',
          'ch3-5-shot-03.mp4',
          'ch3-5-shot-04.mp4',
          'ch4-1-els.mp4',
          'ch4-1-wide.mp4',
          'ch4-1-medium.mp4',
          'ch4-1-close.mp4',
          'ch4-1-closeup.mp4',
          'ch4-1-ecu.mp4',
          'ch4-2-push.mp4',
          'ch4-2-pull.mp4',
          'ch4-2-pan.mp4',
          'ch4-2-truck.mp4',
          'ch4-2-track.mp4',
          'ch4-3-wipe.mp4',
          'ch4-3-whip.mp4',
          'ch4-3-match.mp4',
          'ch4-3-flash.mp4',
          'ch4-3-blur.mp4',
          'ch4-3-zoom.mp4',
          'ch4-4-action-vfx.mp4',
          'ch7-3-interior-ref-video.mp4',
          'ch8-2-whitebox-motion.mp4',
          'ch8-3-whitebox-to-final.mp4',
          'ch8-5-previs-whitebox.mp4',
          'ch8-5-previs-to-final.mp4',
          'ch11-2-skills-overview.mp4',
          'ch11-3-skill-video.mp4',
          'ch11-4-tools-demo.mp4',
        ]) {
          const mp4Size = fs.statSync(path.resolve(process.cwd(), 'public/academy-media', mp4Name)).size
          const mp4Head = await fetch(`${staticSrv.base}/academy-media/${mp4Name}`, { method: 'HEAD' })
          assert.equal(mp4Head.status, 200, `${mp4Name} HEAD 应返回 200`)
          assert.equal(mp4Head.headers.get('content-type'), 'video/mp4')
          const mp4RangeRes = await fetch(`${staticSrv.base}/academy-media/${mp4Name}`, {
            headers: { Range: 'bytes=0-1023' },
          })
          assert.equal(mp4RangeRes.status, 206, `${mp4Name} Range 应返回 206`)
          assert.equal(mp4RangeRes.headers.get('content-type'), 'video/mp4')
          assert.equal(mp4RangeRes.headers.get('content-range'), `bytes 0-1023/${mp4Size}`)
          assert.equal((await mp4RangeRes.arrayBuffer()).byteLength, 1024)
        }

        // MP3 206 Range + suffix Range（含第 2 章配音与新增 BGM / 环境音 / 动作音效）
        for (const mp3Name of [
          'ch2-pos.mp3',
          'ch2-neg.mp3',
          'ch2-4-bgm-suspense.mp3',
          'ch2-4-bgm-chase.mp3',
          'ch2-5-ambience-rain-cafe.mp3',
          'ch2-5-sfx-sprint-energy.mp3',
        ]) {
          const mp3Size = fs.statSync(path.resolve(process.cwd(), 'public/academy-media', mp3Name)).size
          const mp3RangeRes = await fetch(`${staticSrv.base}/academy-media/${mp3Name}`, {
            headers: { Range: 'bytes=0-511' },
          })
          assert.equal(mp3RangeRes.status, 206, `${mp3Name} Range 应返回 206`)
          assert.equal(mp3RangeRes.headers.get('content-type'), 'audio/mpeg')
          assert.equal(mp3RangeRes.headers.get('content-range'), `bytes 0-511/${mp3Size}`)
          assert.equal((await mp3RangeRes.arrayBuffer()).byteLength, 512)

          const mp3SuffixRes = await fetch(`${staticSrv.base}/academy-media/${mp3Name}`, {
            headers: { Range: 'bytes=-256' },
          })
          assert.equal(mp3SuffixRes.status, 206, `${mp3Name} suffix Range 应返回 206`)
          assert.equal(mp3SuffixRes.headers.get('content-range'), `bytes ${mp3Size - 256}-${mp3Size - 1}/${mp3Size}`)
          assert.equal((await mp3SuffixRes.arrayBuffer()).byteLength, 256)
        }

        // 缺失文件返回 404，不得回退 SPA HTML
        const missRes = await fetch(`${staticSrv.base}/academy-media/nonexistent.mp4`)
        assert.equal(missRes.status, 404)
        const missNoExt = await fetch(`${staticSrv.base}/academy-media/nonexistent`)
        assert.equal(missNoExt.status, 404)
      } finally {
        await closeServer(staticSrv.server)
      }
    })

    // 12. 导出接口权限校验（未登录 401、普通会员 403、管理员 200）与 404 校验
    await test('教程导出接口强制管理员鉴权：未登录返回 401，普通会员返回 403，不存在 ID 返回 404', async () => {
      const chId = defaultChapters[0].id
      const exportPaths = [
        `/api/academy/chapters/${chId}/export`,
        `/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/export`,
      ]

      for (const ep of exportPaths) {
        const r401 = await fetch(`${appSrv.base}${ep}`)
        assert.equal(r401.status, 401, `未登录 GET ${ep} 应返回 401`)
        const j401 = await r401.json()
        assert.equal(j401.ok, false)
        assert.equal(j401.code, 'login_required')

        const r403 = await fetch(`${appSrv.base}${ep}`, {
          headers: { cookie: cookieA },
        })
        assert.equal(r403.status, 403, `普通会员 GET ${ep} 应返回 403`)
        const j403 = await r403.json()
        assert.equal(j403.ok, false)
        assert.equal(j403.code, 'admin_required')
      }

      // 不存在的 chapterId / courseId 返回 404
      const missChRes = await fetch(`${appSrv.base}/api/academy/chapters/ch-does-not-exist/export`, {
        headers: { cookie: adminCookie },
      })
      assert.equal(missChRes.status, 404)
      assert.equal((await missChRes.json()).code, 'chapter_not_found')

      const missCourseRes = await fetch(`${appSrv.base}/api/academy/courses/course-does-not-exist/export`, {
        headers: { cookie: adminCookie },
      })
      assert.equal(missCourseRes.status, 404)
      assert.equal((await missCourseRes.json()).code, 'course_not_found')
    })

    // 13. 单章导出 ZIP 验证：Markdown + HTML 资源改写、上传/静态资产打包、外部链接保留、缺失文件与路径穿越防护
    await test('单章导出 ZIP：Markdown/HTML 资源路径改写为 ./assets/、实文件字节完整、外部链接保留、路径穿越与缺失文件安全处理', async () => {
      // 纯函数文件名清洗与防路径穿越（含符号链接越界）校验
      assert.equal(sanitizeExportFileName('  ../危险:名称?*<script>  '), '危险-名称-script')
      const cdHeader = buildExportContentDisposition('第1章 视觉一致性.zip')
      assert.ok(cdHeader.startsWith('attachment; filename="'))
      assert.ok(cdHeader.includes("filename*=UTF-8''"))
      assert.ok(cdHeader.includes(encodeURIComponent('第1章-视觉一致性.zip')))

      const symBase = path.join(tmpDir, 'sym-media-test')
      fs.mkdirSync(symBase, { recursive: true })
      const outsideSecret = path.join(tmpDir, 'outside-secret.txt')
      fs.writeFileSync(outsideSecret, 'TOP_SECRET')
      const symLinkFile = path.join(symBase, 'escape.png')
      fs.symlinkSync(outsideSecret, symLinkFile)
      assert.equal(resolveAcademyLocalMediaFile('/academy-media/escape.png', { mediaDir: symBase }).kind, 'invalid')
      assert.equal(resolveAcademyLocalMediaFile('/academy-media/../../package.json', { mediaDir: symBase }).kind, 'invalid')
      assert.equal(resolveAcademyLocalMediaFile('/academy-media/%2e%2e/outside-secret.txt', { mediaDir: symBase }).kind, 'invalid')
      assert.equal(resolveAcademyLocalMediaFile('/api/academy/uploads/..%2Fbilling.sqlite', { appRoot: tmpDir }).kind, 'invalid')
      assert.equal(resolveAcademyLocalMediaFile('https://example.com/academy-media/a.png', { mediaDir: symBase }).kind, 'external')

      // 通过管理员上传真实图片、音频、视频到 /api/academy/uploads/
      const fakePngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8])
      const fakeMp3Bytes = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x11, 0x22, 0x33, 0x44])
      const fakeMp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 9, 8, 7, 6])

      const uploadAsset = async (fileName, mimeType, buf) => {
        const upRes = await fetch(`${appSrv.base}/api/academy/admin/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', cookie: adminCookie },
          body: JSON.stringify({ fileName, mimeType, dataBase64: buf.toString('base64') }),
        })
        assert.equal(upRes.status, 201, `上传 ${fileName} 应返回 201`)
        return upRes.json()
      }

      const upPng = await uploadAsset('export-demo.png', 'image/png', fakePngBytes)
      const upMp3 = await uploadAsset('export-voice.mp3', 'audio/mpeg', fakeMp3Bytes)
      const upMp4 = await uploadAsset('export-clip.mp4', 'video/mp4', fakeMp4Bytes)

      // 新建定制测试课程与章节（包含 Markdown 图片/音视频链接、HTML img/audio/video/source、外部 URL、缺失文件与路径穿越攻击向量）
      const expCourseRes = await fetch(`${appSrv.base}/api/academy/courses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '导出专项测试课：中文/符号?测试',
          subtitle: '验证单章与整课 ZIP 导出',
          description: '用于验证 Markdown 改写与本地多媒体打包的课程简介。',
          coverUrl: '/academy-media/ch1-assets-consistency.png',
        }),
      })
      assert.equal(expCourseRes.status, 201)
      const expCourse = (await expCourseRes.json()).course

      const customMd = [
        '## 1.1 Markdown 静态与上传资源',
        '![静态示例图](/academy-media/ch1-assets-consistency.png?v=2)',
        `![上传示例图](${upPng.url} "上传图片标题")`,
        '[audio:静态音频](/academy-media/ch2-pos.mp3)',
        '[video:静态视频](/academy-media/ch3-1-t2i.mp4#t=1)',
        '',
        '## 1.2 HTML 多媒体标签',
        `<img src="${upPng.url}" alt="HTML图" />`,
        `<audio controls src='${upMp3.url}'></audio>`,
        `<video controls poster="/academy-media/ch1-1-char-turnaround.png"><source src="${upMp4.url}" type="video/mp4"></video>`,
        '',
        '## 1.3 外部链接与异常路径保护',
        '![外链图片](https://example.com/external-banner.png)',
        '[外链站点](http://example.com/academy-media/not-local.png)',
        '<img src="https://cdn.example.com/ext-photo.jpg" />',
        '![缺失静态](/academy-media/missing-not-found-999.png)',
        '![缺失上传](/api/academy/uploads/missing-upload-999.mp4)',
        '![穿越1](/academy-media/../../package.json)',
        '![穿越2](/api/academy/uploads/..%2F..%2Fetc%2Fpasswd)',
      ].join('\n')

      const expCh1Res = await fetch(`${appSrv.base}/api/academy/courses/${expCourse.id}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '1. 导出实战：图音视/混合',
          summary: '测试单章与整课导出资产改写',
          contentMd: customMd,
          showcaseMedia: [
            {
              id: 'sm-export-1',
              type: 'image',
              title: '结构化展示图',
              url: '/academy-media/ch1-2-scene-assets.png',
              caption: '验证结构化媒体字段一并导出',
            },
          ],
        }),
      })
      assert.equal(expCh1Res.status, 201)
      const expCh1 = (await expCh1Res.json()).chapter

      // 显式携带 Accept-Encoding: gzip, br 验证压缩/ETag 中间件不破坏 ZIP 二进制流
      const zipRes = await fetch(`${appSrv.base}/api/academy/chapters/${expCh1.id}/export`, {
        headers: { cookie: adminCookie, 'Accept-Encoding': 'gzip, br' },
      })
      assert.equal(zipRes.status, 200)
      assert.equal(zipRes.headers.get('content-type'), 'application/zip')
      assert.equal(zipRes.headers.get('content-encoding'), null, 'ZIP 二进制流不应被二次压缩')
      const disp = zipRes.headers.get('content-disposition') || ''
      assert.ok(disp.startsWith('attachment; filename="'), `Content-Disposition 应含 attachment filename，实际：${disp}`)
      assert.ok(disp.includes("filename*=UTF-8''"), `Content-Disposition 应含 RFC 5987 UTF-8 filename*，实际：${disp}`)
      assert.ok(disp.includes(encodeURIComponent('导出实战')), 'filename* 应包含编码后的中文章节名')

      const zipBuf = Buffer.from(await zipRes.arrayBuffer())
      assert.ok(zipBuf.length > 100)
      assert.equal(zipBuf[0], 0x50, 'ZIP 魔数首字节应为 P')
      assert.equal(zipBuf[1], 0x4b, 'ZIP 魔数次字节应为 K')

      const unzipped = unzipSync(new Uint8Array(zipBuf))
      const entryNames = Object.keys(unzipped).sort()
      const mdEntries = entryNames.filter((k) => k.endsWith('.md'))
      assert.equal(mdEntries.length, 1, `单章导出应仅含 1 个 Markdown 文件，实际：${mdEntries.join(', ')}`)
      assert.ok(!mdEntries[0].includes('/') && !mdEntries[0].includes('..'), '章节 Markdown 文件名必须安全清洗')

      const mdOut = new TextDecoder('utf-8').decode(unzipped[mdEntries[0]])
      // 所有有效本地资源（静态 + 上传 + HTML + 结构化展示）均已改写为 ./assets/<file>
      assert.ok(mdOut.includes('![静态示例图](./assets/ch1-assets-consistency.png)'))
      assert.ok(mdOut.includes(`![上传示例图](./assets/${upPng.filename} "上传图片标题")`))
      assert.ok(mdOut.includes('[audio:静态音频](./assets/ch2-pos.mp3)'))
      assert.ok(mdOut.includes('[video:静态视频](./assets/ch3-1-t2i.mp4#t=1)'))
      assert.ok(mdOut.includes(`<img src="./assets/${upPng.filename}" alt="HTML图" />`))
      assert.ok(mdOut.includes(`<audio controls src='./assets/${upMp3.filename}'></audio>`))
      assert.ok(
        mdOut.includes(
          `<video controls poster="./assets/ch1-1-char-turnaround.png"><source src="./assets/${upMp4.filename}" type="video/mp4"></video>`,
        ),
      )
      assert.ok(mdOut.includes('![结构化展示图](./assets/ch1-2-scene-assets.png)'))

      // 外部 HTTP/HTTPS URL 原样保留
      assert.ok(mdOut.includes('![外链图片](https://example.com/external-banner.png)'))
      assert.ok(mdOut.includes('[外链站点](http://example.com/academy-media/not-local.png)'))
      assert.ok(mdOut.includes('<img src="https://cdn.example.com/ext-photo.jpg" />'))

      // 路径穿越文件绝不可被打包进 ZIP
      assert.ok(!entryNames.some((n) => n.includes('package.json') || n.includes('passwd') || n.includes('..')))

      // 校验 assets/ 实文件存在且字节精确一致
      const expectedAssets = [
        ['assets/ch1-assets-consistency.png', fs.readFileSync(path.resolve(process.cwd(), 'public/academy-media/ch1-assets-consistency.png'))],
        ['assets/ch1-1-char-turnaround.png', fs.readFileSync(path.resolve(process.cwd(), 'public/academy-media/ch1-1-char-turnaround.png'))],
        ['assets/ch1-2-scene-assets.png', fs.readFileSync(path.resolve(process.cwd(), 'public/academy-media/ch1-2-scene-assets.png'))],
        ['assets/ch2-pos.mp3', fs.readFileSync(path.resolve(process.cwd(), 'public/academy-media/ch2-pos.mp3'))],
        ['assets/ch3-1-t2i.mp4', fs.readFileSync(path.resolve(process.cwd(), 'public/academy-media/ch3-1-t2i.mp4'))],
        [`assets/${upPng.filename}`, fakePngBytes],
        [`assets/${upMp3.filename}`, fakeMp3Bytes],
        [`assets/${upMp4.filename}`, fakeMp4Bytes],
      ]
      for (const [assetPath, expectedBuf] of expectedAssets) {
        assert.ok(unzipped[assetPath], `ZIP 应包含 ${assetPath}`)
        assert.ok(unzipped[assetPath].byteLength > 0, `${assetPath} 字节不得为空`)
        assert.equal(Buffer.compare(Buffer.from(unzipped[assetPath]), expectedBuf), 0, `${assetPath} 字节应与磁盘实文件完全一致`)
      }

      // 再追加第 2 章复用同一批静态与上传资源，测试自定义课程整套导出去重
      const expCh2Res = await fetch(`${appSrv.base}/api/academy/courses/${expCourse.id}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '2. 复用资源验证章',
          summary: '跨章复用同一资源测试去重',
          contentMd: `![复用静态](/academy-media/ch1-assets-consistency.png)\n![复用上传](${upPng.url})`,
        }),
      })
      assert.equal(expCh2Res.status, 201)

      const customCourseZipRes = await fetch(`${appSrv.base}/api/academy/courses/${expCourse.id}/export`, {
        headers: { cookie: adminCookie, 'Accept-Encoding': 'gzip, br' },
      })
      assert.equal(customCourseZipRes.status, 200)
      assert.equal(customCourseZipRes.headers.get('content-type'), 'application/zip')
      const customCourseUnzipped = unzipSync(new Uint8Array(await customCourseZipRes.arrayBuffer()))
      assert.ok(customCourseUnzipped['README.md'], '定制课程 ZIP 应包含 README.md')
      const customReadme = new TextDecoder('utf-8').decode(customCourseUnzipped['README.md'])
      assert.ok(customReadme.includes(expCourse.title))
      assert.ok(customReadme.includes(expCourse.description))
      assert.ok(customReadme.includes('./assets/ch1-assets-consistency.png'))
      const customChapterMds = Object.keys(customCourseUnzipped)
        .filter((k) => /^\d{2}-.+\.md$/.test(k))
        .sort()
      assert.equal(customChapterMds.length, 2)
      for (const chMdName of customChapterMds) {
        assert.ok(customReadme.includes(`./${chMdName}`), `README.md 应链接到 ./${chMdName}`)
      }
      // 去重：复用资源只存在 1 份
      assert.equal(
        Object.keys(customCourseUnzipped).filter((k) => k === 'assets/ch1-assets-consistency.png').length,
        1,
      )
      assert.equal(
        Object.keys(customCourseUnzipped).filter((k) => k === `assets/${upPng.filename}`).length,
        1,
      )

      // 清理临时测试课程
      const delExpCourse = await fetch(`${appSrv.base}/api/academy/courses/${expCourse.id}`, {
        method: 'DELETE',
        headers: { cookie: adminCookie },
      })
      assert.equal(delExpCourse.status, 200)
    })

    // 14. 整套默认课程导出 ZIP 验证（11 章 + README.md 目录索引 + 全量去重 assets/）
    await test('整套默认课程导出 ZIP：包含 README.md 目录索引、01..11 全部章节 Markdown 与去重后的真实媒体资产', async () => {
      const res = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/export`, {
        headers: { cookie: adminCookie, 'Accept-Encoding': 'gzip, br' },
      })
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('content-type'), 'application/zip')
      assert.equal(res.headers.get('content-encoding'), null)
      const disp = res.headers.get('content-disposition') || ''
      assert.ok(disp.startsWith('attachment; filename="'))
      assert.ok(disp.includes("filename*=UTF-8''"))
      assert.ok(disp.includes(encodeURIComponent('AI-漫剧创作全流程实战课.zip')))

      const zipBuf = Buffer.from(await res.arrayBuffer())
      assert.equal(zipBuf[0], 0x50)
      assert.equal(zipBuf[1], 0x4b)

      const unzipped = unzipSync(new Uint8Array(zipBuf))
      const allKeys = Object.keys(unzipped)
      assert.ok(unzipped['README.md'], '整课 ZIP 必须包含 README.md')

      const readmeText = new TextDecoder('utf-8').decode(unzipped['README.md'])
      assert.ok(readmeText.includes(`# ${DEFAULT_ACADEMY_COURSE.title}`))
      assert.ok(readmeText.includes(DEFAULT_ACADEMY_COURSE.description))
      assert.ok(readmeText.includes('./assets/ch1-assets-consistency.png'))
      assert.ok(!readmeText.includes('/academy-media/'), 'README.md 不得残留未改写的 /academy-media/')

      const chapterMdFiles = allKeys.filter((k) => /^\d{2}-.+\.md$/.test(k)).sort()
      assert.equal(chapterMdFiles.length, 11, `默认课程应导出 11 个章节 Markdown，实际：${chapterMdFiles.length}`)
      assert.ok(chapterMdFiles[0].startsWith('01-'))
      assert.ok(chapterMdFiles[10].startsWith('11-'))

      const referencedAssets = new Set()
      for (const chFile of chapterMdFiles) {
        assert.ok(readmeText.includes(`./${chFile}`), `README.md 必须包含相对链接 ./${chFile}`)
        const chText = new TextDecoder('utf-8').decode(unzipped[chFile])
        assert.ok(chText.length > 500, `${chFile} 内容不应为空`)
        assert.ok(!chText.includes('](/academy-media/'), `${chFile} 不得残留未改写的 /academy-media/ 链接`)
        assert.ok(!chText.includes('](/api/academy/uploads/'), `${chFile} 不得残留未改写的 /api/academy/uploads/ 链接`)
        for (const m of chText.matchAll(/\.\/assets\/([A-Za-z0-9._-]+)/g)) {
          referencedAssets.add(`assets/${m[1]}`)
        }
      }

      const assetEntries = allKeys.filter((k) => k.startsWith('assets/'))
      assert.ok(assetEntries.length >= 60, `整课应打包至少 60 个去重后的媒体资产，实际：${assetEntries.length}`)
      for (const refAsset of referencedAssets) {
        assert.ok(unzipped[refAsset], `章节引用的 ${refAsset} 必须存在于 ZIP 中`)
        assert.ok(unzipped[refAsset].byteLength > 0, `${refAsset} 字节必须非空`)
      }
      // 核对代表性图/音/视频与磁盘字节完全一致
      for (const sample of ['ch1-assets-consistency.png', 'ch2-pos.mp3', 'ch3-1-t2i.mp4', 'ch11-3-skill-video.mp4']) {
        const diskBuf = fs.readFileSync(path.resolve(process.cwd(), 'public/academy-media', sample))
        assert.equal(
          Buffer.compare(Buffer.from(unzipped[`assets/${sample}`]), diskBuf),
          0,
          `assets/${sample} 字节必须与磁盘原文件完全一致`,
        )
      }
    })

    await test('存量旧第 1 章数据库记录（含历史 1.2 图注变体且不含 1.9）启动迁移后必含 1.9 与 ch1-9-costume-library', async () => {
      const legacyDbPath = path.join(tmpDir, 'v22-ch1-migration', 'billing.sqlite')
      const legacyDb = openBillingDbFile(legacyDbPath)
      const oldTs = '2026-12-30T00:00:00.000Z'
      legacyDb
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE_ID,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          DEFAULT_ACADEMY_COURSE.reward_credits,
          DEFAULT_ACADEMY_COURSE.duration_days,
          oldTs,
          oldTs,
        )
      const legacyCh1VariantMd = LEGACY_V22_SINGLE_SOURCE_CHAPTER_CONTENT_MD['ch-01-visual-consistency'].replace(
        '![1.2 蓝豆芽场景精修 v2.0 实拍：「霓虹雨夜猫咖」图钉/框选/涂抹局改、雨夜霓虹预设与 Before/After 卷帘对比](/academy-media/ch1-2-scene-refine-ui.png)',
        '![1.2 场景标注精修实拍：「霓虹雨夜猫咖」多处图钉/框选标注、雨夜霓虹预设与 Before/After 卷帘对比](/academy-media/ch1-2-scene-refine-ui.png)',
      )
      assert.ok(!legacyCh1VariantMd.includes('## 1.9 '), '夹具旧第 1 章不应包含 1.9')
      assert.ok(!legacyCh1VariantMd.includes('ch1-9-costume-library'), '夹具旧第 1 章不应包含 ch1-9-costume-library')

      legacyDb
        .prepare(
          `INSERT INTO academy_chapters
           (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
            media_json, showcase_media_json, good_example_json, bad_example_json,
            positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
           VALUES (?, ?, 1, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
        )
        .run(
          'ch-01-visual-consistency',
          DEFAULT_ACADEMY_COURSE_ID,
          '1. 视觉一致性',
          '角色四视图、场景全景、道具三视图与音色统一',
          legacyCh1VariantMd,
          oldTs,
          oldTs,
        )

      const res = upgradeLegacyDefaultChapters(legacyDb)
      assert.ok(res.upgradedIds.includes('ch-01-visual-consistency'), '存量旧第 1 章必须被自动平滑升级')
      const after = legacyDb
        .prepare('SELECT summary, content_md FROM academy_chapters WHERE id = ?')
        .get('ch-01-visual-consistency')
      assert.ok(after.content_md.includes('## 1.9 服装设定、可视化微调与角色虚拟试穿'), '迁移后第 1 章必含 1.9 服装小节')
      assert.ok(after.content_md.includes('/academy-media/ch1-9-costume-library.png'), '迁移后第 1 章必含 ch1-9-costume-library.png')
      assert.ok(after.content_md.includes('/academy-media/ch1-9-costume-refine-ui.png'), '迁移后第 1 章必含 ch1-9-costume-refine-ui.png')
      assert.ok(after.content_md.includes('/academy-media/ch1-9-costume-tryon-ui.png'), '迁移后第 1 章必含 ch1-9-costume-tryon-ui.png')

      // 二次调用必须严格幂等
      const resAgain = upgradeLegacyDefaultChapters(legacyDb)
      assert.equal(resAgain.upgradedCount, 0, '迁移后重复调用必须 0 更新')
    })

    await test('存量旧库第 6 章（缺 6.4 离线 DWPose 骨骼提取）启动时自动平滑迁移且幂等', async () => {
      const legacyCh6DbPath = path.join(tmpDir, 'legacy-ch6-missing-64', 'billing.sqlite')
      const legacyCh6Db = openBillingDbFile(legacyCh6DbPath)
      const oldTs = '2026-12-30T10:00:00.000Z'
      legacyCh6Db
        .prepare(
          `INSERT INTO academy_courses
           (id, title, subtitle, description, cover_url, reward_credits, duration_days, sort_order, published, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, 30, 1, 1, ?, ?)`,
        )
        .run(
          DEFAULT_ACADEMY_COURSE_ID,
          DEFAULT_ACADEMY_COURSE.title,
          DEFAULT_ACADEMY_COURSE.subtitle,
          DEFAULT_ACADEMY_COURSE.description,
          DEFAULT_ACADEMY_COURSE.cover_url,
          oldTs,
          oldTs,
        )

      const ch6Latest = DEFAULT_ACADEMY_CHAPTERS.find((c) => c.id === 'ch-06-depth-motion-ref')
      assert.ok(ch6Latest, '必须存在默认第 6 章')
      const legacyCh6Md = ch6Latest.content_md.split('\n\n## 6.4 离线 DWPose 骨骼提取')[0]
      assert.ok(!legacyCh6Md.includes('## 6.4 '), '夹具旧第 6 章不应包含 6.4')
      assert.ok(!legacyCh6Md.includes('ch6-dwpose-demo.mp4'), '夹具旧第 6 章不应包含 ch6-dwpose-demo.mp4')

      legacyCh6Db
        .prepare(
          `INSERT INTO academy_chapters
           (id, course_id, sort_order, title, summary, content_md, prompt_text, prompts_json,
            media_json, showcase_media_json, good_example_json, bad_example_json,
            positive_examples_json, negative_examples_json, cases_json, published, created_at, updated_at)
           VALUES (?, ?, 6, ?, ?, ?, '', '[]', '[]', '[]', 'null', 'null', '[]', '[]', '[]', 1, ?, ?)`,
        )
        .run(
          'ch-06-depth-motion-ref',
          DEFAULT_ACADEMY_COURSE_ID,
          '6. 深度动作参考',
          '参考视频采集、Depth Anything V2 深度捕捉与动作复现',
          legacyCh6Md,
          oldTs,
          oldTs,
        )

      const res = upgradeLegacyDefaultChapters(legacyCh6Db)
      assert.ok(res.upgradedIds.includes('ch-06-depth-motion-ref'), '存量旧第 6 章必须被自动平滑升级')
      const after = legacyCh6Db
        .prepare('SELECT summary, content_md FROM academy_chapters WHERE id = ?')
        .get('ch-06-depth-motion-ref')
      assert.equal(after.summary, '参考视频采集、Depth Anything V2 深度捕捉、离线 DWPose 骨骼提取与动作复现')
      assert.ok(after.content_md.includes('## 6.4 离线 DWPose 骨骼提取：0 积分抽全身 133 点动作骨架'), '迁移后第 6 章必含 6.4 DWPose 小节')
      assert.ok(after.content_md.includes('/academy-media/ch6-dwpose-ui.png'), '迁移后第 6 章必含 ch6-dwpose-ui.png')
      assert.ok(after.content_md.includes('/academy-media/ch6-dwpose-compare.png'), '迁移后第 6 章必含 ch6-dwpose-compare.png')
      assert.ok(after.content_md.includes('/academy-media/ch6-dwpose-demo.mp4'), '迁移后第 6 章必含 ch6-dwpose-demo.mp4')

      // 二次调用必须严格幂等
      const resAgain = upgradeLegacyDefaultChapters(legacyCh6Db)
      assert.equal(resAgain.upgradedCount, 0, '迁移后重复调用必须 0 更新')
    })

    // 25. 存量第 1 章（含 1.9 但不含 1.5～1.8 多宫格单格微调与新图）自动平滑升级 + 幂等与管理员编辑保护
    await test('存量第 1 章缺失 1.5～1.8 多宫格单格微调段落与新图时自动平滑升级，且管理员手改受保护', async () => {
      const legacyCh1DbPath = path.join(tmpDir, 'state', 'data', 'legacy-ch1-grid-refine.sqlite')
      const legacyCh1Db = openBillingDbFile(legacyCh1DbPath)
      ensureAcademySeeded(legacyCh1Db)

      const latestCh1 = DEFAULT_ACADEMY_CHAPTERS.find((c) => c.id === 'ch-01-visual-consistency')
      assert.ok(latestCh1, '默认第 1 章必须存在')
      assert.ok(
        (latestCh1.content_md.match(/### 蓝豆芽实战改善：用分镜多宫格单格微调一键修复/g) || []).length === 4,
        '第 1 章 1.5～1.8 四个小节必须各包含 1 个多宫格单格微调实战改善子段落',
      )
      assert.ok(
        latestCh1.content_md.includes('/academy-media/ch1-grid-panel-refine-presets-ui.png'),
        '第 1 章必须嵌入 ch1-grid-panel-refine-presets-ui.png 实拍图',
      )

      // 模拟旧库第 1 章（去掉 4 个实战改善子段落与新图）
      const oldCh1Md = latestCh1.content_md
        .replace(/\n### 蓝豆芽实战改善：用分镜多宫格单格微调一键修复[\s\S]*?(?=\n## 1\.(?:6|7|8|9) )/g, '')
      assert.ok(!oldCh1Md.includes('/academy-media/ch1-grid-panel-refine-presets-ui.png'))
      assert.ok(!oldCh1Md.includes('蓝豆芽实战改善：用分镜多宫格单格微调一键修复'))
      assert.ok(oldCh1Md.endsWith('最能锁死主角五官、发型与下半身连贯性。'))

      legacyCh1Db
        .prepare('UPDATE academy_chapters SET content_md = ? WHERE id = ?')
        .run(oldCh1Md, 'ch-01-visual-consistency')

      const res = upgradeLegacyDefaultChapters(legacyCh1Db)
      assert.ok(res.upgradedIds.includes('ch-01-visual-consistency'), '存量旧第 1 章必须自动平滑升级')
      const after = legacyCh1Db
        .prepare('SELECT content_md FROM academy_chapters WHERE id = ?')
        .get('ch-01-visual-consistency')
      assert.ok(after.content_md.includes('/academy-media/ch1-grid-panel-refine-presets-ui.png'))
      assert.equal(
        (after.content_md.match(/### 蓝豆芽实战改善：用分镜多宫格单格微调一键修复/g) || []).length,
        4,
      )

      // 再次调用严格幂等
      const resAgain = upgradeLegacyDefaultChapters(legacyCh1Db)
      assert.equal(resAgain.upgradedCount, 0, '迁移后重复调用必须 0 更新')

      // 管理员手工编辑后的第 1 章绝不被覆盖
      const customMd = `${oldCh1Md}\n\n管理员自定义补充说明。`
      legacyCh1Db
        .prepare('UPDATE academy_chapters SET content_md = ? WHERE id = ?')
        .run(customMd, 'ch-01-visual-consistency')
      const protectedRes = upgradeLegacyDefaultChapters(legacyCh1Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改第 1 章绝不可被覆盖')
    })

    // 26. 存量第 2 章缺失 2.6 演唱版主题曲试听音频时自动平滑升级 + 幂等与管理员编辑保护
    await test('存量第 2 章缺失 2.6 演唱版主题曲试听音频时自动平滑升级，且管理员手改受保护', async () => {
      const legacyCh2DbPath = path.join(tmpDir, 'state', 'data', 'legacy-ch2-vocal-theme.sqlite')
      const legacyCh2Db = openBillingDbFile(legacyCh2DbPath)
      ensureAcademySeeded(legacyCh2Db)

      const latestCh2 = DEFAULT_ACADEMY_CHAPTERS.find((c) => c.id === 'ch-02-dialogue-audio')
      assert.ok(latestCh2, '默认第 2 章必须存在')
      assert.ok(
        latestCh2.content_md.includes('/academy-media/ch2-6-theme-song-vocal.mp3'),
        '第 2 章必须嵌入 ch2-6-theme-song-vocal.mp3 试听音频',
      )

      // 模拟旧库第 2 章（不含 ch2-6-theme-song-vocal.mp3 试听音频）
      const oldCh2Md = latestCh2.content_md.replace(
        /### 实战案例：《赛博猫咖大劫案》OP 主题曲《霓虹猫爪追击令》真实演唱版试听与 Suno 参数配置[\s\S]*?复制复现同款 OP 质感：/,
        '### 实战案例：《赛博猫咖大劫案》OP 主题曲《霓虹猫爪追击令》结构化歌词与 Suno 演唱配置\n\n下方歌词与曲风配置可直接一键复制填入 Suno V6.1「带词演唱模式」（关闭纯音乐开关，声线选 `Female` 少女元气女声）：',
      )
      assert.ok(!oldCh2Md.includes('/academy-media/ch2-6-theme-song-vocal.mp3'))
      assert.ok(oldCh2Md.endsWith('实现全剧主题旋律不断档、台词字字清晰的专业剧集混音质感。'))

      legacyCh2Db
        .prepare('UPDATE academy_chapters SET content_md = ? WHERE id = ?')
        .run(oldCh2Md, 'ch-02-dialogue-audio')

      const res = upgradeLegacyDefaultChapters(legacyCh2Db)
      assert.ok(res.upgradedIds.includes('ch-02-dialogue-audio'), '存量旧第 2 章必须自动平滑升级')
      const after = legacyCh2Db
        .prepare('SELECT content_md FROM academy_chapters WHERE id = ?')
        .get('ch-02-dialogue-audio')
      assert.ok(after.content_md.includes('/academy-media/ch2-6-theme-song-vocal.mp3'))

      // 再次调用严格幂等
      const resAgain = upgradeLegacyDefaultChapters(legacyCh2Db)
      assert.equal(resAgain.upgradedCount, 0, '迁移后重复调用必须 0 更新')

      // 管理员手工编辑后的第 2 章绝不被覆盖
      const customMd = `${oldCh2Md}\n\n管理员自定义补充说明。`
      legacyCh2Db
        .prepare('UPDATE academy_chapters SET content_md = ? WHERE id = ?')
        .run(customMd, 'ch-02-dialogue-audio')
      const protectedRes = upgradeLegacyDefaultChapters(legacyCh2Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改第 2 章绝不可被覆盖')
    })

    // 27. 旧库第 2 章仍含 2.7（ch2-7-three-track-mix.mp4 / ## 2.7）时启动迁移自动平滑移除 2.7 + 幂等与管理员手改保护
    await test('旧库第 2 章含 2.7 时启动迁移后自动平滑移除 2.7，且管理员手改受保护', async () => {
      const legacyCh2With27DbPath = path.join(tmpDir, 'state', 'data', 'legacy-ch2-with-27.sqlite')
      const legacyCh2With27Db = openBillingDbFile(legacyCh2With27DbPath)
      ensureAcademySeeded(legacyCh2With27Db)

      const latestCh2 = DEFAULT_ACADEMY_CHAPTERS.find((c) => c.id === 'ch-02-dialogue-audio')
      assert.ok(latestCh2, '默认第 2 章必须存在')
      assert.ok(!latestCh2.content_md.includes('## 2.7 '), '最新第 2 章不得包含 2.7')
      assert.ok(!latestCh2.content_md.includes('ch2-7-three-track-mix.mp4'), '最新第 2 章不得引用 ch2-7-three-track-mix.mp4')

      // 模拟旧库第 2 章（包含 2.7 小节、ch2-7-three-track-mix.mp4 与旧 summary）
      const oldCh2With27Md = `${latestCh2.content_md}\n\n## 2.7 声画合流三轨混音实战（人声 100% / SFX 70% / BGM 30%）\n\n[video:2.7 声画合流三轨混音前后对比示范](/academy-media/ch2-7-three-track-mix.mp4)\n\n> **避坑提醒**：牢记 **100% 人声 / 70% 音效 / 30% BGM** 黄金法则，三步就能把 AI 漫剧听感拉齐到院线番剧水准。`
      legacyCh2With27Db
        .prepare('UPDATE academy_chapters SET summary = ?, content_md = ? WHERE id = ?')
        .run('音色库配音、字幕时间轴、BGM 配乐、环境音效与三轨混音', oldCh2With27Md, 'ch-02-dialogue-audio')

      const res = upgradeLegacyDefaultChapters(legacyCh2With27Db)
      assert.ok(res.upgradedIds.includes('ch-02-dialogue-audio'), '含 2.7 的旧第 2 章必须自动平滑升级')
      const after = legacyCh2With27Db
        .prepare('SELECT summary, content_md FROM academy_chapters WHERE id = ?')
        .get('ch-02-dialogue-audio')
      assert.equal(after.summary, latestCh2.summary)
      assert.ok(!after.content_md.includes('## 2.7 '), '迁移后第 2 章必须移除 2.7 小节')
      assert.ok(!after.content_md.includes('ch2-7-three-track-mix.mp4'), '迁移后第 2 章必须移除 ch2-7-three-track-mix.mp4 引用')

      // 再次调用严格幂等
      const resAgain = upgradeLegacyDefaultChapters(legacyCh2With27Db)
      assert.equal(resAgain.upgradedCount, 0, '迁移后重复调用必须 0 更新')

      // 管理员手工编辑后的第 2 章绝不被覆盖
      const customMd = `${oldCh2With27Md}\n\n管理员自定义补充说明。`
      legacyCh2With27Db
        .prepare('UPDATE academy_chapters SET content_md = ? WHERE id = ?')
        .run(customMd, 'ch-02-dialogue-audio')
      const protectedRes = upgradeLegacyDefaultChapters(legacyCh2With27Db)
      assert.equal(protectedRes.upgradedCount, 0, '管理员手改第 2 章绝不可被覆盖')
    })

    console.log(`\nALL PASSED (${passed} checks)`)
  } finally {
    if (appSrv) await closeServer(appSrv.server)
    for (const [k, v] of Object.entries(origEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error('\nFAILED:', err)
  process.exit(1)
})
