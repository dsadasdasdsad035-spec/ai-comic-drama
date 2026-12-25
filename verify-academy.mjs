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
import { DEFAULT_ACADEMY_COURSE_ID } from './server/academy.mjs'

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

      // 新增章节（带完整 JSON 字段）
      const createChRes = await fetch(`${appSrv.base}/api/academy/courses/${createdCourse.id}/chapters`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie: adminCookie },
        body: JSON.stringify({
          title: '第 1 节：爆款封面与首帧钩子',
          summary: '打造高点击率漫剧封面与开篇首帧',
          contentMd: '## 实操要点\n1. 高对比度构图\n2. 冲突前置',
          prompts: [{ id: 'p1', title: '封面提示词', prompt: '电影级国漫海报构图，强对比光影' }],
          showcaseMedia: [{ id: 'm1', type: 'image', title: '封面样图', url: '/generated/demo.png' }],
          positiveExamples: [{ title: '好封面', prompt: '焦点明确', highlights: ['主体突出'] }],
          negativeExamples: [{ title: '差封面', prompt: '元素杂乱', pitfalls: ['看不清主角'] }],
          cases: [
            {
              id: 'c1',
              title: '百万播放封面案例',
              videoUrl: '/videos/demo.mp4',
              prompt: '雨夜悬疑首帧',
              refImages: ['/generated/ref1.png'],
              refAudioUrl: '/voices/ref1.mp3',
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
      assert.equal(createdCh.goodExample.title, '好封面')
      assert.equal(createdCh.badExample.title, '差封面')
      assert.equal(createdCh.cases[0].videoUrl, '/videos/demo.mp4')

      // 修改章节（经 /api/academy/courses/:cid/chapters/:chid）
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
