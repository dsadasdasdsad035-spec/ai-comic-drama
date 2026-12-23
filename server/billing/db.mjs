import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { DEFAULT_BILLING_SETTINGS, DEFAULT_RECHARGE_PACKS } from './constants.mjs'
import { statePath } from '../paths.mjs'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  email_verified_at TEXT,
  disabled INTEGER DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS wallets (
  user_id INTEGER PRIMARY KEY,
  balance_micro INTEGER NOT NULL DEFAULT 0,
  hold_micro INTEGER NOT NULL DEFAULT 0,
  -- 冻结开始时间（epoch ms）：请求被中途掐断（关桌面端、断网）时冻结会悬空，
  -- 超过 HOLD_TTL_MS 后由下一次预留操作回收，避免余额永远显示「被冻结」
  hold_since_ms INTEGER,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS ledger_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  type TEXT NOT NULL,
  amount_micro INTEGER NOT NULL,
  balance_after_micro INTEGER NOT NULL,
  ref_type TEXT DEFAULT '',
  ref_id TEXT DEFAULT '',
  meta_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS payment_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  trade_order_id TEXT NOT NULL UNIQUE,
  pack_id TEXT NOT NULL,
  amount_cny REAL NOT NULL,
  credits_micro INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  xunhu_open_order_id TEXT DEFAULT '',
  notify_payload TEXT DEFAULT '',
  paid_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS usage_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  cap TEXT NOT NULL,
  model TEXT DEFAULT '',
  spec_key TEXT DEFAULT 'default',
  qty REAL DEFAULT 1,
  total_micro INTEGER NOT NULL,
  trace_id TEXT DEFAULT '',
  meta_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS price_catalog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  model_key TEXT NOT NULL,
  metric TEXT NOT NULL,
  spec_key TEXT NOT NULL DEFAULT 'default',
  credits_per_unit REAL NOT NULL,
  synced_at TEXT,
  UNIQUE(model_key, metric, spec_key)
);
CREATE TABLE IF NOT EXISTS billing_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS signup_gifts (
  user_id INTEGER PRIMARY KEY,
  granted_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS price_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  capability TEXT NOT NULL CHECK (capability IN ('text', 'image', 'video', 'audio', 'vision')),
  model_key TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('text_in', 'text_out', 'image', 'video_second', 'audio_char', 'audio_kchar', 'request')),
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
CREATE TABLE IF NOT EXISTS price_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER NOT NULL,
  operator_user_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('create', 'update', 'toggle', 'delete')),
  before_json TEXT NOT NULL DEFAULT '{}',
  after_json TEXT NOT NULL DEFAULT '{}',
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ledger_user ON ledger_entries(user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_hash ON user_sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_price_rules_lookup ON price_rules(capability, model_key, enabled);
CREATE INDEX IF NOT EXISTS idx_price_audit_rule ON price_audit_logs(rule_id, id DESC);
`

let db = null
let dbFile = ''

function ensureColumn(d, table, col, ddl) {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((r) => String(r.name))
  if (!cols.includes(col)) {
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
  }
}

/**
 * 老库补列。
 *
 * SQLite 没有 `ADD COLUMN IF NOT EXISTS`，而已经上线的库不会因为 CREATE TABLE IF NOT EXISTS
 * 重新建表，所以新增列必须在这里显式补齐（只加列、不改类型，老数据保持可读）。
 */
function migrateSchema(d) {
  ensureColumn(d, 'users', 'role', "role TEXT NOT NULL DEFAULT 'member'")
  d.exec("UPDATE users SET role = 'member' WHERE role IS NULL OR role NOT IN ('member', 'admin')")

  ensureColumn(d, 'wallets', 'hold_since_ms', 'hold_since_ms INTEGER')

  // ledger_entries 成本与毛利拆分列
  ensureColumn(d, 'ledger_entries', 'upstream_cost_micro', 'upstream_cost_micro INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'ledger_entries', 'platform_markup_micro', 'platform_markup_micro INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'ledger_entries', 'total_charge_micro', 'total_charge_micro INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'ledger_entries', 'client_type', "client_type TEXT NOT NULL DEFAULT 'web'")
  ensureColumn(d, 'ledger_entries', 'trace_id', "trace_id TEXT NOT NULL DEFAULT ''")

  // usage_events 成本、毛利、端与项目维度扩展列
  ensureColumn(d, 'usage_events', 'upstream_cost_micro', 'upstream_cost_micro INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'usage_events', 'platform_markup_micro', 'platform_markup_micro INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'usage_events', 'client_type', "client_type TEXT NOT NULL DEFAULT 'web'")
  ensureColumn(d, 'usage_events', 'project_id', "project_id TEXT NOT NULL DEFAULT ''")
  ensureColumn(d, 'usage_events', 'status', "status TEXT NOT NULL DEFAULT 'charged'")

  d.exec('CREATE INDEX IF NOT EXISTS idx_ledger_trace ON ledger_entries(user_id, trace_id)')
  d.exec('CREATE INDEX IF NOT EXISTS idx_usage_user_cap ON usage_events(user_id, cap, id DESC)')
}

export function billingDbPath(appRoot) {
  const env = String(process.env.BILLING_DB_PATH || '').trim()
  if (env) return path.resolve(env)
  const file = statePath(appRoot, 'data', 'billing.sqlite')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  return file
}

function ensureDefaultRechargePacks(d) {
  const row = d.prepare('SELECT json FROM billing_settings WHERE id = 1').get()
  if (!row) return
  try {
    const obj = JSON.parse(String(row.json || '{}'))
    let changed = false
    let nextPacks = Array.isArray(obj.recharge_packs) ? [...obj.recharge_packs] : null
    if (!nextPacks) {
      nextPacks = DEFAULT_RECHARGE_PACKS.map((p) => ({ ...p }))
      changed = true
    } else {
      const mini = DEFAULT_RECHARGE_PACKS.find((p) => p.id === 'mini')
      if (mini) {
        const exists = nextPacks.some(
          (p) => p && (p.id === mini.id || Math.abs(Number(p.price_cny) - mini.price_cny) < 1e-6),
        )
        if (!exists) {
          const starterIdx = nextPacks.findIndex((p) => p && p.id === 'starter')
          if (starterIdx >= 0) nextPacks.splice(starterIdx, 0, { ...mini })
          else nextPacks.unshift({ ...mini })
          changed = true
        }
      }
      // 存量档位幂等同步：全部统一为等额（credits_total = price_cny）、零赠送（credits_bonus = 0）
      nextPacks = nextPacks.map((p) => {
        if (!p || typeof p !== 'object') return p
        const price = Number(p.price_cny)
        if (!Number.isFinite(price)) return p
        const curTotal = Number(p.credits_total)
        const curBonus = Number(p.credits_bonus)
        if (curTotal !== price || curBonus !== 0) {
          changed = true
          return { ...p, credits_total: price, credits_bonus: 0 }
        }
        return p
      })
    }
    if (!changed) return
    obj.recharge_packs = nextPacks
    d.prepare('UPDATE billing_settings SET json = ? WHERE id = 1').run(JSON.stringify(obj))
  } catch {
    /* ignore malformed settings */
  }
}

export function openBillingDb(appRoot) {
  const target = billingDbPath(appRoot)
  if (db && dbFile === target) return db
  db = null
  dbFile = billingDbPath(appRoot)
  fs.mkdirSync(path.dirname(dbFile), { recursive: true })
  db = new DatabaseSync(dbFile)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA busy_timeout = 5000;')
  db.exec('PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)
  migrateSchema(db)
  const row = db.prepare('SELECT json FROM billing_settings WHERE id = 1').get()
  if (!row) {
    db.prepare('INSERT INTO billing_settings (id, json) VALUES (1, ?)').run(JSON.stringify(DEFAULT_BILLING_SETTINGS))
  } else {
    ensureDefaultRechargePacks(db)
  }
  return db
}

/** 验证脚本用独立库，不占单例 */
export function openBillingDbFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const d = new DatabaseSync(file)
  d.exec('PRAGMA journal_mode = WAL;')
  d.exec(SCHEMA)
  migrateSchema(d)
  const row = d.prepare('SELECT json FROM billing_settings WHERE id = 1').get()
  if (!row) {
    d.prepare('INSERT INTO billing_settings (id, json) VALUES (1, ?)').run(JSON.stringify(DEFAULT_BILLING_SETTINGS))
  } else {
    ensureDefaultRechargePacks(d)
  }
  db = d
  dbFile = file
  return d
}

export function getBillingDb() {
  if (!db) throw new Error('billing DB 未打开')
  return db
}

export function isBillingDbOpen() {
  return Boolean(db)
}

export function ensureBillingDb(appRoot) {
  if (db) return db
  return openBillingDb(appRoot)
}

/** node:sqlite DatabaseSync 无 .transaction，用手写 IMMEDIATE 事务 */
export function withBillingTxn(fn) {
  const d = getBillingDb()
  d.exec('BEGIN IMMEDIATE')
  try {
    const out = fn(d)
    d.exec('COMMIT')
    return out
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
}

export function billingDbFile() {
  return dbFile
}