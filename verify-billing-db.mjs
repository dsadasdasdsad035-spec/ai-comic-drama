/**
 * 计费库建表与默认配置
 * 跑法：node verify-billing-db.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openBillingDbFile, billingDbPath } from './server/billing/db.mjs'
import { getBillingSettings } from './server/billing/settings.mjs'
import { openBillingDb } from './server/billing/db.mjs'
import { seedPriceCatalogIfEmpty } from './server/billing/price-catalog.mjs'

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

const EXPECTED_PACKS = [
  { id: 'mini', price_cny: 0.1, credits_total: 0.14, credits_bonus: 0 },
  { id: 'starter', price_cny: 70, credits_total: 100, credits_bonus: 0 },
  { id: 'standard', price_cny: 175, credits_total: 250, credits_bonus: 0 },
  { id: 'pro', price_cny: 350, credits_total: 500, credits_bonus: 0 },
  { id: 'business', price_cny: 700, credits_total: 1000, credits_bonus: 0 },
  { id: 'enterprise', price_cny: 3500, credits_total: 5000, credits_bonus: 0 },
]

const matchesExpectedPacks = (packs) =>
  Array.isArray(packs) &&
  packs.length === EXPECTED_PACKS.length &&
  EXPECTED_PACKS.every(
    (exp, i) =>
      packs[i]?.id === exp.id &&
      packs[i]?.price_cny === exp.price_cny &&
      packs[i]?.credits_total === exp.credits_total &&
      packs[i]?.credits_bonus === exp.credits_bonus,
  )

openBillingDbFile(file)
const s = getBillingSettings()
check('billing_enabled 默认强制 true', s.billing_enabled === true)
check('signup_bonus 20', s.signup_bonus_credits === 20)
check('fx_usd_cny 默认 7.00', s.fx_usd_cny === 7)
check('六档充值（含 0.1 元档）', s.recharge_packs?.length === 6)
check(
  'mini 0.1 元 0.14 积分且零赠送',
  s.recharge_packs?.[0]?.id === 'mini' &&
    s.recharge_packs?.[0]?.price_cny === 0.1 &&
    s.recharge_packs?.[0]?.credits_total === 0.14 &&
    s.recharge_packs?.[0]?.credits_bonus === 0,
)
check('全部默认档位按 $1=¥7.00=10 Credits 且零赠送', matchesExpectedPacks(s.recharge_packs), JSON.stringify(s.recharge_packs))

// 1) 模拟存量老库（缺 0.1 元档、旧 7.25 汇率且含赠额）再次打开时自动幂等同步
const legacyPacks = [
  { id: 'starter', title: '体验包', price_cny: 72.5, credits_total: 100, credits_bonus: 0, enabled: true },
  { id: 'standard', title: '标准包', price_cny: 181.25, credits_total: 260, credits_bonus: 10, enabled: true },
  { id: 'pro', title: '专业包', price_cny: 362.5, credits_total: 550, credits_bonus: 50, enabled: true },
  { id: 'business', title: '商业包', price_cny: 725, credits_total: 1200, credits_bonus: 200, enabled: true },
  { id: 'enterprise', title: '企业包', price_cny: 3625, credits_total: 6500, credits_bonus: 1500, enabled: true },
]
d2.prepare('UPDATE billing_settings SET json = ? WHERE id = 1').run(
  JSON.stringify({ ...s, fx_usd_cny: 7.25, recharge_packs: legacyPacks }),
)
openBillingDbFile(file)
const migrated = getBillingSettings()
check('老库自动补齐 0.1 元档', migrated.recharge_packs?.length === 6 && migrated.recharge_packs?.[0]?.id === 'mini')
check('老库 fx_usd_cny 自动同步为 7.00', migrated.fx_usd_cny === 7)
check(
  '老库全部档位自动同步为 6 档 $1=¥7.00=10 Credits 零赠送',
  matchesExpectedPacks(migrated.recharge_packs),
  JSON.stringify(migrated.recharge_packs),
)

// 2) 模拟上一版 1:1 存量库（72.5/72.5 等）再次打开时自动对齐 6 档价格与积分
const prevOneToOnePacks = [
  { id: 'mini', title: '0.1元体验包', price_cny: 0.1, credits_total: 0.1, credits_bonus: 0, enabled: true },
  { id: 'starter', title: '体验包', price_cny: 72.5, credits_total: 72.5, credits_bonus: 0, enabled: true },
  { id: 'standard', title: '标准包', price_cny: 181.25, credits_total: 181.25, credits_bonus: 0, enabled: true },
  { id: 'pro', title: '专业包', price_cny: 362.5, credits_total: 362.5, credits_bonus: 0, enabled: true },
  { id: 'business', title: '商业包', price_cny: 725, credits_total: 725, credits_bonus: 0, enabled: true },
  { id: 'enterprise', title: '企业包', price_cny: 3625, credits_total: 3625, credits_bonus: 0, enabled: true },
]
d2.prepare('UPDATE billing_settings SET json = ? WHERE id = 1').run(
  JSON.stringify({ ...s, fx_usd_cny: 7.25, recharge_packs: prevOneToOnePacks }),
)
openBillingDbFile(file)
const migratedFromOneToOne = getBillingSettings()
check(
  '1:1 存量库自动对齐新 6 档（含 price_cny/credits_total/credits_bonus）',
  matchesExpectedPacks(migratedFromOneToOne.recharge_packs),
  JSON.stringify(migratedFromOneToOne.recharge_packs),
)

// 再次打开保持幂等
openBillingDbFile(file)
const migratedAgain = getBillingSettings()
check('二次重启幂等保持 6 档零赠送', matchesExpectedPacks(migratedAgain.recharge_packs))

// 3) 模拟旧版无 audio_char 的 price_rules 表，初始化迁移后可写入 audio_char 且原数据与索引完整保留
const legacyRulesFile = path.join(dir, 'billing-legacy-price-rules.sqlite')
const rawLegacy = new DatabaseSync(legacyRulesFile)
rawLegacy.exec(`
  CREATE TABLE price_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    capability TEXT NOT NULL CHECK (capability IN ('text', 'image', 'video', 'audio', 'vision')),
    model_key TEXT NOT NULL,
    metric TEXT NOT NULL CHECK (metric IN ('text_in', 'text_out', 'image', 'video_second', 'audio_kchar', 'request')),
    spec_key TEXT NOT NULL DEFAULT 'default',
    upstream_unit_micro INTEGER NOT NULL,
    markup_mode TEXT NOT NULL DEFAULT 'rate_add' CHECK (markup_mode IN ('fixed_add', 'rate_add', 'hybrid')),
    markup_rate REAL NOT NULL DEFAULT 0.0,
    markup_fixed_micro INTEGER NOT NULL DEFAULT 0,
    enabled INTEGER NOT NULL DEFAULT 1,
    note TEXT NOT NULL DEFAULT '',
    updated_by TEXT NOT NULL DEFAULT 'system',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(capability, model_key, metric, spec_key)
  );
  CREATE INDEX idx_price_rules_lookup ON price_rules(capability, model_key, enabled);
`)
rawLegacy
  .prepare(
    `INSERT INTO price_rules
     (id, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(10, 'image', 'seedream-5-0-pro', 'image', 'default', 360000, 'rate_add', 0.2, 0, 1, '存量图像规则', 'admin', '2026-01-01 00:00:00')
rawLegacy
  .prepare(
    `INSERT INTO price_rules
     (id, capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  .run(11, 'video', 'seedance-2.5', 'video_second', '720p', 3380000, 'hybrid', 0.25, 50000, 0, '存量视频自定义规则', 'ops', '2026-01-02 00:00:00')

let legacyRejectedAudioChar = false
try {
  rawLegacy
    .prepare(
      `INSERT INTO price_rules (capability, model_key, metric, spec_key, upstream_unit_micro)
       VALUES ('audio', 'minimax-speech', 'audio_char', 'default', 500)`,
    )
    .run()
} catch {
  legacyRejectedAudioChar = true
}
rawLegacy.close()
check('迁移前旧表 CHECK 约束确实拒绝 audio_char', legacyRejectedAudioChar)

const migratedRulesDb = openBillingDbFile(legacyRulesFile)
const migratedSqlRow = migratedRulesDb
  .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'price_rules'")
  .get()
check(
  '迁移后 price_rules 建表 SQL 含 audio_char',
  String(migratedSqlRow?.sql || '').includes("'audio_char'"),
  String(migratedSqlRow?.sql || ''),
)

const lookupIndexRow = migratedRulesDb
  .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'price_rules' AND name = 'idx_price_rules_lookup'")
  .get()
check('迁移后保留 idx_price_rules_lookup 索引', Boolean(lookupIndexRow))

const preservedRows = migratedRulesDb.prepare('SELECT * FROM price_rules ORDER BY id ASC').all()
check(
  '迁移后原有 2 条规则数据完整保留（含 id/note/markup/enabled/updated_by）',
  preservedRows.length === 2 &&
    preservedRows[0].id === 10 &&
    preservedRows[0].model_key === 'seedream-5-0-pro' &&
    preservedRows[0].note === '存量图像规则' &&
    preservedRows[0].updated_by === 'admin' &&
    preservedRows[1].id === 11 &&
    preservedRows[1].model_key === 'seedance-2.5' &&
    preservedRows[1].markup_mode === 'hybrid' &&
    preservedRows[1].markup_fixed_micro === 50000 &&
    preservedRows[1].enabled === 0 &&
    preservedRows[1].note === '存量视频自定义规则',
  JSON.stringify(preservedRows),
)

let audioCharInserted = false
try {
  migratedRulesDb
    .prepare(
      `INSERT INTO price_rules
       (capability, model_key, metric, spec_key, upstream_unit_micro, markup_mode, markup_rate, markup_fixed_micro, enabled, note, updated_by)
       VALUES ('audio', 'minimax-speech-test', 'audio_char', 'default', 500, 'rate_add', 0.2, 0, 1, '迁移后音频按字规则', 'admin')`,
    )
    .run()
  audioCharInserted = true
} catch (err) {
  console.error('audio_char insert failed:', err)
}
check('迁移后可正常写入 audio_char 规则', audioCharInserted)

const audioCharRow = migratedRulesDb
  .prepare("SELECT * FROM price_rules WHERE model_key = 'minimax-speech-test' AND metric = 'audio_char'")
  .get()
check(
  '写入的 audio_char 规则可查询且自增 id 延续在 11 之后',
  Boolean(audioCharRow) && Number(audioCharRow.id) > 11 && Number(audioCharRow.upstream_unit_micro) === 500,
  JSON.stringify(audioCharRow),
)

// 验证默认种子补齐（含 audio_char 种子规则）与重复打开幂等
seedPriceCatalogIfEmpty()
const seededAudioChar = migratedRulesDb.prepare("SELECT COUNT(*) AS c FROM price_rules WHERE metric = 'audio_char'").get()
check('迁移后 seedPriceCatalogIfEmpty 可正常写入默认 audio_char 规则', Number(seededAudioChar?.c || 0) >= 1)

const reopenedRulesDb = openBillingDbFile(legacyRulesFile)
const row10AfterReopen = reopenedRulesDb.prepare('SELECT * FROM price_rules WHERE id = 10').get()
const audioAfterReopen = reopenedRulesDb
  .prepare("SELECT * FROM price_rules WHERE model_key = 'minimax-speech-test' AND metric = 'audio_char'")
  .get()
check(
  '重复初始化幂等且保留存量与新增 audio_char 规则',
  Boolean(row10AfterReopen) && row10AfterReopen.note === '存量图像规则' && Boolean(audioAfterReopen),
)

process.exit(bad ? 1 : 0)