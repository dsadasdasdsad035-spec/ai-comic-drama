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
check('mini 0.1 元 0.14 积分', s.recharge_packs?.[0]?.id === 'mini' && s.recharge_packs?.[0]?.price_cny === 0.1 && s.recharge_packs?.[0]?.credits_total === 0.14)
check('starter credits 100', s.recharge_packs?.find((p) => p.id === 'starter')?.credits_total === 100)

// 模拟存量老库（仅旧 5 档）再次打开时自动幂等补齐 0.1 元档位
const legacyPacks = s.recharge_packs.filter((p) => p.id !== 'mini')
d2.prepare('UPDATE billing_settings SET json = ? WHERE id = 1').run(JSON.stringify({ ...s, recharge_packs: legacyPacks }))
openBillingDbFile(file)
const migrated = getBillingSettings()
check('老库自动补齐 0.1 元档', migrated.recharge_packs?.length === 6 && migrated.recharge_packs?.[0]?.id === 'mini')

process.exit(bad ? 1 : 0)