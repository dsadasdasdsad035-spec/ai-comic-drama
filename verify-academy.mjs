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

import { openBillingDbFile, getBillingDb } from './server/billing/db.mjs'
import { registerUser } from './server/billing/auth.mjs'
import { creditWallet, getWalletSummary, holdCredits, releaseHold, settleFromHold } from './server/billing/wallet.mjs'
import {
  DEFAULT_ACADEMY_CHAPTERS,
  DEFAULT_ACADEMY_COURSE,
  DEFAULT_ACADEMY_COURSE_ID,
  ensureAcademySeeded,
  normalizeCaseList,
  normalizeMediaList,
  normalizeSectionKey,
  upgradeLegacyDefaultChapters,
} from './server/academy.mjs'
import { createStaticHandler } from './server/static-serve.mjs'

const EXPECTED_CHAPTER_SUBHEADINGS = {
  'ch-01-visual-consistency': [
    '## 1.1 角色一致性（四视图与锚点）',
    '## 1.2 场景一致性（场景图 / 全局图 / 全景图）',
    '## 1.3 道具一致性（道具三视图）',
    '## 1.4 角色音色一致性',
  ],
  'ch-02-dialogue-audio': [
    '## 2.1 台词风格与角色对齐',
    '## 2.2 角色音色批量配音一致性',
    '## 2.3 字幕时间轴与口型同步',
  ],
  'ch-03-video-pipeline': [
    '## 3.1 文生图（定调首帧）',
    '## 3.2 文生视频',
    '## 3.3 图生视频（首尾帧锁定）',
    '## 3.4 多模态参考（图 / 音 / 视频协同）',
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
  ],
  'ch-06-depth-motion-ref': [
    '## 6.1 线上 / 抖音参考视频采集（DKT / yt-dlp）',
    '## 6.2 深度捕捉（Depth Anything V2 保留动作）',
    '## 6.3 深度动作视频反哺生成',
  ],
  'ch-07-scene-3d-director': [
    '## 7.1 自建 3D 素材（Sculta / Blender）',
    '## 7.2 场景布局与人物站位',
    '## 7.3 导演台机位取景与参考生图 / 生视频',
  ],
}

const EXPECTED_CHAPTER_SECTION_KEYS = {
  'ch-01-visual-consistency': ['1.1', '1.2', '1.3', '1.4'],
  'ch-02-dialogue-audio': ['2.1', '2.2', '2.3'],
  'ch-03-video-pipeline': ['3.1', '3.2', '3.3', '3.4'],
  'ch-04-director-camera': ['4.1', '4.2', '4.3', '4.4'],
  'ch-05-scriptwriting': ['5.1', '5.2', '5.3'],
  'ch-06-depth-motion-ref': ['6.1', '6.2', '6.3'],
  'ch-07-scene-3d-director': ['7.1', '7.2', '7.3'],
}

