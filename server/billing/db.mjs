import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CNY_PER_USD, DEFAULT_BILLING_SETTINGS, DEFAULT_RECHARGE_PACKS } from './constants.mjs'
import { statePath } from '../paths.mjs'

const PRICE_RULES_REQUIRED_METRICS = [
  'text_in',
  'text_out',
  'image',
  'video_second',
  'audio_char',
  'audio_kchar',
  'request',
]

function buildPriceRulesTableSql(tableName = 'price_rules', ifNotExists = true) {
  const metricsSql = PRICE_RULES_REQUIRED_METRICS.map((m) => `'${m}'`).join(', ')
  return `CREATE TABLE ${ifNotExists ? 'IF NOT EXISTS ' : ''}${tableName} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_kind TEXT NOT NULL DEFAULT '*',
  capability TEXT NOT NULL CHECK (capability IN ('text', 'image', 'video', 'audio', 'vision')),
  model_key TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN (${metricsSql})),
  spec_key TEXT NOT NULL DEFAULT 'default',
  upstream_unit_micro INTEGER NOT NULL,
  markup_mode TEXT NOT NULL DEFAULT 'rate_add' CHECK (markup_mode IN ('fixed_add', 'rate_add', 'hybrid')),
  markup_rate REAL NOT NULL DEFAULT 0.0,
  markup_fixed_micro INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT 'system',
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(provider_kind, capability, model_key, metric, spec_key)
)`
}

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
CREATE TABLE IF NOT EXISTS async_billing_jobs (
  upstream_task_id TEXT PRIMARY KEY,
  local_job_id TEXT NOT NULL DEFAULT '',
  user_id INTEGER NOT NULL,
  provider_kind TEXT NOT NULL DEFAULT '*',
  kind TEXT NOT NULL DEFAULT 'video',
  poll_endpoint TEXT NOT NULL DEFAULT '/v1/tasks/',
  model TEXT NOT NULL DEFAULT '',
  seconds REAL NOT NULL DEFAULT 5,
  res TEXT NOT NULL DEFAULT '480p',
  hold_micro INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'settled', 'released')),
  trace_id TEXT NOT NULL DEFAULT '',
  client_type TEXT NOT NULL DEFAULT 'web',
  project_id TEXT NOT NULL DEFAULT '',
  target_meta_json TEXT NOT NULL DEFAULT '{}',
  result_url TEXT NOT NULL DEFAULT '',
  result_meta_json TEXT NOT NULL DEFAULT '{}',
  error_message TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (user_id) REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_async_billing_user ON async_billing_jobs(user_id, created_at DESC);
${buildPriceRulesTableSql('price_rules', true)};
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
CREATE INDEX IF NOT EXISTS idx_price_audit_rule ON price_audit_logs(rule_id, id DESC);
CREATE TABLE IF NOT EXISTS academy_courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  reward_credits REAL NOT NULL DEFAULT 1,
  duration_days INTEGER NOT NULL DEFAULT 30,
  sort_order INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS academy_chapters (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  content_md TEXT NOT NULL DEFAULT '',
  prompt_text TEXT NOT NULL DEFAULT '',
  prompts_json TEXT NOT NULL DEFAULT '[]',
  media_json TEXT NOT NULL DEFAULT '[]',
  showcase_media_json TEXT NOT NULL DEFAULT '[]',
  good_example_json TEXT NOT NULL DEFAULT '{}',
  bad_example_json TEXT NOT NULL DEFAULT '{}',
  positive_examples_json TEXT NOT NULL DEFAULT '[]',
  negative_examples_json TEXT NOT NULL DEFAULT '[]',
  cases_json TEXT NOT NULL DEFAULT '[]',
  published INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (course_id) REFERENCES academy_courses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS academy_enrollments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  course_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'expired')),
  enrolled_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  completed_at TEXT,
  reward_claimed INTEGER NOT NULL DEFAULT 0,
  reward_claimed_at TEXT,
  reward_granted INTEGER NOT NULL DEFAULT 0,
  reward_granted_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, course_id),
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (course_id) REFERENCES academy_courses(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS academy_chapter_progress (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  enrollment_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  course_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  UNIQUE(user_id, chapter_id),
  FOREIGN KEY (enrollment_id) REFERENCES academy_enrollments(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id),
  FOREIGN KEY (course_id) REFERENCES academy_courses(id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id) REFERENCES academy_chapters(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_academy_chapters_course ON academy_chapters(course_id, sort_order, id);
CREATE INDEX IF NOT EXISTS idx_academy_enrollments_user ON academy_enrollments(user_id, course_id);
CREATE INDEX IF NOT EXISTS idx_academy_progress_enrollment ON academy_chapter_progress(enrollment_id, chapter_id);
CREATE INDEX IF NOT EXISTS idx_academy_progress_user_course ON academy_chapter_progress(user_id, course_id);
`

let db = null
let dbFile = ''
let txnDepth = 0

function ensureColumn(d, table, col, ddl) {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((r) => String(r.name))
  if (!cols.includes(col)) {
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`)
  }
}

