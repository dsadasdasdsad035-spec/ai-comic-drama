/**
 * 计费库建表与默认配置
 * 跑法：node verify-billing-db.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openBillingDbFile, billingDbPath } from './server/billing/db.mjs'
import { getBillingSettings } from './server/billing/settings.mjs'
import { openBillingDb } from './server/billing/db.mjs'

let bad = 0
const check = (name, cond, extra = '') => {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' | ' + extra : ''}`)
  if (!cond) bad++
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-bill-'))
const file = path.join(dir, 'billing.sqlite')
process.env.BILLING_DB_PATH = file

const d1 = openBillingDbFile(file)
check('首次打开', Boolean(d1))
const d2 = openBillingDbFile(file)
check('二次打开', Boolean(d2))

openBillingDbFile(file)
const s = getBillingSettings()
check('billing_enabled 默认强制 true', s.billing_enabled === true)
check('signup_bonus 20', s.signup_bonus_credits === 20)
check('六档充值（含 0.1 元档）', s.recharge_packs?.length === 6)
check(
  'mini 0.1 元 0.1 积分且零赠送',
  s.recharge_packs?.[0]?.id === 'mini' &&
    s.recharge_packs?.[0]?.price_cny === 0.1 &&
    s.recharge_packs?.[0]?.credits_total === 0.1 &&
    s.recharge_packs?.[0]?.credits_bonus === 0,
)
check(
  '全部默认档位等额且零赠送',
  Array.isArray(s.recharge_packs) &&
    s.recharge_packs.every((p) => p.credits_total === p.price_cny && p.credits_bonus === 0),
  JSON.stringify(s.recharge_packs),
)

// 模拟存量老库（缺 0.1 元档且旧档含赠额与非等额积分）再次打开时自动幂等同步为等额零赠送
const legacyPacks = [
  { id: 'starter', title: '体验包', price_cny: 72.5, credits_total: 100, credits_bonus: 0, enabled: true },
  { id: 'standard', title: '标准包', price_cny: 181.25, credits_total: 260, credits_bonus: 10, enabled: true },
  { id: 'pro', title: '专业包', price_cny: 362.5, credits_total: 550, credits_bonus: 50, enabled: true },
  { id: 'business', title: '商业包', price_cny: 725, credits_total: 1200, credits_bonus: 200, enabled: true },
  { id: 'enterprise', title: '企业包', price_cny: 3625, credits_total: 6500, credits_bonus: 1500, enabled: true },
]
d2.prepare('UPDATE billing_settings SET json = ? WHERE id = 1').run(JSON.stringify({ ...s, recharge_packs: legacyPacks }))
openBillingDbFile(file)
const migrated = getBillingSettings()
check('老库自动补齐 0.1 元档', migrated.recharge_packs?.length === 6 && migrated.recharge_packs?.[0]?.id === 'mini')
check(
  '老库全部档位自动同步为等额零赠送',
  Array.isArray(migrated.recharge_packs) &&
    migrated.recharge_packs.every((p) => p.credits_total === p.price_cny && p.credits_bonus === 0),
  JSON.stringify(migrated.recharge_packs),
)

// 再次打开保持幂等
openBillingDbFile(file)
const migratedAgain = getBillingSettings()
check(
  '二次重启幂等保持等额零赠送',
  migratedAgain.recharge_packs?.length === 6 &&
    migratedAgain.recharge_packs.every((p) => p.credits_total === p.price_cny && p.credits_bonus === 0),
)

process.exit(bad ? 1 : 0)