function extractH2Headings(markdown) {
  return String(markdown || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^##\s+/.test(line))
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
  console.log('=== 学院（Academy）后端 4 表 / 7 大章节 / 防刷 / 1 积分奖励闭环验证 ===')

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

    // 1. 4 张表幂等建表 + 预置 7 大章节完整加载
    await test('billing.sqlite 4 张学院表完整创建且预置默认主课程与 7 大核心章节', async () => {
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
      assert.equal(course.chapterCount, 7)

      const detailRes = await fetch(`${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}`)
      assert.equal(detailRes.status, 200)
      const detailJson = await detailRes.json()
      assert.equal(detailJson.ok, true)
      assert.equal(detailJson.chapters.length, 7)
      defaultChapters = detailJson.chapters

      const expectedKeywords = [
        '视觉与一致性',
        '台词、字幕与音频一致性',
        '视频生成全链路',
        '导演转场与分镜运镜',
        '剧本创作',
        '深度动作参考视频',
        '场景三维与导演台',
      ]
      for (let i = 0; i < 7; i++) {
        const ch = defaultChapters[i]
        assert.equal(ch.sortOrder, i + 1)
        assert.ok(ch.title.includes(expectedKeywords[i]), `第 ${i + 1} 章标题应含「${expectedKeywords[i]}」`)
        assert.ok(ch.summary.length >= 15, `第 ${i + 1} 章应有清晰简介`)
        assert.ok(ch.contentMd.length >= 100, `第 ${i + 1} 章应有丰富中文教程正文`)
        assert.ok(ch.promptText.length >= 20, `第 ${i + 1} 章应有标准可复制提示词`)
        assert.ok(Array.isArray(ch.prompts) && ch.prompts.length >= 1, `第 ${i + 1} 章 prompts_json 不得为空`)
        assert.ok(Array.isArray(ch.showcaseMedia) && ch.showcaseMedia.length >= 1, `第 ${i + 1} 章 showcase_media_json 不得为空`)
        assert.ok(Array.isArray(ch.positiveExamples) && ch.positiveExamples.length >= 1, `第 ${i + 1} 章 positive_examples_json 不得为空`)
        assert.ok(Array.isArray(ch.negativeExamples) && ch.negativeExamples.length >= 1, `第 ${i + 1} 章 negative_examples_json 不得为空`)
        assert.ok(ch.goodExample && ch.goodExample.title, `第 ${i + 1} 章 goodExample 不得为空`)
        assert.ok(ch.badExample && ch.badExample.title, `第 ${i + 1} 章 badExample 不得为空`)
        assert.ok(Array.isArray(ch.cases) && ch.cases.length >= 1 && ch.cases[0].prompt, `第 ${i + 1} 章 cases_json 不得为空`)

        const expectedH2 = EXPECTED_CHAPTER_SUBHEADINGS[ch.id]
        assert.ok(Array.isArray(expectedH2) && expectedH2.length >= 3, `第 ${i + 1} 章应配置二级小标题断言`)
        const actualH2 = extractH2Headings(ch.contentMd)
        assert.deepEqual(
          actualH2,
          expectedH2,
          `第 ${i + 1} 章（${ch.id}）二级小标题应与细拆规范精确一致`,
        )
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
      assert.equal(jOk.totalChapters, 7)
      assert.equal(jOk.courseCompleted, false)
      assert.equal(jOk.rewardGranted, false)
    })

    // 4. 全部 7 章完成后自动发放 1 积分 & 重复提交 / 重学绝不重复发奖（终身幂等）
    await test('完成全部 7 章自动发放 1 积分，重复提交与重学再次完课绝不重复发放（终身幂等）', async () => {
      const balBefore = getWalletSummary(memberA.userId).balance_micro

      // 第 2~6 章打勾（其中第 2 章顺便验证 PRD 5.2 兼容路径 /api/academy/chapters/:chapterId/complete）
      const rCh2 = await fetch(`${appSrv.base}/api/academy/chapters/${defaultChapters[1].id}/complete`, {
        method: 'POST',
        headers: { cookie: cookieA },
      })
      assert.equal(rCh2.status, 200)
      const jCh2 = await rCh2.json()
      assert.equal(jCh2.completedCount, 2)
      assert.equal(jCh2.rewardGranted, false)

      for (let i = 2; i < 6; i++) {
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

      // 第 7 章打勾 -> 完课 + 自动发放 1 积分
      const rLast = await fetch(
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[6].id}/complete`,
        { method: 'POST', headers: { cookie: cookieA } },
      )
      assert.equal(rLast.status, 200)
      const jLast = await rLast.json()
      assert.equal(jLast.ok, true)
      assert.equal(jLast.completed, true)
      assert.equal(jLast.completedCount, 7)
      assert.equal(jLast.totalChapters, 7)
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
        `${appSrv.base}/api/academy/courses/${DEFAULT_ACADEMY_COURSE_ID}/chapters/${defaultChapters[6].id}/complete`,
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

      // 应自动升级的 4 章：1, 2, 4, 7（同时升级正文二级小标题与真实 /academy-media/* 媒体路径）
      for (const upgradedId of [
        'ch-01-visual-consistency',
        'ch-02-dialogue-audio',
        'ch-04-director-camera',
        'ch-07-scene-3d-director',
      ]) {
        const row = legacyDb
          .prepare('SELECT id, content_md, showcase_media_json, good_example_json, bad_example_json, cases_json FROM academy_chapters WHERE id = ?')
          .get(upgradedId)
        assert.deepEqual(
          extractH2Headings(row.content_md),
          EXPECTED_CHAPTER_SUBHEADINGS[upgradedId],
          `存量旧版章节 ${upgradedId} 应自动升级为带标准 ## 二级小标题的新版正文`,
        )
        const sm = JSON.parse(row.showcase_media_json)
        assert.ok(Array.isArray(sm) && sm.length >= 1 && sm.every((m) => String(m.url || '').startsWith('/academy-media/')),
          `存量旧版章节 ${upgradedId} 升级后应包含真实 /academy-media/* 展示媒体`)
        const goodEx = JSON.parse(row.good_example_json)
        const badEx = JSON.parse(row.bad_example_json)
        assert.ok(String(goodEx.mediaUrl || '').startsWith('/academy-media/'), `存量旧版章节 ${upgradedId} 正例应含真实媒体路径`)
        assert.ok(String(badEx.mediaUrl || '').startsWith('/academy-media/'), `存量旧版章节 ${upgradedId} 反例应含真实媒体路径`)
        const cs = JSON.parse(row.cases_json)
        assert.ok(Array.isArray(cs) && cs.length >= 1 && String(cs[0].videoUrl || '').startsWith('/academy-media/'),
          `存量旧版章节 ${upgradedId} 案例应含真实媒体路径`)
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

    // 9. 7 大章节真实 /academy-media/* 路径全量存在性 & 无空占位项断言
    await test('7 大章节均填入真实 /academy-media/* 路径、无空占位项且磁盘文件全部真实存在', async () => {
      const publicDir = path.resolve(process.cwd(), 'public')
      const referencedUrls = new Set()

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
        assert.ok(Array.isArray(ch.showcaseMedia) && ch.showcaseMedia.length >= 1, `${ch.id} showcaseMedia 不得为空`)
        for (const [idx, m] of ch.showcaseMedia.entries()) {
          assertValidAcademyUrl(m.url, `${ch.id}.showcaseMedia[${idx}].url`)
        }

        assert.ok(Array.isArray(ch.positiveExamples) && ch.positiveExamples.length >= 1, `${ch.id} positiveExamples 不得为空`)
        for (const [idx, ex] of ch.positiveExamples.entries()) {
          assertValidAcademyUrl(ex.mediaUrl, `${ch.id}.positiveExamples[${idx}].mediaUrl`)
        }
        assertValidAcademyUrl(ch.goodExample?.mediaUrl, `${ch.id}.goodExample.mediaUrl`)

        assert.ok(Array.isArray(ch.negativeExamples) && ch.negativeExamples.length >= 1, `${ch.id} negativeExamples 不得为空`)
        for (const [idx, ex] of ch.negativeExamples.entries()) {
          assertValidAcademyUrl(ex.mediaUrl, `${ch.id}.negativeExamples[${idx}].mediaUrl`)
        }
        assertValidAcademyUrl(ch.badExample?.mediaUrl, `${ch.id}.badExample.mediaUrl`)

        assert.ok(Array.isArray(ch.cases) && ch.cases.length >= 1, `${ch.id} cases 不得为空`)
        for (const [idx, c] of ch.cases.entries()) {
          assertValidAcademyUrl(c.videoUrl, `${ch.id}.cases[${idx}].videoUrl`)
          assert.ok(Array.isArray(c.refImages) && c.refImages.length >= 1, `${ch.id}.cases[${idx}].refImages 不得为空`)
          for (const [rIdx, imgUrl] of c.refImages.entries()) {
            assertValidAcademyUrl(imgUrl, `${ch.id}.cases[${idx}].refImages[${rIdx}]`)
          }
          assertValidAcademyUrl(c.refAudioUrl, `${ch.id}.cases[${idx}].refAudioUrl`)
        }
      }

      const requiredFiles = [
        '/academy-media/ch1-assets-consistency.png',
        '/academy-media/ch1-2-scene-assets.png',
        '/academy-media/ch1-3-prop-assets.png',
        '/academy-media/ch2-voice-timeline.png',
        '/academy-media/ch2-pos.mp3',
        '/academy-media/ch2-neg.mp3',
        '/academy-media/ch2-3-audio-analysis.png',
        '/academy-media/ch3-1-storyboard-hub.png',
        '/academy-media/ch3-video-gen.png',
        '/academy-media/ch4-camera-lens.png',
        '/academy-media/ch4-2-video-breakdown.png',
        '/academy-media/ch4-3-video-edit.png',
        '/academy-media/ch5-1-creative-studio.png',
        '/academy-media/ch5-script-bots.png',
        '/academy-media/ch5-3-project-overview.png',
        '/academy-media/ch6-1-video-import.png',
        '/academy-media/ch6-depth-capture.png',
        '/academy-media/ch6-origin.mp4',
        '/academy-media/ch6-depth.mp4',
        '/academy-media/ch7-1-studio3d-assets.png',
        '/academy-media/ch7-studio3d.png',
        '/academy-media/ch7-3-studio3d-camera.png',
      ]
      for (const reqUrl of requiredFiles) {
        assert.ok(referencedUrls.has(reqUrl), `必须有章节引用核心媒体文件：${reqUrl}`)
      }
    })

    // 9.5 全部 24 个二级小节（1.1–7.3）sectionKey 在 showcase_media 与 cases 中 100% 覆盖 & 规范化函数校验
    await test('全部 24 个二级小节（1.1–7.3）在 showcase_media 与 cases 中 24/24 全覆盖且字段完整', async () => {
      // 纯函数规范化透传 sectionKey / section_key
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

        const chMediaKeys = new Set()
        for (const m of ch.showcaseMedia) {
          assert.ok(typeof m.sectionKey === 'string' && m.sectionKey.trim(), `${ch.id} showcaseMedia 项 ${m.id} 缺少 sectionKey`)
          assert.ok(['image', 'audio', 'video'].includes(m.type), `${ch.id} showcaseMedia 项 ${m.id} type 合法`)
          assert.ok(String(m.title || '').trim().length > 0, `${ch.id} showcaseMedia 项 ${m.id} 必须有 title`)
          assert.ok(String(m.caption || '').trim().length > 0, `${ch.id} showcaseMedia 项 ${m.id} 必须有 caption`)
          assert.ok(expectedKeys.includes(m.sectionKey), `${ch.id} showcaseMedia sectionKey ${m.sectionKey} 应属于本章`)
          chMediaKeys.add(m.sectionKey)
          allCoveredMediaKeys.add(m.sectionKey)
        }

        const chCaseKeys = new Set()
        for (const c of ch.cases) {
          assert.ok(typeof c.sectionKey === 'string' && c.sectionKey.trim(), `${ch.id} cases 项 ${c.id} 缺少 sectionKey`)
          assert.ok(String(c.title || '').trim().length > 0, `${ch.id} cases 项 ${c.id} 必须有 title`)
          assert.ok(String(c.description || '').trim().length > 0, `${ch.id} cases 项 ${c.id} 必须有 description`)
          assert.ok(String(c.prompt || '').trim().length > 0, `${ch.id} cases 项 ${c.id} 必须有 prompt`)
          assert.ok(String(c.videoUrl || '').startsWith('/academy-media/'), `${ch.id} cases 项 ${c.id} 必须有有效 videoUrl`)
          assert.ok(Array.isArray(c.refImages) && c.refImages.length >= 1, `${ch.id} cases 项 ${c.id} 必须有 refImages`)
          assert.ok(expectedKeys.includes(c.sectionKey), `${ch.id} cases sectionKey ${c.sectionKey} 应属于本章`)
          chCaseKeys.add(c.sectionKey)
          allCoveredCaseKeys.add(c.sectionKey)
        }

        for (const sk of expectedKeys) {
          assert.ok(chMediaKeys.has(sk), `${ch.id} 缺少小节 ${sk} 的 showcase_media`)
          assert.ok(chCaseKeys.has(sk), `${ch.id} 缺少小节 ${sk} 的实战案例 cases`)
        }
      }

      assert.equal(totalExpectedKeys, 24, '7 章合计必须精确包含 24 个二级小节')
      assert.equal(allCoveredMediaKeys.size, 24, 'showcase_media 必须 24/24 全覆盖')
      assert.equal(allCoveredCaseKeys.size, 24, 'cases 必须 24/24 全覆盖')
    })

    // 10. 存量 v2 默认章节（已含 ## <n>.1 但媒体为空占位）幂等升级 + 管理员手改媒体受保护
    await test('存量 v2 空媒体占位默认章节可幂等升级为真实 /academy-media/*，管理员手改媒体绝不被覆盖', async () => {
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

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        if (ch.id === 'ch-02-dialogue-audio') {
          // 管理员已上传自定义媒体 URL -> 必须严格保留
          insertV2.run(
            ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, ch.content_md, ch.prompt_text,
            customAdminMedia, customAdminMedia, '{}', '{}', '[]', '[]', '[]', tsOld, tsAdmin,
          )
        } else if (ch.id === 'ch-05-scriptwriting') {
          // 管理员改写了正例标题（即使未填 URL）-> 必须严格保留
          insertV2.run(
            ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, ch.content_md, ch.prompt_text,
            '[]', '[]', customAdminGood, '{}', `[${customAdminGood}]`, '[]', '[]', tsOld, tsAdmin,
          )
        } else {
          // 典型 v2 默认空占位行（含空 url: '' / mediaUrl: '' / videoUrl: ''）
          const placeholderMedia = JSON.stringify([{ id: 'ph-1', type: 'image', title: ch.showcase_media[0].title, url: '' }])
          const placeholderGood = JSON.stringify({ title: ch.positive_examples[0].title, mediaType: 'image', mediaUrl: '' })
          const placeholderBad = JSON.stringify({ title: ch.negative_examples[0].title, mediaType: 'image', mediaUrl: '' })
          const placeholderCases = JSON.stringify([{ id: 'ph-c', title: ch.cases[0].title, videoUrl: '', refImages: [], refAudioUrl: '' }])
          insertV2.run(
            ch.id, ch.course_id, ch.sort_order, ch.title, ch.summary, ch.content_md, ch.prompt_text,
            placeholderMedia, placeholderMedia, placeholderGood, placeholderBad,
            `[${placeholderGood}]`, `[${placeholderBad}]`, placeholderCases, tsOld, tsOld,
          )
        }
      }

      const first = upgradeLegacyDefaultChapters(v2Db)
      assert.equal(first.upgradedCount, 5, '5 个未编辑空占位默认章节应被自动回填媒体')
      assert.ok(!first.upgradedIds.includes('ch-02-dialogue-audio'), '管理员手改媒体 URL 的第 2 章不得被覆盖')
      assert.ok(!first.upgradedIds.includes('ch-05-scriptwriting'), '管理员手改正例标题的第 5 章不得被覆盖')

      const courseAfter = v2Db.prepare('SELECT cover_url FROM academy_courses WHERE id = ?').get(DEFAULT_ACADEMY_COURSE_ID)
      assert.equal(courseAfter.cover_url, DEFAULT_ACADEMY_COURSE.cover_url, '空课程封面应幂等补齐')

      const ch2Row = v2Db.prepare('SELECT showcase_media_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-02-dialogue-audio')
      assert.equal(ch2Row.showcase_media_json, customAdminMedia)
      assert.equal(ch2Row.updated_at, tsAdmin)

      const ch5Row = v2Db.prepare('SELECT good_example_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-05-scriptwriting')
      assert.equal(ch5Row.good_example_json, customAdminGood)
      assert.equal(ch5Row.updated_at, tsAdmin)

      const ch6Row = v2Db.prepare('SELECT showcase_media_json, cases_json FROM academy_chapters WHERE id = ?').get('ch-06-depth-motion-ref')
      const ch6Media = JSON.parse(ch6Row.showcase_media_json)
      assert.ok(ch6Media.some((m) => m.url === '/academy-media/ch6-origin.mp4'))
      assert.ok(ch6Media.some((m) => m.url === '/academy-media/ch6-depth.mp4'))
      const ch6Cases = JSON.parse(ch6Row.cases_json)
      assert.ok(ch6Cases.some((c) => c.sectionKey === '6.1' && c.videoUrl === '/academy-media/ch6-origin.mp4'))
      assert.ok(ch6Cases.some((c) => c.sectionKey === '6.2' && c.videoUrl === '/academy-media/ch6-depth.mp4'))
      assert.ok(ch6Cases.some((c) => c.sectionKey === '6.3' && c.videoUrl === '/academy-media/ch6-depth.mp4'))

      // 二次升级严格幂等
      const second = upgradeLegacyDefaultChapters(v2Db)
      assert.equal(second.upgradedCount, 0)
      assert.deepEqual(second.upgradedIds, [])
    })

    // 10.5 存量 v3（有真实 /academy-media/* 但无 sectionKey 的上一版）幂等升级 + 管理员手改保护
    await test('存量 v3 无 sectionKey 默认章节可幂等升级补齐 24 个 sectionKey，管理员手改内容严格受保护', async () => {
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

      for (const ch of DEFAULT_ACADEMY_CHAPTERS) {
        const mediaJson = ch.id === 'ch-06-depth-motion-ref' ? adminEditedCh6Media : JSON.stringify(v3SeedMedia[ch.id])
        const casesJson = ch.id === 'ch-03-video-pipeline' ? adminEditedCh3Cases : JSON.stringify(v3SeedCases[ch.id])
        const posArr = ch.positive_examples || []
        const negArr = ch.negative_examples || []
        const rowUpdatedAt =
          ch.id === 'ch-03-video-pipeline' || ch.id === 'ch-06-depth-motion-ref' ? tsAdmin : tsAutoUpgraded
        insertV3.run(
          ch.id,
          ch.course_id,
          ch.sort_order,
          ch.title,
          ch.summary,
          ch.content_md,
          ch.prompt_text,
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

      // 首次升级：未人工修改的 5 章（1, 2, 4, 5, 7）自动升级补齐全部 sectionKey；管理员手改的 3, 6 严格保留
      const firstV3 = upgradeLegacyDefaultChapters(v3Db)
      assert.equal(firstV3.upgradedCount, 5, '未手改的 5 个 v3 默认章节应自动升级补齐 sectionKey')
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
          .prepare('SELECT showcase_media_json, cases_json FROM academy_chapters WHERE id = ?')
          .get(upId)
        const sm = JSON.parse(row.showcase_media_json)
        const cs = JSON.parse(row.cases_json)
        const smKeys = new Set(sm.map((x) => x.sectionKey).filter(Boolean))
        const csKeys = new Set(cs.map((x) => x.sectionKey).filter(Boolean))
        for (const sk of EXPECTED_CHAPTER_SECTION_KEYS[upId]) {
          assert.ok(smKeys.has(sk), `v3 升级后 ${upId} showcase_media 必须覆盖 ${sk}`)
          assert.ok(csKeys.has(sk), `v3 升级后 ${upId} cases 必须覆盖 ${sk}`)
        }
      }

      // 保护断言：第 3 章案例 prompt 与第 6 章新增媒体 100% 保持原样
      const ch3After = v3Db.prepare('SELECT cases_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-03-video-pipeline')
      assert.equal(ch3After.cases_json, adminEditedCh3Cases, '管理员在 v3 改写案例 prompt 的第 3 章不得被覆盖')
      assert.equal(ch3After.updated_at, tsAdmin)

      const ch6After = v3Db.prepare('SELECT showcase_media_json, updated_at FROM academy_chapters WHERE id = ?').get('ch-06-depth-motion-ref')
      assert.equal(ch6After.showcase_media_json, adminEditedCh6Media, '管理员在 v3 新增自定义媒体的第 6 章不得被覆盖')
      assert.equal(ch6After.updated_at, tsAdmin)

      // 二次升级严格幂等（0 条更新）
      const snapBefore = v3Db.prepare('SELECT id, showcase_media_json, cases_json, updated_at FROM academy_chapters ORDER BY sort_order').all()
      const secondV3 = upgradeLegacyDefaultChapters(v3Db)
      assert.equal(secondV3.upgradedCount, 0, 'v3 升级后二次调用必须严格幂等（0 条更新）')
      assert.deepEqual(secondV3.upgradedIds, [])
      const snapAfter = v3Db.prepare('SELECT id, showcase_media_json, cases_json, updated_at FROM academy_chapters ORDER BY sort_order').all()
      assert.deepEqual(snapAfter, snapBefore)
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
        // PNG
        const pngRes = await fetch(`${staticSrv.base}/academy-media/ch1-assets-consistency.png`)
        assert.equal(pngRes.status, 200)
        assert.equal(pngRes.headers.get('content-type'), 'image/png')
        assert.ok((pngRes.headers.get('cache-control') || '').includes('max-age='))
        assert.equal(pngRes.headers.get('accept-ranges'), 'bytes')
        const pngBuf = Buffer.from(await pngRes.arrayBuffer())
        assert.equal(
          pngBuf.length,
          fs.statSync(path.resolve(process.cwd(), 'public/academy-media/ch1-assets-consistency.png')).size,
        )

        // MP4 full + 206 Range
        const mp4Size = fs.statSync(path.resolve(process.cwd(), 'public/academy-media/ch6-depth.mp4')).size
        const mp4RangeRes = await fetch(`${staticSrv.base}/academy-media/ch6-depth.mp4`, {
          headers: { Range: 'bytes=0-1023' },
        })
        assert.equal(mp4RangeRes.status, 206)
        assert.equal(mp4RangeRes.headers.get('content-type'), 'video/mp4')
        assert.equal(mp4RangeRes.headers.get('content-range'), `bytes 0-1023/${mp4Size}`)
        assert.equal((await mp4RangeRes.arrayBuffer()).byteLength, 1024)

        // MP3 206 Range + suffix Range
        const mp3Size = fs.statSync(path.resolve(process.cwd(), 'public/academy-media/ch2-pos.mp3')).size
        const mp3RangeRes = await fetch(`${staticSrv.base}/academy-media/ch2-pos.mp3`, {
          headers: { Range: 'bytes=0-511' },
        })
        assert.equal(mp3RangeRes.status, 206)
        assert.equal(mp3RangeRes.headers.get('content-type'), 'audio/mpeg')
        assert.equal(mp3RangeRes.headers.get('content-range'), `bytes 0-511/${mp3Size}`)
        assert.equal((await mp3RangeRes.arrayBuffer()).byteLength, 512)

        const mp3SuffixRes = await fetch(`${staticSrv.base}/academy-media/ch2-pos.mp3`, {
          headers: { Range: 'bytes=-256' },
        })
        assert.equal(mp3SuffixRes.status, 206)
        assert.equal(mp3SuffixRes.headers.get('content-range'), `bytes ${mp3Size - 256}-${mp3Size - 1}/${mp3Size}`)
        assert.equal((await mp3SuffixRes.arrayBuffer()).byteLength, 256)

        // 缺失文件返回 404，不得回退 SPA HTML
        const missRes = await fetch(`${staticSrv.base}/academy-media/nonexistent.mp4`)
        assert.equal(missRes.status, 404)
        const missNoExt = await fetch(`${staticSrv.base}/academy-media/nonexistent`)
        assert.equal(missNoExt.status, 404)
      } finally {
        await closeServer(staticSrv.server)
      }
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