/**
 * 存量 price_rules 表结构与约束升级迁移（幂等）。
 *
 * SQLite 不支持 ALTER TABLE 修改 CHECK 约束或表级 UNIQUE 索引；当老库的 price_rules 缺少：
 * - 最新 metric 枚举（如 audio_char）
 * - provider_kind 列
 * - 包含 provider_kind 的唯一索引 UNIQUE(provider_kind, capability, model_key, metric, spec_key)
 * 时，在单事务内平滑重建表并完整保留全部存量规则数据与自增序列。
 */
function migratePriceRulesTable(d) {
  const row = d.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'price_rules'").get()
  const tableSql = String(row?.sql || '')
  if (!tableSql) return

  const metricCheckMatch = tableSql.match(/CHECK\s*\(\s*metric\s+IN\s*\(([^)]*)\)\s*\)/i)
  const hasAllMetrics =
    Boolean(metricCheckMatch) &&
    PRICE_RULES_REQUIRED_METRICS.every((m) => new RegExp(`['"]${m}['"]`).test(metricCheckMatch[1]))

  const existingCols = new Set(d.prepare('PRAGMA table_info(price_rules)').all().map((r) => String(r.name)))
  const hasProviderKindCol = existingCols.has('provider_kind')

  const indexList = d.prepare('PRAGMA index_list(price_rules)').all()
  let hasProviderKindUnique = false
  let hasLegacyUniqueWithoutProvider = false
  for (const idx of indexList) {
    if (Number(idx.unique) !== 1) continue
    const idxName = String(idx.name || '').replace(/"/g, '""')
    const cols = d.prepare(`PRAGMA index_info("${idxName}")`).all().map((c) => String(c.name))
    const colSet = new Set(cols)
    if (
      colSet.has('provider_kind') &&
      colSet.has('capability') &&
      colSet.has('model_key') &&
      colSet.has('metric')
    ) {
      hasProviderKindUnique = true
    } else if (
      !colSet.has('provider_kind') &&
      colSet.has('capability') &&
      colSet.has('model_key') &&
      colSet.has('metric')
    ) {
      hasLegacyUniqueWithoutProvider = true
    }
  }

  if (hasAllMetrics && hasProviderKindCol && hasProviderKindUnique && !hasLegacyUniqueWithoutProvider) {
    d.exec("UPDATE price_rules SET provider_kind = '*' WHERE provider_kind IS NULL OR TRIM(provider_kind) = ''")
    return
  }

  const targetCols = [
    'id',
    'provider_kind',
    'capability',
    'model_key',
    'metric',
    'spec_key',
    'upstream_unit_micro',
    'markup_mode',
    'markup_rate',
    'markup_fixed_micro',
    'enabled',
    'note',
    'updated_by',
    'updated_at',
  ]
  const copyCols = targetCols.filter((c) => existingCols.has(c))
  const selectExprs = copyCols.map((c) =>
    c === 'provider_kind' ? "COALESCE(NULLIF(LOWER(TRIM(provider_kind)), ''), '*')" : c,
  )
  const existingIndexes = d
    .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'price_rules' AND sql IS NOT NULL")
    .all()
    .filter((r) => {
      const name = String(r.name || '')
      const sql = String(r.sql || '')
      if (name === 'idx_price_rules_lookup') return false
      if (/CREATE\s+UNIQUE\s+INDEX/i.test(sql) && !/provider_kind/i.test(sql)) return false
      return true
    })
    .map((r) => String(r.sql))

  let oldSeq = 0
  try {
    const seqRow = d.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'price_rules'").get()
    if (seqRow && Number.isFinite(Number(seqRow.seq))) oldSeq = Number(seqRow.seq)
  } catch {
    /* sqlite_sequence 尚未创建时忽略 */
  }

  d.exec('BEGIN IMMEDIATE')
  try {
    d.exec('DROP TABLE IF EXISTS price_rules__migrating')
    d.exec(buildPriceRulesTableSql('price_rules__migrating', false))
    if (copyCols.length > 0) {
      d.exec(`INSERT INTO price_rules__migrating (${copyCols.join(', ')}) SELECT ${selectExprs.join(', ')} FROM price_rules`)
    }
    d.exec('DROP TABLE price_rules')
    d.exec('ALTER TABLE price_rules__migrating RENAME TO price_rules')
    if (oldSeq > 0) {
      const curSeqRow = d.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'price_rules'").get()
      if (curSeqRow) {
        if (Number(curSeqRow.seq) < oldSeq) {
          d.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'price_rules'").run(oldSeq)
        }
      } else {
        d.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('price_rules', ?)").run(oldSeq)
      }
    }
    for (const idxSql of existingIndexes) {
      d.exec(idxSql)
    }
    d.exec('CREATE INDEX IF NOT EXISTS idx_price_rules_lookup ON price_rules(provider_kind, capability, model_key, enabled)')
    d.exec('COMMIT')
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
}

/**
 * 老库补列。
 *
 * SQLite 没有 `ADD COLUMN IF NOT EXISTS`，而已经上线的库不会因为 CREATE TABLE IF NOT EXISTS
 * 重新建表，所以新增列必须在这里显式补齐（只加列、不改类型，老数据保持可读）。
 */
function migrateSchema(d) {
  migratePriceRulesTable(d)
  d.exec('CREATE INDEX IF NOT EXISTS idx_price_rules_lookup ON price_rules(provider_kind, capability, model_key, enabled)')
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

  // academy 存量补列（幂等）
  ensureColumn(d, 'academy_courses', 'subtitle', "subtitle TEXT NOT NULL DEFAULT ''")
  ensureColumn(d, 'academy_courses', 'reward_credits', 'reward_credits REAL NOT NULL DEFAULT 1')
  ensureColumn(d, 'academy_courses', 'duration_days', 'duration_days INTEGER NOT NULL DEFAULT 30')
  ensureColumn(d, 'academy_courses', 'sort_order', 'sort_order INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'academy_courses', 'published', 'published INTEGER NOT NULL DEFAULT 1')

  ensureColumn(d, 'academy_chapters', 'prompts_json', "prompts_json TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(d, 'academy_chapters', 'media_json', "media_json TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(d, 'academy_chapters', 'showcase_media_json', "showcase_media_json TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(d, 'academy_chapters', 'good_example_json', "good_example_json TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(d, 'academy_chapters', 'bad_example_json', "bad_example_json TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(d, 'academy_chapters', 'positive_examples_json', "positive_examples_json TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(d, 'academy_chapters', 'negative_examples_json', "negative_examples_json TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(d, 'academy_chapters', 'cases_json', "cases_json TEXT NOT NULL DEFAULT '[]'")
  ensureColumn(d, 'academy_chapters', 'published', 'published INTEGER NOT NULL DEFAULT 1')

  ensureColumn(d, 'academy_enrollments', 'reward_claimed', 'reward_claimed INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'academy_enrollments', 'reward_claimed_at', 'reward_claimed_at TEXT')
  ensureColumn(d, 'academy_enrollments', 'reward_granted', 'reward_granted INTEGER NOT NULL DEFAULT 0')
  ensureColumn(d, 'academy_enrollments', 'reward_granted_at', 'reward_granted_at TEXT')
  ensureColumn(d, 'academy_enrollments', 'created_at', "created_at TEXT NOT NULL DEFAULT (datetime('now'))")

  ensureColumn(d, 'academy_chapter_progress', 'course_id', "course_id TEXT NOT NULL DEFAULT ''")

  // async_billing_jobs 统一异步任务扩展列（平滑兼容老库）
  ensureColumn(d, 'async_billing_jobs', 'kind', "kind TEXT NOT NULL DEFAULT 'video'")
  ensureColumn(d, 'async_billing_jobs', 'poll_endpoint', "poll_endpoint TEXT NOT NULL DEFAULT '/v1/tasks/'")
  ensureColumn(d, 'async_billing_jobs', 'target_meta_json', "target_meta_json TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(d, 'async_billing_jobs', 'result_url', "result_url TEXT NOT NULL DEFAULT ''")
  ensureColumn(d, 'async_billing_jobs', 'result_meta_json', "result_meta_json TEXT NOT NULL DEFAULT '{}'")
  ensureColumn(d, 'async_billing_jobs', 'error_message', "error_message TEXT NOT NULL DEFAULT ''")
  d.exec('CREATE INDEX IF NOT EXISTS idx_async_billing_status ON async_billing_jobs(status, created_at DESC)')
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
    const defaultsById = new Map(DEFAULT_RECHARGE_PACKS.map((p) => [p.id, p]))
    let nextPacks = Array.isArray(obj.recharge_packs) ? [...obj.recharge_packs] : null
    if (!nextPacks) {
      nextPacks = DEFAULT_RECHARGE_PACKS.map((p) => ({ ...p }))
      changed = true
    } else {
      for (const def of DEFAULT_RECHARGE_PACKS) {
        const exists = nextPacks.some(
          (p) =>
            p &&
            (p.id === def.id ||
              (def.id === 'mini' && Math.abs(Number(p.price_cny) - def.price_cny) < 1e-6)),
        )
        if (!exists) {
          if (def.id === 'mini') {
            const starterIdx = nextPacks.findIndex((p) => p && p.id === 'starter')
            if (starterIdx >= 0) nextPacks.splice(starterIdx, 0, { ...def })
            else nextPacks.unshift({ ...def })
          } else {
            nextPacks.push({ ...def })
          }
          changed = true
        }
      }
      // 存量默认 6 档幂等同步：按 $1 = ¥7.00 = 10 Credits、零赠送对齐 price_cny / credits_total / credits_bonus
      nextPacks = nextPacks.map((p) => {
        if (!p || typeof p !== 'object') return p
        const def = defaultsById.get(p.id)
        if (def) {
          const curPrice = Number(p.price_cny)
          const curTotal = Number(p.credits_total)
          const curBonus = Number(p.credits_bonus)
          if (curPrice !== def.price_cny || curTotal !== def.credits_total || curBonus !== def.credits_bonus) {
            changed = true
            return {
              ...p,
              title: p.title || def.title,
              price_cny: def.price_cny,
              credits_total: def.credits_total,
              credits_bonus: def.credits_bonus,
              enabled: p.enabled !== false,
            }
          }
          return p
        }
        if (Number(p.credits_bonus) !== 0) {
          changed = true
          return { ...p, credits_bonus: 0 }
        }
        return p
      })
    }
    if (obj.fx_usd_cny == null || Math.abs(Number(obj.fx_usd_cny) - 7.25) < 1e-6) {
      obj.fx_usd_cny = CNY_PER_USD
      changed = true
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
  txnDepth = 0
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
  d.exec('PRAGMA foreign_keys = ON;')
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
  txnDepth = 0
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

/** node:sqlite DatabaseSync 无 .transaction，用手写 IMMEDIATE 事务（支持嵌套 SAVEPOINT 重入） */
export function withBillingTxn(fn) {
  const d = getBillingDb()
  const nested = txnDepth > 0
  const spName = nested ? `sp_billing_${txnDepth}` : ''
  if (nested) {
    d.exec(`SAVEPOINT ${spName}`)
  } else {
    d.exec('BEGIN IMMEDIATE')
  }
  txnDepth++
  try {
    const out = fn(d)
    txnDepth--
    if (nested) {
      d.exec(`RELEASE SAVEPOINT ${spName}`)
    } else {
      d.exec('COMMIT')
    }
    return out
  } catch (e) {
    txnDepth--
    try {
      if (nested) {
        d.exec(`ROLLBACK TO SAVEPOINT ${spName}`)
        d.exec(`RELEASE SAVEPOINT ${spName}`)
      } else {
        d.exec('ROLLBACK')
      }
    } catch {
      /* ignore */
    }
    throw e
  }
}

export function billingDbFile() {
  return dbFile
}