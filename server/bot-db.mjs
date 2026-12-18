/**
 * Bot 编排持久化层（基于 Node 24 原生 node:sqlite + WAL 模式）。
 *
 * 落地 6 张核心表：
 * - bot_items
 * - bot_item_comments
 * - bot_jobs
 * - bot_delegations
 * - bot_triggers
 * - bot_events
 *
 * 提供乐观锁（version）控制、服务重启孤儿任务自动恢复与存量 bot-triggers.json 迁移。
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { statePath } from './paths.mjs'

const VALID_ITEM_STATUSES = new Set(['planned', 'in_progress', 'needs_you', 'waiting', 'done', 'cancelled'])
const ACTIVE_ITEM_STATUSES = ['planned', 'in_progress', 'waiting', 'needs_you']
const CLOSED_ITEM_STATUSES = ['done', 'cancelled']
const VALID_JOB_STATUSES = new Set(['queued', 'running', 'needs_input', 'done', 'failed', 'cancelled'])

let cachedDb = null
let cachedDbPath = ''
let recoveredDbPath = ''

export function botDbPath() {
  return statePath(process.cwd(), 'dsh', 'bot-state.db')
}

function nowIso() {
  return new Date().toISOString()
}

function safeJsonParse(raw, fallback) {
  if (raw == null || raw === '') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS bot_items (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      title             TEXT NOT NULL,
      description       TEXT NOT NULL DEFAULT '',
      done_means        TEXT NOT NULL DEFAULT '',
      owner_bot_id      TEXT NOT NULL,
      session_id        TEXT NOT NULL DEFAULT '',
      source_group_id   TEXT NOT NULL DEFAULT '',
      source_session_id TEXT NOT NULL DEFAULT '',
      seen_at           TEXT NOT NULL DEFAULT '',
      links_json        TEXT NOT NULL DEFAULT '[]',
      status            TEXT NOT NULL DEFAULT 'in_progress'
                        CHECK (status IN ('planned', 'in_progress', 'needs_you', 'waiting', 'done', 'cancelled')),
      waiting_note      TEXT NOT NULL DEFAULT '',
      version           INTEGER NOT NULL DEFAULT 1,
      created_at        TEXT NOT NULL,
      updated_at        TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_items_status ON bot_items(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_items_session ON bot_items(session_id);

    CREATE TABLE IF NOT EXISTS bot_item_comments (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id          INTEGER NOT NULL REFERENCES bot_items(id) ON DELETE CASCADE,
      author_kind      TEXT NOT NULL CHECK (author_kind IN ('owner', 'bot', 'system')),
      author_id        TEXT NOT NULL,
      body             TEXT NOT NULL,
      asks_json        TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      created_at       TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_item_comments_item ON bot_item_comments(item_id, id ASC);

    CREATE TABLE IF NOT EXISTS bot_jobs (
      job_id          TEXT PRIMARY KEY,
      item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      parent_job_id   TEXT NOT NULL DEFAULT '',
      session_id      TEXT NOT NULL DEFAULT '',
      kind            TEXT NOT NULL CHECK (kind IN ('single', 'dag', 'dag_node')),
      bot_id          TEXT NOT NULL DEFAULT '',
      task            TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'running', 'needs_input', 'done', 'failed', 'cancelled')),
      dag_spec_json   TEXT NOT NULL DEFAULT '{}',
      result_json     TEXT NOT NULL DEFAULT '{}',
      error           TEXT NOT NULL DEFAULT '',
      workspace_path  TEXT NOT NULL DEFAULT '',
      started_at      TEXT NOT NULL,
      finished_at     TEXT NOT NULL DEFAULT '',
      updated_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_jobs_item ON bot_jobs(item_id);
    CREATE INDEX IF NOT EXISTS idx_bot_jobs_status ON bot_jobs(status);

    CREATE TABLE IF NOT EXISTS bot_delegations (
      task_id         TEXT PRIMARY KEY,
      job_id          TEXT NOT NULL DEFAULT '',
      item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      bot_id          TEXT NOT NULL,
      task            TEXT NOT NULL,
      context         TEXT NOT NULL DEFAULT '',
      messages_json   TEXT NOT NULL DEFAULT '[]',
      question        TEXT NOT NULL,
      options_json    TEXT NOT NULL DEFAULT '[]',
      recommended_idx INTEGER DEFAULT NULL,
      depth           INTEGER NOT NULL DEFAULT 0,
      call_chain_json TEXT NOT NULL DEFAULT '[]',
      status          TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending', 'answered', 'cancelled')),
      answer          TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL,
      answered_at     TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_bot_delegations_status ON bot_delegations(status);

    CREATE TABLE IF NOT EXISTS bot_triggers (
      id              TEXT PRIMARY KEY,
      bot_id          TEXT NOT NULL,
      item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      name            TEXT NOT NULL,
      kind            TEXT NOT NULL CHECK (kind IN ('cron', 'webhook', 'wait')),
      schedule        TEXT NOT NULL DEFAULT '',
      event_filter    TEXT NOT NULL DEFAULT '',
      deadline_at     TEXT NOT NULL DEFAULT '',
      once            INTEGER NOT NULL DEFAULT 0,
      webhook_secret  TEXT NOT NULL DEFAULT '',
      prompt          TEXT NOT NULL,
      enabled         INTEGER NOT NULL DEFAULT 1,
      last_run_at     TEXT NOT NULL DEFAULT '',
      last_status     TEXT NOT NULL DEFAULT '',
      last_summary    TEXT NOT NULL DEFAULT '',
      next_run_at     TEXT NOT NULL DEFAULT '',
      updated_at      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_events (
      seq             INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type      TEXT NOT NULL,
      item_id         INTEGER DEFAULT NULL,
      job_id          TEXT NOT NULL DEFAULT '',
      session_id      TEXT NOT NULL DEFAULT '',
      payload_json    TEXT NOT NULL,
      created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_events_session_seq ON bot_events(session_id, seq);

    CREATE TABLE IF NOT EXISTS bot_trigger_runs (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      trigger_id      TEXT NOT NULL,
      job_id          TEXT NOT NULL DEFAULT '',
      status          TEXT NOT NULL DEFAULT 'done',
      reason          TEXT NOT NULL DEFAULT '',
      summary         TEXT NOT NULL DEFAULT '',
      started_at      TEXT NOT NULL,
      finished_at     TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_bot_trigger_runs_trigger ON bot_trigger_runs(trigger_id, id DESC);

    CREATE TABLE IF NOT EXISTS bot_group_chats (
      id              TEXT PRIMARY KEY,
      name            TEXT NOT NULL,
      member_bot_ids  TEXT NOT NULL DEFAULT '[]',
      paused_bot_ids  TEXT NOT NULL DEFAULT '[]',
      default_bot_id  TEXT NOT NULL DEFAULT '',
      session_id      TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_group_messages (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      group_id        TEXT NOT NULL REFERENCES bot_group_chats(id) ON DELETE CASCADE,
      sender_kind     TEXT NOT NULL CHECK (sender_kind IN ('owner', 'bot', 'system')),
      sender_id       TEXT NOT NULL,
      sender_name     TEXT NOT NULL DEFAULT '',
      content         TEXT NOT NULL,
      mentions_json   TEXT NOT NULL DEFAULT '[]',
      relay_depth     INTEGER NOT NULL DEFAULT 0,
      item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      artifact_id     TEXT NOT NULL DEFAULT '',
      reply_to_message_id INTEGER DEFAULT NULL,
      metadata_json   TEXT NOT NULL DEFAULT '{}',
      created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_group_messages_group ON bot_group_messages(group_id, id ASC);

    CREATE TABLE IF NOT EXISTS bot_artifacts (
      id              TEXT PRIMARY KEY,
      title           TEXT NOT NULL,
      kind            TEXT NOT NULL
                      CHECK (kind IN ('html', 'markdown', 'json_table', 'chart', 'text', 'json')),
      mime_type       TEXT NOT NULL DEFAULT 'text/plain',
      content         TEXT NOT NULL DEFAULT '',
      size_bytes      INTEGER NOT NULL DEFAULT 0,
      summary         TEXT NOT NULL DEFAULT '',
      metadata_json   TEXT NOT NULL DEFAULT '{}',
      item_id         INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      session_id      TEXT NOT NULL DEFAULT '',
      group_id        TEXT NOT NULL DEFAULT '',
      created_by      TEXT NOT NULL DEFAULT 'system',
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_artifacts_item ON bot_artifacts(item_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_artifacts_session ON bot_artifacts(session_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_artifacts_group ON bot_artifacts(group_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_artifacts_kind ON bot_artifacts(kind, updated_at DESC);

    CREATE TABLE IF NOT EXISTS bot_connectors (
      id              TEXT PRIMARY KEY,
      provider        TEXT NOT NULL,
      name            TEXT NOT NULL,
      auth_mode       TEXT NOT NULL DEFAULT 'token'
                      CHECK (auth_mode IN ('token', 'oauth')),
      config_json     TEXT NOT NULL DEFAULT '{}',
      credentials_enc TEXT NOT NULL DEFAULT '',
      enabled         INTEGER NOT NULL DEFAULT 1,
      status          TEXT NOT NULL DEFAULT 'unconfigured',
      last_tested_at  TEXT NOT NULL DEFAULT '',
      last_error      TEXT NOT NULL DEFAULT '',
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_connectors_provider ON bot_connectors(provider, updated_at DESC);

    CREATE TABLE IF NOT EXISTS bot_suggestions (
      id                 TEXT PRIMARY KEY,
      fingerprint        TEXT NOT NULL DEFAULT '',
      source             TEXT NOT NULL DEFAULT 'system',
      severity           TEXT NOT NULL DEFAULT 'info'
                         CHECK (severity IN ('info', 'warn', 'high')),
      title              TEXT NOT NULL,
      description        TEXT NOT NULL DEFAULT '',
      recommended_action TEXT NOT NULL DEFAULT '',
      owner_bot_id       TEXT NOT NULL DEFAULT '',
      related_item_id    INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      related_job_id     TEXT NOT NULL DEFAULT '',
      related_event_seq  INTEGER DEFAULT NULL,
      payload_json       TEXT NOT NULL DEFAULT '{}',
      status             TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'accepted', 'dismissed')),
      accepted_item_id   INTEGER REFERENCES bot_items(id) ON DELETE SET NULL,
      created_at         TEXT NOT NULL,
      updated_at         TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_suggestions_status ON bot_suggestions(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bot_suggestions_fingerprint ON bot_suggestions(fingerprint, status);

    CREATE TABLE IF NOT EXISTS bot_kv_settings (
      key             TEXT PRIMARY KEY,
      value_json      TEXT NOT NULL DEFAULT '{}',
      updated_at      TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS bot_direct_sessions (
      session_id      TEXT PRIMARY KEY,
      bot_id          TEXT NOT NULL,
      title           TEXT NOT NULL DEFAULT '',
      active          INTEGER NOT NULL DEFAULT 1,
      created_at      TEXT NOT NULL,
      updated_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_direct_sessions_bot ON bot_direct_sessions(bot_id, active DESC, updated_at DESC);

    CREATE TABLE IF NOT EXISTS bot_direct_messages (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id      TEXT NOT NULL REFERENCES bot_direct_sessions(session_id) ON DELETE CASCADE,
      bot_id          TEXT NOT NULL,
      role            TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
      sender_name     TEXT NOT NULL DEFAULT '',
      content         TEXT NOT NULL,
      metadata_json   TEXT NOT NULL DEFAULT '{}',
      created_at      TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_bot_direct_messages_session ON bot_direct_messages(session_id, id ASC);

    CREATE TABLE IF NOT EXISTS orch_runs (
      id                  TEXT PRIMARY KEY,
      item_id             INTEGER DEFAULT NULL,
      group_id            TEXT NOT NULL DEFAULT '',
      coordinator_bot_id  TEXT NOT NULL DEFAULT '',
      objective           TEXT NOT NULL DEFAULT '',
      status              TEXT NOT NULL DEFAULT 'running'
                          CHECK (status IN ('running', 'blocked', 'completed', 'failed', 'cancelled')),
      consumer_generation INTEGER NOT NULL DEFAULT 1,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_orch_runs_item ON orch_runs(item_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orch_runs_group ON orch_runs(group_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orch_runs_status ON orch_runs(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS orch_tasks (
      id                  TEXT PRIMARY KEY,
      run_id              TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      task_key            TEXT NOT NULL,
      title               TEXT NOT NULL DEFAULT '',
      bot_id              TEXT NOT NULL DEFAULT '',
      prompt              TEXT NOT NULL DEFAULT '',
      depends_on_json     TEXT NOT NULL DEFAULT '[]',
      status              TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'ready', 'dispatched', 'blocked', 'completed', 'failed', 'circuit_broken')),
      active_dispatch_id  TEXT DEFAULT NULL,
      attempt_count       INTEGER NOT NULL DEFAULT 0,
      max_attempts        INTEGER NOT NULL DEFAULT 3,
      result              TEXT NOT NULL DEFAULT '',
      error               TEXT NOT NULL DEFAULT '',
      last_heartbeat_at   TEXT DEFAULT NULL,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL,
      UNIQUE(run_id, task_key)
    );
    CREATE INDEX IF NOT EXISTS idx_orch_tasks_run ON orch_tasks(run_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_orch_tasks_status ON orch_tasks(status, last_heartbeat_at);

    CREATE TABLE IF NOT EXISTS orch_gates (
      id                  TEXT PRIMARY KEY,
      run_id              TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      task_id             TEXT NOT NULL REFERENCES orch_tasks(id) ON DELETE CASCADE,
      title               TEXT NOT NULL DEFAULT '',
      question            TEXT NOT NULL DEFAULT '',
      options_json        TEXT NOT NULL DEFAULT '[]',
      status              TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'resolved', 'timeout')),
      resolution          TEXT NOT NULL DEFAULT '',
      resolved_by         TEXT NOT NULL DEFAULT '',
      deadline_at         TEXT DEFAULT NULL,
      created_at          TEXT NOT NULL,
      updated_at          TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_orch_gates_run ON orch_gates(run_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_orch_gates_task ON orch_gates(task_id, status);
    CREATE INDEX IF NOT EXISTS idx_orch_gates_status_deadline ON orch_gates(status, deadline_at);

    CREATE TABLE IF NOT EXISTS orch_messages (
      id                  TEXT PRIMARY KEY,
      run_id              TEXT NOT NULL REFERENCES orch_runs(id) ON DELETE CASCADE,
      task_id             TEXT DEFAULT NULL,
      dispatch_id         TEXT DEFAULT NULL,
      type                TEXT NOT NULL
                          CHECK (type IN ('worker_done', 'heartbeat', 'escalation', 'question', 'decision_gate', 'status')),
      priority            TEXT NOT NULL DEFAULT 'normal'
                          CHECK (priority IN ('normal', 'high', 'urgent')),
      sender_bot_id       TEXT NOT NULL DEFAULT '',
      recipient_bot_id    TEXT NOT NULL DEFAULT '',
      payload_json        TEXT NOT NULL DEFAULT '{}',
      delivery_status     TEXT NOT NULL DEFAULT 'outstanding'
                          CHECK (delivery_status IN ('outstanding', 'acknowledged', 'fenced')),
      consumer_generation INTEGER NOT NULL DEFAULT 1,
      created_at          TEXT NOT NULL,
      acked_at            TEXT DEFAULT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_orch_messages_run ON orch_messages(run_id, created_at ASC);
    CREATE INDEX IF NOT EXISTS idx_orch_messages_delivery ON orch_messages(run_id, delivery_status, consumer_generation);
    CREATE INDEX IF NOT EXISTS idx_orch_messages_task_type ON orch_messages(task_id, dispatch_id, type);
  `)
  try {
    db.exec("ALTER TABLE bot_triggers ADD COLUMN timezone TEXT NOT NULL DEFAULT ''")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_group_messages ADD COLUMN artifact_id TEXT NOT NULL DEFAULT ''")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_group_messages ADD COLUMN metadata_json TEXT NOT NULL DEFAULT '{}'")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec('ALTER TABLE bot_group_messages ADD COLUMN reply_to_message_id INTEGER DEFAULT NULL')
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_group_chats ADD COLUMN paused_bot_ids TEXT NOT NULL DEFAULT '[]'")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_items ADD COLUMN source_group_id TEXT NOT NULL DEFAULT ''")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_items ADD COLUMN source_session_id TEXT NOT NULL DEFAULT ''")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_items ADD COLUMN seen_at TEXT NOT NULL DEFAULT ''")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_items ADD COLUMN links_json TEXT NOT NULL DEFAULT '[]'")
  } catch {
    // 列已存在时忽略
  }
  try {
    db.exec("ALTER TABLE bot_item_comments ADD COLUMN attachments_json TEXT NOT NULL DEFAULT '[]'")
  } catch {
    // 列已存在时忽略
  }
  migrateBotItemsStatusCheckIfNeeded(db)
}

function migrateBotItemsStatusCheckIfNeeded(db) {
  try {
    const row = db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bot_items'")
      .get()
    const ddl = String(row?.sql || '')
    if (!ddl || ddl.includes("'planned'")) return
    db.exec('PRAGMA foreign_keys = OFF;')
    db.exec('BEGIN TRANSACTION;')
    try {
      db.exec(`
        CREATE TABLE bot_items_new (
          id                INTEGER PRIMARY KEY AUTOINCREMENT,
          title             TEXT NOT NULL,
          description       TEXT NOT NULL DEFAULT '',
          done_means        TEXT NOT NULL DEFAULT '',
          owner_bot_id      TEXT NOT NULL,
          session_id        TEXT NOT NULL DEFAULT '',
          source_group_id   TEXT NOT NULL DEFAULT '',
          source_session_id TEXT NOT NULL DEFAULT '',
          seen_at           TEXT NOT NULL DEFAULT '',
          links_json        TEXT NOT NULL DEFAULT '[]',
          status            TEXT NOT NULL DEFAULT 'in_progress'
                            CHECK (status IN ('planned', 'in_progress', 'needs_you', 'waiting', 'done', 'cancelled')),
          waiting_note      TEXT NOT NULL DEFAULT '',
          version           INTEGER NOT NULL DEFAULT 1,
          created_at        TEXT NOT NULL,
          updated_at        TEXT NOT NULL
        );
        INSERT INTO bot_items_new (
          id, title, description, done_means, owner_bot_id, session_id,
          source_group_id, source_session_id, seen_at, links_json,
          status, waiting_note, version, created_at, updated_at
        )
        SELECT
          id, title, description, done_means, owner_bot_id, session_id,
          source_group_id, source_session_id, seen_at, links_json,
          status, waiting_note, version, created_at, updated_at
        FROM bot_items;
        DROP TABLE bot_items;
        ALTER TABLE bot_items_new RENAME TO bot_items;
        CREATE INDEX IF NOT EXISTS idx_bot_items_status ON bot_items(status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_bot_items_session ON bot_items(session_id);
      `)
      db.exec('COMMIT;')
    } catch (err) {
      try {
        db.exec('ROLLBACK;')
      } catch {
        // ignore
      }
      throw err
    } finally {
      db.exec('PRAGMA foreign_keys = ON;')
    }
  } catch {
    // 迁移失败不阻断初始化
  }
}

function migrateLegacyTriggersIfNeeded(db) {
  try {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM bot_triggers').get()
    if (Number(countRow?.cnt || 0) > 0) return
    const legacyFile = statePath(process.cwd(), 'dsh', 'bot-triggers.json')
    if (!fs.existsSync(legacyFile)) return
    const raw = fs.readFileSync(legacyFile, 'utf8')
    const arr = safeJsonParse(raw, [])
    if (!Array.isArray(arr) || arr.length === 0) return
    const stmt = db.prepare(`
      INSERT OR IGNORE INTO bot_triggers (
        id, bot_id, item_id, name, kind, schedule, event_filter, deadline_at,
        once, webhook_secret, prompt, enabled, last_run_at, last_status,
        last_summary, next_run_at, updated_at
      ) VALUES (?, ?, NULL, ?, ?, ?, '', '', 0, '', ?, ?, ?, ?, ?, '', ?)
    `)
    const ts = nowIso()
    for (const row of arr) {
      if (!row?.id || !row?.botId || !row?.prompt) continue
      const kind = ['cron', 'webhook', 'wait'].includes(row.kind) ? row.kind : 'cron'
      stmt.run(
        String(row.id),
        String(row.botId),
        String(row.name || row.id),
        kind,
        String(row.schedule || ''),
        String(row.prompt),
        row.enabled === false ? 0 : 1,
        String(row.lastRunAt || ''),
        String(row.lastStatus || ''),
        String(row.lastSummary || ''),
        String(row.updatedAt || ts),
      )
    }
    const bakFile = `${legacyFile}.bak`
    if (!fs.existsSync(bakFile)) {
      fs.copyFileSync(legacyFile, bakFile)
    }
  } catch {
    // 迁移失败不阻断启动
  }
}

export function getBotDb({ autoRecover = false } = {}) {
  const targetPath = botDbPath()
  if (cachedDb && cachedDbPath === targetPath) {
    if (autoRecover && recoveredDbPath !== targetPath) {
      recoveredDbPath = targetPath
      recoverOrphanBotJobs()
    }
    return cachedDb
  }
  closeBotDb()
  fs.mkdirSync(path.dirname(targetPath), { recursive: true })
  const db = new DatabaseSync(targetPath)
  initSchema(db)
  migrateLegacyTriggersIfNeeded(db)
  cachedDb = db
  cachedDbPath = targetPath
  if (autoRecover) {
    recoveredDbPath = targetPath
    recoverOrphanBotJobs()
  }
  return cachedDb
}

export function closeBotDb() {
  if (cachedDb) {
    try {
      cachedDb.close()
    } catch {}
  }
  cachedDb = null
  cachedDbPath = ''
  recoveredDbPath = ''
}

// ============================================================================
// Items CRUD & 乐观锁
// ============================================================================

const VALID_LINK_KINDS = new Set(['dispatch', 'artifact', 'file', 'url', 'automation'])

function normalizeItemLinks(links) {
  if (!Array.isArray(links)) return []
  const ts = nowIso()
  const out = []
  for (const raw of links) {
    if (!raw || typeof raw !== 'object') continue
    const target = String(raw.target || '').trim()
    const label = String(raw.label || target || '').trim()
    if (!target && !label) continue
    const kind = VALID_LINK_KINDS.has(raw.kind) ? raw.kind : 'url'
    const item = {
      id: String(raw.id || `lnk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`),
      kind,
      label,
      target,
      createdAt: String(raw.createdAt || ts),
    }
    if (raw.status !== undefined && raw.status !== null && String(raw.status).trim() !== '') {
      item.status = String(raw.status).trim()
    }
    out.push(item)
  }
  return out
}

function encodeItemCursor(updatedAt, id) {
  return Buffer.from(JSON.stringify({ u: String(updatedAt || ''), i: Number(id) }), 'utf8').toString('base64url')
}

function decodeItemCursor(cursor) {
  const raw = String(cursor || '').trim()
  if (!raw) return null
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'))
    if (parsed && typeof parsed.u === 'string' && Number.isInteger(Number(parsed.i))) {
      return { updatedAt: parsed.u, id: Number(parsed.i) }
    }
  } catch {}
  return null
}

function mapItemRow(row, counts = null) {
  if (!row) return null
  const seenAt = row.seen_at || ''
  const updatedAt = row.updated_at || ''
  const hasUnread = !seenAt || updatedAt > seenAt
  return {
    id: Number(row.id),
    title: row.title,
    description: row.description,
    doneMeans: row.done_means,
    ownerBotId: row.owner_bot_id,
    sessionId: row.session_id,
    sourceGroupId: row.source_group_id || '',
    sourceSessionId: row.source_session_id || '',
    seenAt,
    hasUnread,
    links: safeJsonParse(row.links_json, []),
    openJobsCount: counts ? Number(counts.openJobsCount || 0) : 0,
    openDelegationsCount: counts ? Number(counts.openDelegationsCount || 0) : 0,
    status: row.status,
    waitingNote: row.waiting_note,
    version: Number(row.version),
    createdAt: row.created_at,
    updatedAt,
  }
}

export function createBotItem({
  title,
  description = '',
  doneMeans = '',
  ownerBotId = '',
  sessionId = '',
  sourceGroupId = '',
  sourceSessionId = '',
  seenAt = '',
  links = [],
  status = 'in_progress',
  waitingNote = '',
} = {}) {
  const cleanTitle = String(title || '').trim()
  const cleanOwner = String(ownerBotId || '').trim()
  if (!cleanTitle) throw new Error('Item 缺少 title')
  if (!cleanOwner) throw new Error('Item 缺少 ownerBotId')
  const st = VALID_ITEM_STATUSES.has(status) ? status : 'in_progress'
  const ts = nowIso()
  const normalizedLinks = normalizeItemLinks(links)
  const db = getBotDb()
  const info = db
    .prepare(
      `INSERT INTO bot_items (
        title, description, done_means, owner_bot_id, session_id,
        source_group_id, source_session_id, seen_at, links_json,
        status, waiting_note, version, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      cleanTitle,
      String(description || ''),
      String(doneMeans || ''),
      cleanOwner,
      String(sessionId || ''),
      String(sourceGroupId || ''),
      String(sourceSessionId || ''),
      String(seenAt || ''),
      JSON.stringify(normalizedLinks),
      st,
      String(waitingNote || ''),
      ts,
      ts,
    )
  return getBotItem(Number(info.lastInsertRowid))
}

export function getBotItem(id) {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_items WHERE id = ?').get(numId)
  if (!row) return null
  const active = countActiveWorkForItem(numId)
  return mapItemRow(row, {
    openJobsCount: active.runningJobs,
    openDelegationsCount: active.pendingDelegations,
  })
}

function batchOpenWorkCounts(db, itemIds) {
  const map = new Map()
  if (!itemIds.length) return map
  const placeholders = itemIds.map(() => '?').join(', ')
  const jobRows = db
    .prepare(
      `SELECT item_id, COUNT(*) AS cnt FROM bot_jobs
       WHERE item_id IN (${placeholders}) AND status IN ('queued', 'running', 'needs_input')
       GROUP BY item_id`,
    )
    .all(...itemIds)
  for (const r of jobRows) {
    const id = Number(r.item_id)
    const entry = map.get(id) || { openJobsCount: 0, openDelegationsCount: 0 }
    entry.openJobsCount = Number(r.cnt || 0)
    map.set(id, entry)
  }
  const delRows = db
    .prepare(
      `SELECT item_id, COUNT(*) AS cnt FROM bot_delegations
       WHERE item_id IN (${placeholders}) AND status = 'pending'
       GROUP BY item_id`,
    )
    .all(...itemIds)
  for (const r of delRows) {
    const id = Number(r.item_id)
    const entry = map.get(id) || { openJobsCount: 0, openDelegationsCount: 0 }
    entry.openDelegationsCount = Number(r.cnt || 0)
    map.set(id, entry)
  }
  return map
}

export function listBotItems({
  status = '',
  sessionId = '',
  groupId = '',
  botId = '',
  keyword = '',
  cursor = '',
  limit = 50,
  offset = 0,
} = {}) {
  const db = getBotDb()
  const filterClauses = []
  const filterParams = []
  const normalizedStatus = String(status || '').trim()
  if (normalizedStatus === 'active' || normalizedStatus === 'open') {
    filterClauses.push(`status IN (${ACTIVE_ITEM_STATUSES.map(() => '?').join(', ')})`)
    filterParams.push(...ACTIVE_ITEM_STATUSES)
  } else if (normalizedStatus === 'closed') {
    filterClauses.push(`status IN (${CLOSED_ITEM_STATUSES.map(() => '?').join(', ')})`)
    filterParams.push(...CLOSED_ITEM_STATUSES)
  } else if (normalizedStatus && VALID_ITEM_STATUSES.has(normalizedStatus)) {
    filterClauses.push('status = ?')
    filterParams.push(normalizedStatus)
  }
  if (sessionId) {
    filterClauses.push('(session_id = ? OR source_session_id = ?)')
    filterParams.push(String(sessionId), String(sessionId))
  }
  if (groupId) {
    const gid = String(groupId).trim()
    filterClauses.push('(source_group_id = ? OR session_id = ?)')
    filterParams.push(gid, `group:${gid}`)
  }
  if (botId) {
    filterClauses.push('owner_bot_id = ?')
    filterParams.push(String(botId).trim())
  }
  if (keyword) {
    const kw = `%${String(keyword).trim().toLowerCase()}%`
    filterClauses.push('(LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(done_means) LIKE ?)')
    filterParams.push(kw, kw, kw)
  }

  const totalWhere = filterClauses.length > 0 ? `WHERE ${filterClauses.join(' AND ')}` : ''
  const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM bot_items ${totalWhere}`).get(...filterParams)
  const total = Number(totalRow?.cnt || 0)

  const lim = Math.max(1, Math.min(200, Number(limit) || 50))
  const off = Math.max(0, Number(offset) || 0)
  const parsedCursor = decodeItemCursor(cursor)

  const pageClauses = [...filterClauses]
  const pageParams = [...filterParams]
  let rows
  if (parsedCursor) {
    pageClauses.push('(updated_at < ? OR (updated_at = ? AND id < ?))')
    pageParams.push(parsedCursor.updatedAt, parsedCursor.updatedAt, parsedCursor.id)
    const pageWhere = `WHERE ${pageClauses.join(' AND ')}`
    rows = db
      .prepare(`SELECT * FROM bot_items ${pageWhere} ORDER BY updated_at DESC, id DESC LIMIT ?`)
      .all(...pageParams, lim + 1)
  } else {
    rows = db
      .prepare(`SELECT * FROM bot_items ${totalWhere} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`)
      .all(...filterParams, lim + 1, off)
  }

  const hasMore = rows.length > lim
  const sliced = hasMore ? rows.slice(0, lim) : rows
  const countsMap = batchOpenWorkCounts(
    db,
    sliced.map((r) => Number(r.id)),
  )
  const items = sliced.map((r) => mapItemRow(r, countsMap.get(Number(r.id)) || null))
  const lastItem = items.length > 0 ? items[items.length - 1] : null
  const nextCursor = hasMore && lastItem ? encodeItemCursor(lastItem.updatedAt, lastItem.id) : null

  return {
    items,
    total,
    limit: lim,
    offset: off,
    nextCursor,
    hasMore,
  }
}

export function countActiveWorkForItem(itemId) {
  const numId = Number(itemId)
  if (!Number.isInteger(numId) || numId <= 0) return { runningJobs: 0, pendingDelegations: 0 }
  const db = getBotDb()
  const j = db
    .prepare("SELECT COUNT(*) AS cnt FROM bot_jobs WHERE item_id = ? AND status IN ('queued', 'running', 'needs_input')")
    .get(numId)
  const d = db
    .prepare("SELECT COUNT(*) AS cnt FROM bot_delegations WHERE item_id = ? AND status = 'pending'")
    .get(numId)
  return {
    runningJobs: Number(j?.cnt || 0),
    pendingDelegations: Number(d?.cnt || 0),
  }
}

export function getOpenWorkForItem(itemId) {
  const numId = Number(itemId)
  if (!Number.isInteger(numId) || numId <= 0) {
    return { openJobs: [], openDelegations: [], runningJobs: 0, pendingDelegations: 0 }
  }
  const db = getBotDb()
  const openJobs = db
    .prepare("SELECT * FROM bot_jobs WHERE item_id = ? AND status IN ('queued', 'running', 'needs_input') ORDER BY started_at DESC")
    .all(numId)
    .map(mapJobRow)
  const openDelegations = db
    .prepare("SELECT * FROM bot_delegations WHERE item_id = ? AND status = 'pending' ORDER BY created_at ASC")
    .all(numId)
    .map(mapDelegationRow)
  return {
    openJobs,
    openDelegations,
    runningJobs: openJobs.length,
    pendingDelegations: openDelegations.length,
  }
}

/**
 * 更新 Item（支持乐观锁 version 校验、防误关校验、links 持久化）。
 * 若传入 expectedVersion（或回退读取 version）且不匹配，返回 { ok: false, code: 'VERSION_CONFLICT', status: 409, currentVersion, item }。
 */
export function updateBotItem(
  id,
  {
    title,
    description,
    doneMeans,
    ownerBotId,
    status,
    waitingNote,
    links,
    sourceGroupId,
    sourceSessionId,
    expectedVersion,
    version,
    force = false,
    reason = '',
  } = {},
) {
  const numId = Number(id)
  if (!Number.isInteger(numId) || numId <= 0) {
    return { ok: false, code: 'NOT_FOUND', status: 404, error: `Item 不存在：${id}` }
  }
  const current = getBotItem(numId)
  if (!current) {
    return { ok: false, code: 'NOT_FOUND', status: 404, error: `Item 不存在：${id}` }
  }
  if (status !== undefined && !VALID_ITEM_STATUSES.has(status)) {
    return { ok: false, code: 'INVALID_STATUS', status: 400, error: `非法 Item 状态：${status}` }
  }
  const isClosing = status === 'done' || status === 'cancelled'
  if (isClosing && !force) {
    const openWork = getOpenWorkForItem(numId)
    if (openWork.runningJobs > 0 || openWork.pendingDelegations > 0) {
      return {
        ok: false,
        code: 'ITEM_HAS_ACTIVE_WORK',
        status: 409,
        error: 'item_has_open_work',
        message: `Item #${numId} 仍有未完成任务（openJobs=${openWork.runningJobs}, openDelegations=${openWork.pendingDelegations}），传 force=true 可强制关闭`,
        openJobs: openWork.openJobs,
        openDelegations: openWork.openDelegations,
        active: { runningJobs: openWork.runningJobs, pendingDelegations: openWork.pendingDelegations },
      }
    }
  }

  const nextTitle = title !== undefined ? String(title).trim() : current.title
  const nextDesc = description !== undefined ? String(description) : current.description
  const nextDoneMeans = doneMeans !== undefined ? String(doneMeans) : current.doneMeans
  const nextOwner = ownerBotId !== undefined && String(ownerBotId).trim() ? String(ownerBotId).trim() : current.ownerBotId
  const nextStatus = status !== undefined ? status : current.status
  const nextWaiting = waitingNote !== undefined ? String(waitingNote) : current.waitingNote
  const nextLinks = links !== undefined ? normalizeItemLinks(links) : current.links
  const nextSourceGroupId = sourceGroupId !== undefined ? String(sourceGroupId || '') : current.sourceGroupId
  const nextSourceSessionId = sourceSessionId !== undefined ? String(sourceSessionId || '') : current.sourceSessionId
  const rawExpectedVersion = expectedVersion ?? version
  const checkVersion = rawExpectedVersion !== undefined && rawExpectedVersion !== null ? Number(rawExpectedVersion) : current.version
  const ts = nowIso()

  const db = getBotDb()
  const info = db
    .prepare(
      `UPDATE bot_items
       SET title = ?, description = ?, done_means = ?, owner_bot_id = ?, status = ?, waiting_note = ?,
           links_json = ?, source_group_id = ?, source_session_id = ?,
           version = version + 1, updated_at = ?
       WHERE id = ? AND version = ?`,
    )
    .run(
      nextTitle,
      nextDesc,
      nextDoneMeans,
      nextOwner,
      nextStatus,
      nextWaiting,
      JSON.stringify(nextLinks),
      nextSourceGroupId,
      nextSourceSessionId,
      ts,
      numId,
      checkVersion,
    )

  if (Number(info.changes) === 0) {
    const latest = getBotItem(numId)
    return {
      ok: false,
      code: 'VERSION_CONFLICT',
      status: 409,
      error: `乐观锁冲突：期望版本 ${checkVersion}，当前版本 ${latest?.version ?? '?'}`,
      currentVersion: latest?.version ?? null,
      item: latest,
    }
  }

  if (isClosing && force) {
    const cleanReason = String(reason || '').trim()
    addBotItemComment({
      itemId: numId,
      authorKind: 'system',
      authorId: 'system',
      body: cleanReason
        ? `工单已强制关闭（目标状态：${nextStatus}），原因：${cleanReason}`
        : `工单已强制关闭（目标状态：${nextStatus}）。`,
    })
  }

  return { ok: true, item: getBotItem(numId) }
}

export function upsertBotItemLinks(itemId, { links, add, removeIds } = {}) {
  const numId = Number(itemId)
  const current = getBotItem(numId)
  if (!current) {
    return { ok: false, code: 'NOT_FOUND', status: 404, error: `Item 不存在：${itemId}` }
  }
  let nextLinks = Array.isArray(current.links) ? [...current.links] : []
  if (Array.isArray(links)) {
    nextLinks = normalizeItemLinks(links)
  } else {
    if (Array.isArray(removeIds) && removeIds.length > 0) {
      const rmSet = new Set(removeIds.map(String))
      nextLinks = nextLinks.filter((l) => !rmSet.has(String(l.id)))
    }
    const toAdd = Array.isArray(add) ? add : add && typeof add === 'object' ? [add] : []
    for (const entry of normalizeItemLinks(toAdd)) {
      const idx = nextLinks.findIndex(
        (l) => l.id === entry.id || (l.kind === entry.kind && l.target && l.target === entry.target),
      )
      if (idx >= 0) {
        nextLinks[idx] = { ...nextLinks[idx], ...entry, id: nextLinks[idx].id }
      } else {
        nextLinks.push(entry)
      }
    }
  }
  const ts = nowIso()
  const db = getBotDb()
  db.prepare(
    `UPDATE bot_items SET links_json = ?, version = version + 1, updated_at = ? WHERE id = ?`,
  ).run(JSON.stringify(nextLinks), ts, numId)
  return { ok: true, item: getBotItem(numId) }
}

export function markBotItemSeen(itemId) {
  const numId = Number(itemId)
  const current = getBotItem(numId)
  if (!current) {
    return { ok: false, code: 'NOT_FOUND', status: 404, error: `Item 不存在：${itemId}` }
  }
  const now = nowIso()
  const seenAt = current.updatedAt && current.updatedAt > now ? current.updatedAt : now
  const db = getBotDb()
  db.prepare('UPDATE bot_items SET seen_at = ? WHERE id = ?').run(seenAt, numId)
  return { ok: true, item: getBotItem(numId) }
}

export function reassignBotItem(itemId, { botId, assigneeBotId, reason = '' } = {}) {
  const numId = Number(itemId)
  const current = getBotItem(numId)
  if (!current) {
    return { ok: false, code: 'NOT_FOUND', status: 404, error: `Item 不存在：${itemId}` }
  }
  const nextOwner = String(botId || assigneeBotId || '').trim()
  if (!nextOwner) {
    return { ok: false, code: 'INVALID_BOT_ID', status: 400, error: '缺少目标负责人 botId' }
  }
  const prevOwner = current.ownerBotId
  const ts = nowIso()
  const db = getBotDb()
  db.prepare(
    'UPDATE bot_items SET owner_bot_id = ?, version = version + 1, updated_at = ? WHERE id = ?',
  ).run(nextOwner, ts, numId)
  const cleanReason = String(reason || '').trim()
  const comment = addBotItemComment({
    itemId: numId,
    authorKind: 'system',
    authorId: 'system',
    body: cleanReason
      ? `工单负责人已从 ${prevOwner} 转派给 ${nextOwner}，原因：${cleanReason}`
      : `工单负责人已从 ${prevOwner} 转派给 ${nextOwner}。`,
  })
  return { ok: true, item: getBotItem(numId), comment }
}

function mapCommentRow(row) {
  if (!row) return null
  return {
    id: Number(row.id),
    itemId: Number(row.item_id),
    authorKind: row.author_kind,
    authorId: row.author_id,
    body: row.body,
    asks: safeJsonParse(row.asks_json, []),
    attachments: safeJsonParse(row.attachments_json, []),
    createdAt: row.created_at,
  }
}

export function addBotItemComment({
  itemId,
  authorKind = 'owner',
  authorId = 'owner',
  body = '',
  asks = [],
  attachments = [],
} = {}) {
  const numId = Number(itemId)
  if (!Number.isInteger(numId) || numId <= 0) throw new Error(`无效 itemId：${itemId}`)
  const kind = ['owner', 'bot', 'system'].includes(authorKind) ? authorKind : 'owner'
  const ts = nowIso()
  const db = getBotDb()
  const info = db
    .prepare(
      `INSERT INTO bot_item_comments (item_id, author_kind, author_id, body, asks_json, attachments_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      numId,
      kind,
      String(authorId || kind),
      String(body || ''),
      JSON.stringify(Array.isArray(asks) ? asks : []),
      JSON.stringify(Array.isArray(attachments) ? attachments : []),
      ts,
    )
  const row = db.prepare('SELECT * FROM bot_item_comments WHERE id = ?').get(Number(info.lastInsertRowid))
  return mapCommentRow(row)
}

export function listBotItemComments(itemId) {
  const numId = Number(itemId)
  if (!Number.isInteger(numId) || numId <= 0) return []
  const db = getBotDb()
  const rows = db.prepare('SELECT * FROM bot_item_comments WHERE item_id = ? ORDER BY id ASC').all(numId)
  return rows.map(mapCommentRow)
}

// ============================================================================
// Jobs CRUD & 孤儿任务恢复
// ============================================================================

function mapJobRow(row) {
  if (!row) return null
  const result = safeJsonParse(row.result_json, null)
  const dagSpec = safeJsonParse(row.dag_spec_json, null)
  return {
    jobId: row.job_id,
    itemId: row.item_id != null ? Number(row.item_id) : null,
    parentJobId: row.parent_job_id,
    sessionId: row.session_id,
    kind: row.kind,
    botId: row.bot_id,
    task: row.task,
    status: row.status,
    dagSpec: dagSpec && Object.keys(dagSpec).length > 0 ? dagSpec : null,
    result: result && Object.keys(result).length > 0 ? result : null,
    summary: result?.summary || row.error || '',
    error: row.error,
    workspacePath: row.workspace_path,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    updatedAt: row.updated_at,
  }
}

export function insertBotJob({
  jobId,
  itemId = null,
  parentJobId = '',
  sessionId = '',
  kind = 'single',
  botId = '',
  task = '',
  status = 'running',
  dagSpec = null,
  workspacePath = '',
  startedAt = nowIso(),
} = {}) {
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO bot_jobs (
      job_id, item_id, parent_job_id, session_id, kind, bot_id, task, status,
      dag_spec_json, result_json, error, workspace_path, started_at, finished_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', '', ?, ?, '', ?)`,
  ).run(
    String(jobId),
    itemId != null ? Number(itemId) : null,
    String(parentJobId || ''),
    String(sessionId || ''),
    ['single', 'dag', 'dag_node'].includes(kind) ? kind : 'single',
    String(botId || ''),
    String(task || ''),
    VALID_JOB_STATUSES.has(status) ? status : 'running',
    JSON.stringify(dagSpec || {}),
    String(workspacePath || ''),
    String(startedAt),
    ts,
  )
  return getBotJobRow(jobId)
}

export function updateBotJob(jobId, { status, result, error, finishedAt } = {}) {
  const db = getBotDb()
  const existing = getBotJobRow(jobId)
  if (!existing) return null
  const nextStatus = status && VALID_JOB_STATUSES.has(status) ? status : existing.status
  const nextResult = result !== undefined ? result : existing.result
  const nextError = error !== undefined ? String(error) : existing.error
  const nextFinished = finishedAt !== undefined ? String(finishedAt) : existing.finishedAt
  const ts = nowIso()
  db.prepare(
    `UPDATE bot_jobs
     SET status = ?, result_json = ?, error = ?, finished_at = ?, updated_at = ?
     WHERE job_id = ?`,
  ).run(nextStatus, JSON.stringify(nextResult || {}), nextError, nextFinished, ts, String(jobId))
  return getBotJobRow(jobId)
}

export function getBotJobRow(jobId) {
  const jid = String(jobId || '').trim()
  if (!jid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_jobs WHERE job_id = ?').get(jid)
  return mapJobRow(row)
}

export function listBotJobRows({ itemId = null, status = '', sessionId = '', botId = '', limit = 100 } = {}) {
  const db = getBotDb()
  const clauses = []
  const params = []
  if (itemId != null && Number.isInteger(Number(itemId))) {
    clauses.push('item_id = ?')
    params.push(Number(itemId))
  }
  if (status && VALID_JOB_STATUSES.has(status)) {
    clauses.push('status = ?')
    params.push(status)
  }
  if (sessionId) {
    clauses.push('session_id = ?')
    params.push(String(sessionId))
  }
  if (botId) {
    clauses.push('bot_id = ?')
    params.push(String(botId))
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const lim = Math.max(1, Math.min(500, Number(limit) || 100))
  const rows = db
    .prepare(`SELECT * FROM bot_jobs ${where} ORDER BY started_at DESC, rowid DESC LIMIT ?`)
    .all(...params, lim)
  return rows.map(mapJobRow)
}

/**
 * 服务启动崩溃恢复：将残留 status='running' 的孤儿任务标为 failed，
 * 并向关联 Item 写入系统评论。
 */
export function recoverOrphanBotJobs() {
  const db = getBotDb()
  const orphans = db.prepare("SELECT * FROM bot_jobs WHERE status = 'running'").all()
  if (!orphans.length) return []
  const ts = nowIso()
  const reason = '服务重启导致任务中断，可点击重试'
  const updateStmt = db.prepare(
    "UPDATE bot_jobs SET status = 'failed', error = ?, finished_at = ?, updated_at = ? WHERE job_id = ?",
  )
  const recovered = []
  for (const row of orphans) {
    updateStmt.run(reason, ts, ts, row.job_id)
    if (row.item_id != null) {
      try {
        addBotItemComment({
          itemId: Number(row.item_id),
          authorKind: 'system',
          authorId: 'system',
          body: `后台任务 ${row.job_id} 因服务重启中断，已自动标记为失败，可点击重试。`,
        })
      } catch {}
    }
    recovered.push(getBotJobRow(row.job_id))
  }
  return recovered
}

// ============================================================================
// Delegations CRUD（ask_owner 挂起与断点恢复）
// ============================================================================

function mapDelegationRow(row) {
  if (!row) return null
  return {
    taskId: row.task_id,
    jobId: row.job_id,
    itemId: row.item_id != null ? Number(row.item_id) : null,
    botId: row.bot_id,
    task: row.task,
    context: row.context,
    messages: safeJsonParse(row.messages_json, []),
    question: row.question,
    options: safeJsonParse(row.options_json, []),
    recommendedIdx: row.recommended_idx != null ? Number(row.recommended_idx) : null,
    depth: Number(row.depth),
    callChain: safeJsonParse(row.call_chain_json, []),
    status: row.status,
    answer: row.answer,
    createdAt: row.created_at,
    answeredAt: row.answered_at,
  }
}

export function createBotDelegation({
  taskId,
  jobId = '',
  itemId = null,
  botId,
  task,
  context = '',
  messages = [],
  question,
  options = [],
  recommendedIdx = null,
  depth = 0,
  callChain = [],
} = {}) {
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO bot_delegations (
      task_id, job_id, item_id, bot_id, task, context, messages_json,
      question, options_json, recommended_idx, depth, call_chain_json,
      status, answer, created_at, answered_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, '')`,
  ).run(
    String(taskId),
    String(jobId || ''),
    itemId != null ? Number(itemId) : null,
    String(botId || ''),
    String(task || ''),
    String(context || ''),
    JSON.stringify(Array.isArray(messages) ? messages : []),
    String(question || ''),
    JSON.stringify(Array.isArray(options) ? options : []),
    recommendedIdx != null ? Number(recommendedIdx) : null,
    Number(depth || 0),
    JSON.stringify(Array.isArray(callChain) ? callChain : []),
    ts,
  )
  return getBotDelegation(taskId)
}

export function getBotDelegation(taskId) {
  const tid = String(taskId || '').trim()
  if (!tid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_delegations WHERE task_id = ?').get(tid)
  return mapDelegationRow(row)
}

export function listBotDelegations({ status = '', itemId = null, botId = '', limit = 100, order = 'desc' } = {}) {
  const db = getBotDb()
  const clauses = []
  const params = []
  if (status && ['pending', 'answered', 'cancelled'].includes(status)) {
    clauses.push('status = ?')
    params.push(status)
  }
  if (itemId != null && Number.isInteger(Number(itemId))) {
    clauses.push('item_id = ?')
    params.push(Number(itemId))
  }
  if (botId) {
    clauses.push('bot_id = ?')
    params.push(String(botId))
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const lim = Math.max(1, Math.min(500, Number(limit) || 100))
  const dir = String(order || 'desc').toLowerCase() === 'asc' ? 'ASC' : 'DESC'
  const rows = db
    .prepare(`SELECT * FROM bot_delegations ${where} ORDER BY created_at ${dir}, rowid ${dir} LIMIT ?`)
    .all(...params, lim)
  return rows.map(mapDelegationRow)
}

export function markBotDelegationAnswered(taskId, answer) {
  const tid = String(taskId || '').trim()
  const db = getBotDb()
  const ts = nowIso()
  const info = db
    .prepare(
      "UPDATE bot_delegations SET status = 'answered', answer = ?, answered_at = ? WHERE task_id = ? AND status = 'pending'",
    )
    .run(String(answer || ''), ts, tid)
  if (Number(info.changes) === 0) return null
  return getBotDelegation(tid)
}

// ============================================================================
// Events 审计与断线补发
// ============================================================================

export function appendBotEvent({ eventType, itemId = null, jobId = '', sessionId = '', payload = {} } = {}) {
  const db = getBotDb()
  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO bot_events (event_type, item_id, job_id, session_id, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      String(eventType || 'unknown'),
      itemId != null ? Number(itemId) : null,
      String(jobId || ''),
      String(sessionId || ''),
      JSON.stringify(payload ?? {}),
      ts,
    )
  return {
    seq: Number(info.lastInsertRowid),
    eventType: String(eventType || 'unknown'),
    itemId: itemId != null ? Number(itemId) : null,
    jobId: String(jobId || ''),
    sessionId: String(sessionId || ''),
    timestamp: ts,
    payload: payload ?? {},
  }
}

export function listBotEventsAfter(lastSeq = 0, { sessionId = '', limit = 200 } = {}) {
  const db = getBotDb()
  const seq = Math.max(0, Number(lastSeq) || 0)
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200))
  const rows = sessionId
    ? db
        .prepare(
          "SELECT * FROM bot_events WHERE seq > ? AND (session_id = ? OR session_id = '') ORDER BY seq ASC LIMIT ?",
        )
        .all(seq, String(sessionId), lim)
    : db.prepare('SELECT * FROM bot_events WHERE seq > ? ORDER BY seq ASC LIMIT ?').all(seq, lim)
  return rows.map((row) => ({
    seq: Number(row.seq),
    eventType: row.event_type,
    itemId: row.item_id != null ? Number(row.item_id) : null,
    jobId: row.job_id,
    sessionId: row.session_id,
    timestamp: row.created_at,
    payload: safeJsonParse(row.payload_json, {}),
  }))
}

// ============================================================================
// Triggers & Trigger Runs CRUD
// ============================================================================

function mapTriggerRow(row) {
  if (!row) return null
  return {
    id: row.id,
    botId: row.bot_id,
    itemId: row.item_id != null ? Number(row.item_id) : null,
    name: row.name,
    kind: row.kind,
    schedule: row.schedule || '',
    timezone: row.timezone || '',
    eventFilter: row.event_filter || '',
    deadlineAt: row.deadline_at || '',
    once: Number(row.once || 0) === 1,
    webhookSecret: row.webhook_secret || '',
    prompt: row.prompt || '',
    enabled: Number(row.enabled ?? 1) === 1,
    lastRunAt: row.last_run_at || '',
    lastStatus: row.last_status || '',
    lastSummary: row.last_summary || '',
    nextRunAt: row.next_run_at || '',
    updatedAt: row.updated_at || '',
  }
}

export function listBotTriggerRows({ kind = '', enabled = null, botId = '' } = {}) {
  const db = getBotDb()
  const clauses = []
  const params = []
  if (kind && ['cron', 'webhook', 'wait'].includes(kind)) {
    clauses.push('kind = ?')
    params.push(kind)
  }
  if (enabled !== null && enabled !== undefined) {
    clauses.push('enabled = ?')
    params.push(enabled ? 1 : 0)
  }
  if (botId) {
    clauses.push('bot_id = ?')
    params.push(String(botId))
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = db.prepare(`SELECT * FROM bot_triggers ${where} ORDER BY updated_at DESC, id ASC`).all(...params)
  return rows.map(mapTriggerRow)
}

export function getBotTriggerRow(id) {
  const tid = String(id || '').trim()
  if (!tid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_triggers WHERE id = ?').get(tid)
  return mapTriggerRow(row)
}

export function upsertBotTriggerRow(trigger) {
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO bot_triggers (
      id, bot_id, item_id, name, kind, schedule, timezone, event_filter, deadline_at,
      once, webhook_secret, prompt, enabled, last_run_at, last_status,
      last_summary, next_run_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      bot_id = excluded.bot_id,
      item_id = excluded.item_id,
      name = excluded.name,
      kind = excluded.kind,
      schedule = excluded.schedule,
      timezone = excluded.timezone,
      event_filter = excluded.event_filter,
      deadline_at = excluded.deadline_at,
      once = excluded.once,
      webhook_secret = excluded.webhook_secret,
      prompt = excluded.prompt,
      enabled = excluded.enabled,
      last_run_at = excluded.last_run_at,
      last_status = excluded.last_status,
      last_summary = excluded.last_summary,
      next_run_at = excluded.next_run_at,
      updated_at = excluded.updated_at`,
  ).run(
    String(trigger.id),
    String(trigger.botId),
    trigger.itemId != null ? Number(trigger.itemId) : null,
    String(trigger.name || trigger.id),
    String(trigger.kind || 'cron'),
    String(trigger.schedule || ''),
    String(trigger.timezone || ''),
    String(trigger.eventFilter || ''),
    String(trigger.deadlineAt || ''),
    trigger.once ? 1 : 0,
    String(trigger.webhookSecret || ''),
    String(trigger.prompt || ''),
    trigger.enabled === false ? 0 : 1,
    String(trigger.lastRunAt || ''),
    String(trigger.lastStatus || ''),
    String(trigger.lastSummary || ''),
    String(trigger.nextRunAt || ''),
    ts,
  )
  return getBotTriggerRow(trigger.id)
}

export function deleteBotTriggerRow(id) {
  const tid = String(id || '').trim()
  if (!tid) return false
  const db = getBotDb()
  const info = db.prepare('DELETE FROM bot_triggers WHERE id = ?').run(tid)
  return Number(info.changes) > 0
}

export function updateBotTriggerRunState(id, patch = {}) {
  const tid = String(id || '').trim()
  if (!tid) return null
  const db = getBotDb()
  const sets = ['updated_at = ?']
  const params = [nowIso()]
  if (patch.enabled !== undefined) {
    sets.push('enabled = ?')
    params.push(patch.enabled ? 1 : 0)
  }
  if (patch.lastRunAt !== undefined) {
    sets.push('last_run_at = ?')
    params.push(String(patch.lastRunAt || ''))
  }
  if (patch.lastStatus !== undefined) {
    sets.push('last_status = ?')
    params.push(String(patch.lastStatus || ''))
  }
  if (patch.lastSummary !== undefined) {
    sets.push('last_summary = ?')
    params.push(String(patch.lastSummary || '').slice(0, 400))
  }
  if (patch.nextRunAt !== undefined) {
    sets.push('next_run_at = ?')
    params.push(String(patch.nextRunAt || ''))
  }
  params.push(tid)
  db.prepare(`UPDATE bot_triggers SET ${sets.join(', ')} WHERE id = ?`).run(...params)
  return getBotTriggerRow(tid)
}

/**
 * 原子抢占一次性触发器（enabled: 1 -> 0），确保事件与 Deadline 并发到达时仅触发一次。
 */
export function claimBotTriggerOnce(id) {
  const tid = String(id || '').trim()
  if (!tid) return false
  const db = getBotDb()
  const info = db
    .prepare('UPDATE bot_triggers SET enabled = 0, updated_at = ? WHERE id = ? AND enabled = 1')
    .run(nowIso(), tid)
  return Number(info.changes) > 0
}

export function insertBotTriggerRun({
  triggerId,
  jobId = '',
  status = 'done',
  reason = '',
  summary = '',
  startedAt = '',
  finishedAt = '',
} = {}) {
  const db = getBotDb()
  const ts = nowIso()
  const info = db
    .prepare(
      `INSERT INTO bot_trigger_runs (trigger_id, job_id, status, reason, summary, started_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      String(triggerId || ''),
      String(jobId || ''),
      String(status || 'done'),
      String(reason || ''),
      String(summary || '').slice(0, 800),
      String(startedAt || ts),
      String(finishedAt || ts),
    )
  return {
    id: Number(info.lastInsertRowid),
    triggerId: String(triggerId || ''),
    jobId: String(jobId || ''),
    status: String(status || 'done'),
    reason: String(reason || ''),
    summary: String(summary || '').slice(0, 800),
    startedAt: String(startedAt || ts),
    finishedAt: String(finishedAt || ts),
  }
}

export function listBotTriggerRuns(triggerId = '', { limit = 50 } = {}) {
  const db = getBotDb()
  const lim = Math.max(1, Math.min(200, Number(limit) || 50))
  const tid = String(triggerId || '').trim()
  const rows = tid
    ? db
        .prepare('SELECT * FROM bot_trigger_runs WHERE trigger_id = ? ORDER BY id DESC LIMIT ?')
        .all(tid, lim)
    : db.prepare('SELECT * FROM bot_trigger_runs ORDER BY id DESC LIMIT ?').all(lim)
  return rows.map((row) => ({
    id: Number(row.id),
    triggerId: row.trigger_id,
    jobId: row.job_id,
    status: row.status,
    reason: row.reason,
    summary: row.summary,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  }))
}

// ============================================================================
// Multi-Bot Group Chats CRUD
// ============================================================================

function mapGroupRow(row) {
  if (!row) return null
  const parsedPaused = safeJsonParse(row.paused_bot_ids, [])
  return {
    id: row.id,
    name: row.name,
    memberBotIds: safeJsonParse(row.member_bot_ids, []),
    pausedBotIds: Array.isArray(parsedPaused) ? parsedPaused : [],
    defaultBotId: row.default_bot_id || '',
    sessionId: row.session_id || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createBotGroupRow({ id, name, memberBotIds = [], pausedBotIds = [], defaultBotId = '', sessionId = '' } = {}) {
  const db = getBotDb()
  const ts = nowIso()
  const gid = String(id || `grp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`).trim()
  const members = Array.isArray(memberBotIds) ? [...new Set(memberBotIds.map((x) => String(x || '').trim()).filter(Boolean))] : []
  const memberSet = new Set(members)
  const paused = Array.isArray(pausedBotIds)
    ? [...new Set(pausedBotIds.map((x) => String(x || '').trim()).filter((x) => x && memberSet.has(x)))]
    : []
  const defBot = String(defaultBotId || members[0] || '').trim()
  db.prepare(
    `INSERT INTO bot_group_chats (id, name, member_bot_ids, paused_bot_ids, default_bot_id, session_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(gid, String(name || '多 Bot 协作群').trim(), JSON.stringify(members), JSON.stringify(paused), defBot, String(sessionId || ''), ts, ts)
  return getBotGroupRow(gid)
}

export function getBotGroupRow(groupId) {
  const gid = String(groupId || '').trim()
  if (!gid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_group_chats WHERE id = ?').get(gid)
  return mapGroupRow(row)
}

export function listBotGroupRows() {
  const db = getBotDb()
  const rows = db.prepare('SELECT * FROM bot_group_chats ORDER BY updated_at DESC').all()
  return rows.map(mapGroupRow)
}

export function updateBotGroupRow(groupId, { name, memberBotIds, defaultBotId, pausedBotIds } = {}) {
  const gid = String(groupId || '').trim()
  const current = getBotGroupRow(gid)
  if (!current) return null
  const db = getBotDb()
  const nextName = name !== undefined ? String(name || current.name).trim() : current.name
  const nextMembers =
    memberBotIds !== undefined
      ? [...new Set((Array.isArray(memberBotIds) ? memberBotIds : []).map((x) => String(x || '').trim()).filter(Boolean))]
      : current.memberBotIds
  const nextMemberSet = new Set(nextMembers)
  const rawPaused =
    pausedBotIds !== undefined
      ? (Array.isArray(pausedBotIds) ? pausedBotIds : [])
      : (Array.isArray(current.pausedBotIds) ? current.pausedBotIds : [])
  const nextPaused = [...new Set(rawPaused.map((x) => String(x || '').trim()).filter((x) => x && nextMemberSet.has(x)))]
  const nextDefault =
    defaultBotId !== undefined ? String(defaultBotId || '').trim() : current.defaultBotId || nextMembers[0] || ''
  db.prepare(
    'UPDATE bot_group_chats SET name = ?, member_bot_ids = ?, paused_bot_ids = ?, default_bot_id = ?, updated_at = ? WHERE id = ?',
  ).run(nextName, JSON.stringify(nextMembers), JSON.stringify(nextPaused), nextDefault, nowIso(), gid)
  return getBotGroupRow(gid)
}

export function deleteBotGroupRow(groupId) {
  const gid = String(groupId || '').trim()
  if (!gid) return null
  const existing = getBotGroupRow(gid)
  if (!existing) return null
  const db = getBotDb()
  db.prepare('DELETE FROM bot_group_messages WHERE group_id = ?').run(gid)
  db.prepare('DELETE FROM bot_group_chats WHERE id = ?').run(gid)
  return existing
}

export function clearBotGroupMessagesRow(groupId) {
  const gid = String(groupId || '').trim()
  if (!gid) return null
  const existing = getBotGroupRow(gid)
  if (!existing) return null
  const db = getBotDb()
  const info = db.prepare('DELETE FROM bot_group_messages WHERE group_id = ?').run(gid)
  const clearedCount = Number(info.changes || 0)
  const ts = nowIso()
  const baseSessionId = String(existing.sessionId || `group:${gid}`).replace(/:r[a-z0-9-]+$/i, '')
  const epochSuffix = `r${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const nextSessionId = `${baseSessionId}:${epochSuffix}`
  db.prepare('UPDATE bot_group_chats SET session_id = ?, updated_at = ? WHERE id = ?').run(nextSessionId, ts, gid)
  return {
    group: getBotGroupRow(gid),
    clearedCount,
    clearedAt: ts,
  }
}

export function deleteBotGroupMessagesByBot(groupId, botId) {
  const gid = String(groupId || '').trim()
  const bid = String(botId || '').trim()
  if (!gid || !bid) return 0
  const db = getBotDb()
  const info = db
    .prepare("DELETE FROM bot_group_messages WHERE group_id = ? AND sender_kind = 'bot' AND sender_id = ?")
    .run(gid, bid)
  return Number(info.changes || 0)
}

function buildReplyToPreview(refRow) {
  if (!refRow) return null
  const snippet = String(refRow.content || '').replace(/\s+/g, ' ').trim().slice(0, 120)
  return {
    id: Number(refRow.id),
    senderName: String(refRow.sender_name || refRow.sender_id || ''),
    snippet,
  }
}

function normalizeReplyToMessageId(raw) {
  if (raw == null || raw === '') return null
  const num = Number(raw)
  return Number.isInteger(num) && num > 0 ? num : null
}

function mapGroupMessageRow(row, replyToPreview = null) {
  if (!row) return null
  const metadata = safeJsonParse(row.metadata_json, {})
  const replyToMessageId =
    normalizeReplyToMessageId(row.reply_to_message_id) ??
    normalizeReplyToMessageId(metadata?.replyToMessageId)
  const mapped = {
    id: Number(row.id),
    groupId: row.group_id,
    senderKind: row.sender_kind,
    senderId: row.sender_id,
    senderName: row.sender_name,
    content: row.content,
    mentions: safeJsonParse(row.mentions_json, []),
    relayDepth: Number(row.relay_depth || 0),
    itemId: row.item_id != null ? Number(row.item_id) : null,
    artifactId: String(row.artifact_id || ''),
    replyToMessageId,
    metadata,
    createdAt: row.created_at,
  }
  if (replyToPreview) {
    mapped.replyToPreview = replyToPreview
  }
  return mapped
}

export function insertBotGroupMessage({
  groupId,
  senderKind = 'owner',
  senderId = 'owner',
  senderName = '',
  content = '',
  mentions = [],
  relayDepth = 0,
  itemId = null,
  artifactId = '',
  replyToMessageId = null,
  metadata = {},
} = {}) {
  const db = getBotDb()
  const ts = nowIso()
  const rawKind = String(senderKind || 'owner').trim().toLowerCase()
  const normalizedKind =
    rawKind === 'user' || rawKind === 'owner'
      ? 'owner'
      : rawKind === 'bot' || rawKind === 'system'
        ? rawKind
        : 'owner'
  const cleanSenderId = String(senderId || (normalizedKind === 'system' ? 'system' : 'owner')).trim() || 'owner'
  const cleanSenderName =
    String(senderName || '').trim() ||
    (normalizedKind === 'owner' ? '我' : normalizedKind === 'system' ? '系统' : cleanSenderId)
  const metaObj = metadata && typeof metadata === 'object' ? { ...metadata } : {}
  const normalizedReplyToId =
    normalizeReplyToMessageId(replyToMessageId) ?? normalizeReplyToMessageId(metaObj.replyToMessageId)
  if (normalizedReplyToId != null) {
    metaObj.replyToMessageId = normalizedReplyToId
  }
  const info = db
    .prepare(
      `INSERT INTO bot_group_messages (
        group_id, sender_kind, sender_id, sender_name, content, mentions_json, relay_depth, item_id, artifact_id, reply_to_message_id, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      String(groupId),
      normalizedKind,
      cleanSenderId,
      cleanSenderName,
      String(content || ''),
      JSON.stringify(Array.isArray(mentions) ? mentions : []),
      Number(relayDepth || 0),
      itemId != null ? Number(itemId) : null,
      String(artifactId || ''),
      normalizedReplyToId,
      JSON.stringify(metaObj),
      ts,
    )
  db.prepare('UPDATE bot_group_chats SET updated_at = ? WHERE id = ?').run(ts, String(groupId))
  return getBotGroupMessageRow(Number(info.lastInsertRowid))
}

export function getBotGroupMessageRow(messageId) {
  const id = Number(messageId)
  if (!Number.isInteger(id) || id <= 0) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_group_messages WHERE id = ?').get(id)
  if (!row) return null
  const metadata = safeJsonParse(row.metadata_json, {})
  const replyToId =
    normalizeReplyToMessageId(row.reply_to_message_id) ??
    normalizeReplyToMessageId(metadata?.replyToMessageId)
  let preview = null
  if (replyToId != null) {
    const refRow = db
      .prepare('SELECT id, sender_id, sender_name, content FROM bot_group_messages WHERE id = ?')
      .get(replyToId)
    preview = buildReplyToPreview(refRow)
  }
  return mapGroupMessageRow(row, preview)
}

export function listBotGroupMessageRows(groupId, { limit = 200 } = {}) {
  const gid = String(groupId || '').trim()
  if (!gid) return []
  const db = getBotDb()
  const lim = Math.max(1, Math.min(500, Number(limit) || 200))
  const rows = db
    .prepare('SELECT * FROM bot_group_messages WHERE group_id = ? ORDER BY id DESC LIMIT ?')
    .all(gid, lim)
    .reverse()

  const replyIds = new Set()
  for (const row of rows) {
    const metadata = safeJsonParse(row.metadata_json, {})
    const rid =
      normalizeReplyToMessageId(row.reply_to_message_id) ??
      normalizeReplyToMessageId(metadata?.replyToMessageId)
    if (rid != null) replyIds.add(rid)
  }

  const previewById = new Map()
  if (replyIds.size > 0) {
    const idList = [...replyIds]
    const placeholders = idList.map(() => '?').join(', ')
    const refRows = db
      .prepare(`SELECT id, sender_id, sender_name, content FROM bot_group_messages WHERE id IN (${placeholders})`)
      .all(...idList)
    for (const refRow of refRows) {
      previewById.set(Number(refRow.id), buildReplyToPreview(refRow))
    }
  }

  return rows.map((row) => {
    const metadata = safeJsonParse(row.metadata_json, {})
    const rid =
      normalizeReplyToMessageId(row.reply_to_message_id) ??
      normalizeReplyToMessageId(metadata?.replyToMessageId)
    const preview = rid != null ? previewById.get(rid) || null : null
    return mapGroupMessageRow(row, preview)
  })
}

export function updateBotGroupMessage(messageId, { content, mentions, metadata } = {}) {
  const id = Number(messageId)
  if (!Number.isInteger(id) || id <= 0) return null
  const db = getBotDb()
  const existing = db.prepare('SELECT * FROM bot_group_messages WHERE id = ?').get(id)
  if (!existing) return null
  const nextContent = content !== undefined ? String(content) : existing.content
  const nextMentionsJson =
    mentions !== undefined
      ? JSON.stringify(Array.isArray(mentions) ? mentions : [])
      : existing.mentions_json
  const nextMetadataJson =
    metadata !== undefined
      ? JSON.stringify(metadata && typeof metadata === 'object' ? metadata : {})
      : existing.metadata_json
  const ts = nowIso()
  db.prepare(
    'UPDATE bot_group_messages SET content = ?, mentions_json = ?, metadata_json = ? WHERE id = ?',
  ).run(nextContent, nextMentionsJson, nextMetadataJson, id)
  db.prepare('UPDATE bot_group_chats SET updated_at = ? WHERE id = ?').run(ts, existing.group_id)
  return getBotGroupMessageRow(id)
}

export function linkGroupMessageItem(messageId, itemId) {
  const id = Number(messageId)
  if (!Number.isInteger(id) || id <= 0) return null
  const db = getBotDb()
  db.prepare('UPDATE bot_group_messages SET item_id = ? WHERE id = ?').run(Number(itemId), id)
  return getBotGroupMessageRow(id)
}

export function linkGroupMessageArtifact(messageId, artifactId) {
  const id = Number(messageId)
  if (!Number.isInteger(id) || id <= 0) return null
  const db = getBotDb()
  db.prepare('UPDATE bot_group_messages SET artifact_id = ? WHERE id = ?').run(String(artifactId || ''), id)
  return getBotGroupMessageRow(id)
}

// ============================================================================
// P2: bot_artifacts CRUD
// ============================================================================

function mapArtifactRow(row, { includeContent = true } = {}) {
  if (!row) return null
  const base = {
    id: row.id,
    title: row.title,
    kind: row.kind,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes || 0),
    summary: row.summary || '',
    metadata: safeJsonParse(row.metadata_json, {}),
    itemId: row.item_id != null ? Number(row.item_id) : null,
    sessionId: row.session_id || '',
    groupId: row.group_id || '',
    createdBy: row.created_by || 'system',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
  if (includeContent) {
    base.content = row.content || ''
  }
  return base
}

export function insertBotArtifactRow({
  id,
  title,
  kind,
  mimeType,
  content = '',
  sizeBytes = 0,
  summary = '',
  metadata = {},
  itemId = null,
  sessionId = '',
  groupId = '',
  createdBy = 'system',
} = {}) {
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO bot_artifacts (
      id, title, kind, mime_type, content, size_bytes, summary, metadata_json,
      item_id, session_id, group_id, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(id),
    String(title || ''),
    String(kind || 'text'),
    String(mimeType || 'text/plain'),
    String(content || ''),
    Number(sizeBytes || 0),
    String(summary || ''),
    JSON.stringify(metadata && typeof metadata === 'object' ? metadata : {}),
    itemId != null && itemId !== '' ? Number(itemId) : null,
    String(sessionId || ''),
    String(groupId || ''),
    String(createdBy || 'system'),
    ts,
    ts,
  )
  return getBotArtifactRow(id)
}

export function getBotArtifactRow(id, { includeContent = true } = {}) {
  const aid = String(id || '').trim()
  if (!aid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_artifacts WHERE id = ?').get(aid)
  return mapArtifactRow(row, { includeContent })
}

export function listBotArtifactRows({
  kind = '',
  itemId = null,
  sessionId = '',
  groupId = '',
  includeContent = false,
  limit = 100,
  offset = 0,
} = {}) {
  const db = getBotDb()
  const clauses = []
  const params = []
  if (kind) {
    clauses.push('kind = ?')
    params.push(String(kind))
  }
  if (itemId != null && itemId !== '') {
    clauses.push('item_id = ?')
    params.push(Number(itemId))
  }
  if (sessionId) {
    clauses.push('session_id = ?')
    params.push(String(sessionId))
  }
  if (groupId) {
    clauses.push('group_id = ?')
    params.push(String(groupId))
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const lim = Math.max(1, Math.min(500, Number(limit) || 100))
  const off = Math.max(0, Number(offset) || 0)
  const rows = db
    .prepare(`SELECT * FROM bot_artifacts ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`)
    .all(...params, lim, off)
  return rows.map((r) => mapArtifactRow(r, { includeContent }))
}

export function updateBotArtifactRow(id, patch = {}) {
  const current = getBotArtifactRow(id, { includeContent: true })
  if (!current) return null
  const db = getBotDb()
  const ts = nowIso()
  const nextTitle = patch.title !== undefined ? String(patch.title) : current.title
  const nextKind = patch.kind !== undefined ? String(patch.kind) : current.kind
  const nextMimeType = patch.mimeType !== undefined ? String(patch.mimeType) : current.mimeType
  const nextContent = patch.content !== undefined ? String(patch.content) : current.content
  const nextSizeBytes = patch.sizeBytes !== undefined ? Number(patch.sizeBytes) : current.sizeBytes
  const nextSummary = patch.summary !== undefined ? String(patch.summary) : current.summary
  const nextMetadata = patch.metadata !== undefined ? patch.metadata : current.metadata
  const nextItemId =
    patch.itemId !== undefined ? (patch.itemId != null && patch.itemId !== '' ? Number(patch.itemId) : null) : current.itemId
  const nextSessionId = patch.sessionId !== undefined ? String(patch.sessionId || '') : current.sessionId
  const nextGroupId = patch.groupId !== undefined ? String(patch.groupId || '') : current.groupId
  db.prepare(
    `UPDATE bot_artifacts
     SET title = ?, kind = ?, mime_type = ?, content = ?, size_bytes = ?, summary = ?,
         metadata_json = ?, item_id = ?, session_id = ?, group_id = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextTitle,
    nextKind,
    nextMimeType,
    nextContent,
    nextSizeBytes,
    nextSummary,
    JSON.stringify(nextMetadata && typeof nextMetadata === 'object' ? nextMetadata : {}),
    nextItemId,
    nextSessionId,
    nextGroupId,
    ts,
    String(id),
  )
  return getBotArtifactRow(id, { includeContent: true })
}

export function deleteBotArtifactRow(id) {
  const aid = String(id || '').trim()
  if (!aid) return false
  const db = getBotDb()
  const res = db.prepare('DELETE FROM bot_artifacts WHERE id = ?').run(aid)
  return Number(res.changes || 0) > 0
}

export function clearBotArtifactRows() {
  const db = getBotDb()
  const res = db.prepare('DELETE FROM bot_artifacts').run()
  return Number(res.changes || 0)
}

// ============================================================================
// P2: bot_connectors CRUD
// ============================================================================

function mapConnectorRow(row) {
  if (!row) return null
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    authMode: row.auth_mode,
    config: safeJsonParse(row.config_json, {}),
    credentialsEnc: row.credentials_enc || '',
    enabled: Boolean(row.enabled),
    status: row.status || 'unconfigured',
    lastTestedAt: row.last_tested_at || '',
    lastError: row.last_error || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function upsertBotConnectorRow({
  id,
  provider,
  name,
  authMode = 'token',
  config = {},
  credentialsEnc,
  enabled = true,
  status = 'unconfigured',
  lastTestedAt = '',
  lastError = '',
} = {}) {
  const db = getBotDb()
  const existing = getBotConnectorRow(id)
  const ts = nowIso()
  const nextCredsEnc = credentialsEnc !== undefined ? String(credentialsEnc || '') : existing?.credentialsEnc || ''
  if (!existing) {
    db.prepare(
      `INSERT INTO bot_connectors (
        id, provider, name, auth_mode, config_json, credentials_enc,
        enabled, status, last_tested_at, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(id),
      String(provider),
      String(name || id),
      authMode === 'oauth' ? 'oauth' : 'token',
      JSON.stringify(config && typeof config === 'object' ? config : {}),
      nextCredsEnc,
      enabled ? 1 : 0,
      String(status || 'unconfigured'),
      String(lastTestedAt || ''),
      String(lastError || ''),
      ts,
      ts,
    )
  } else {
    db.prepare(
      `UPDATE bot_connectors
       SET provider = ?, name = ?, auth_mode = ?, config_json = ?, credentials_enc = ?,
           enabled = ?, status = ?, last_tested_at = ?, last_error = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      String(provider || existing.provider),
      String(name ?? existing.name),
      authMode === 'oauth' ? 'oauth' : 'token',
      JSON.stringify(config && typeof config === 'object' ? config : existing.config),
      nextCredsEnc,
      enabled === undefined ? (existing.enabled ? 1 : 0) : enabled ? 1 : 0,
      String(status ?? existing.status),
      String(lastTestedAt ?? existing.lastTestedAt),
      String(lastError ?? existing.lastError),
      ts,
      String(id),
    )
  }
  return getBotConnectorRow(id)
}

export function getBotConnectorRow(id) {
  const cid = String(id || '').trim()
  if (!cid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_connectors WHERE id = ?').get(cid)
  return mapConnectorRow(row)
}

export function listBotConnectorRows({ provider = '', enabled = null } = {}) {
  const db = getBotDb()
  const clauses = []
  const params = []
  if (provider) {
    clauses.push('provider = ?')
    params.push(String(provider))
  }
  if (enabled !== null && enabled !== undefined) {
    clauses.push('enabled = ?')
    params.push(enabled ? 1 : 0)
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const rows = db.prepare(`SELECT * FROM bot_connectors ${where} ORDER BY updated_at DESC`).all(...params)
  return rows.map(mapConnectorRow)
}

export function deleteBotConnectorRow(id) {
  const cid = String(id || '').trim()
  if (!cid) return false
  const db = getBotDb()
  const res = db.prepare('DELETE FROM bot_connectors WHERE id = ?').run(cid)
  return Number(res.changes || 0) > 0
}

export function updateBotConnectorTestState(id, { status, lastTestedAt, lastError = '' } = {}) {
  const cid = String(id || '').trim()
  if (!cid) return null
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `UPDATE bot_connectors
     SET status = ?, last_tested_at = ?, last_error = ?, updated_at = ?
     WHERE id = ?`,
  ).run(String(status || 'connected'), String(lastTestedAt || ts), String(lastError || ''), ts, cid)
  return getBotConnectorRow(cid)
}

// ============================================================================
// P2: bot_suggestions CRUD & bot_kv_settings
// ============================================================================

function mapSuggestionRow(row) {
  if (!row) return null
  return {
    id: row.id,
    fingerprint: row.fingerprint || '',
    source: row.source || 'system',
    severity: row.severity || 'info',
    title: row.title,
    description: row.description || '',
    recommendedAction: row.recommended_action || '',
    ownerBotId: row.owner_bot_id || '',
    relatedItemId: row.related_item_id != null ? Number(row.related_item_id) : null,
    relatedJobId: row.related_job_id || '',
    relatedEventSeq: row.related_event_seq != null ? Number(row.related_event_seq) : null,
    payload: safeJsonParse(row.payload_json, {}),
    status: row.status || 'pending',
    acceptedItemId: row.accepted_item_id != null ? Number(row.accepted_item_id) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function findPendingSuggestionByFingerprint(fingerprint) {
  const fp = String(fingerprint || '').trim()
  if (!fp) return null
  const db = getBotDb()
  const row = db
    .prepare("SELECT * FROM bot_suggestions WHERE fingerprint = ? AND status = 'pending' LIMIT 1")
    .get(fp)
  return mapSuggestionRow(row)
}

export function insertBotSuggestionRow({
  id,
  fingerprint = '',
  source = 'system',
  severity = 'info',
  title,
  description = '',
  recommendedAction = '',
  ownerBotId = '',
  relatedItemId = null,
  relatedJobId = '',
  relatedEventSeq = null,
  payload = {},
} = {}) {
  const db = getBotDb()
  const ts = nowIso()
  const sev = ['info', 'warn', 'high'].includes(severity) ? severity : 'info'
  db.prepare(
    `INSERT INTO bot_suggestions (
      id, fingerprint, source, severity, title, description, recommended_action,
      owner_bot_id, related_item_id, related_job_id, related_event_seq,
      payload_json, status, accepted_item_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?)`,
  ).run(
    String(id),
    String(fingerprint || ''),
    String(source || 'system'),
    sev,
    String(title || ''),
    String(description || ''),
    String(recommendedAction || ''),
    String(ownerBotId || ''),
    relatedItemId != null && relatedItemId !== '' ? Number(relatedItemId) : null,
    String(relatedJobId || ''),
    relatedEventSeq != null ? Number(relatedEventSeq) : null,
    JSON.stringify(payload && typeof payload === 'object' ? payload : {}),
    ts,
    ts,
  )
  return getBotSuggestionRow(id)
}

export function getBotSuggestionRow(id) {
  const sid = String(id || '').trim()
  if (!sid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_suggestions WHERE id = ?').get(sid)
  return mapSuggestionRow(row)
}

export function listBotSuggestionRows({ status = '', source = '', limit = 100 } = {}) {
  const db = getBotDb()
  const clauses = []
  const params = []
  if (status) {
    clauses.push('status = ?')
    params.push(String(status))
  }
  if (source) {
    clauses.push('source = ?')
    params.push(String(source))
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const lim = Math.max(1, Math.min(500, Number(limit) || 100))
  const rows = db
    .prepare(`SELECT * FROM bot_suggestions ${where} ORDER BY updated_at DESC LIMIT ?`)
    .all(...params, lim)
  return rows.map(mapSuggestionRow)
}

export function updateBotSuggestionStatus(id, { status, acceptedItemId = undefined } = {}) {
  const current = getBotSuggestionRow(id)
  if (!current) return null
  const db = getBotDb()
  const ts = nowIso()
  const nextStatus = ['pending', 'accepted', 'dismissed'].includes(status) ? status : current.status
  const nextAcceptedId =
    acceptedItemId !== undefined
      ? acceptedItemId != null
        ? Number(acceptedItemId)
        : null
      : current.acceptedItemId
  db.prepare(
    `UPDATE bot_suggestions SET status = ?, accepted_item_id = ?, updated_at = ? WHERE id = ?`,
  ).run(nextStatus, nextAcceptedId, ts, String(id))
  return getBotSuggestionRow(id)
}

export function getBotKvSetting(key, fallback = null) {
  const k = String(key || '').trim()
  if (!k) return fallback
  const db = getBotDb()
  const row = db.prepare('SELECT value_json FROM bot_kv_settings WHERE key = ?').get(k)
  if (!row) return fallback
  return safeJsonParse(row.value_json, fallback)
}

export function setBotKvSetting(key, value) {
  const k = String(key || '').trim()
  if (!k) return null
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO bot_kv_settings (key, value_json, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(k, JSON.stringify(value ?? {}), ts)
  return value
}

// ---------- Bot 1v1 Direct (Home Chat) Sessions & Messages ----------

function mapDirectSessionRow(row) {
  if (!row) return null
  return {
    sessionId: row.session_id,
    botId: row.bot_id,
    title: row.title || '',
    active: Boolean(row.active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapDirectMessageRow(row) {
  if (!row) return null
  const meta = safeJsonParse(row.metadata_json, {})
  return {
    id: Number(row.id),
    sessionId: row.session_id,
    botId: row.bot_id,
    role: row.role,
    senderName: row.sender_name || '',
    content: row.content,
    metadata: meta && typeof meta === 'object' ? meta : {},
    createdAt: row.created_at,
  }
}

export function createBotDirectSession({ sessionId, botId, title = '', active = true } = {}) {
  const sid = String(sessionId || '').trim()
  const bid = String(botId || '').trim()
  if (!sid) throw new Error('缺少 sessionId')
  if (!bid) throw new Error('缺少 botId')
  const db = getBotDb()
  const ts = nowIso()
  db.prepare(
    `INSERT INTO bot_direct_sessions (session_id, bot_id, title, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(sid, bid, String(title || '').trim(), active ? 1 : 0, ts, ts)
  return getBotDirectSession(sid)
}

export function getBotDirectSession(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  const db = getBotDb()
  const row = db.prepare('SELECT * FROM bot_direct_sessions WHERE session_id = ?').get(sid)
  return mapDirectSessionRow(row)
}

export function getActiveBotDirectSession(botId) {
  const bid = String(botId || '').trim()
  if (!bid) return null
  const db = getBotDb()
  const row = db
    .prepare(
      'SELECT * FROM bot_direct_sessions WHERE bot_id = ? AND active = 1 ORDER BY updated_at DESC LIMIT 1',
    )
    .get(bid)
  return mapDirectSessionRow(row)
}

export function listBotDirectSessions(botId, { limit = 100 } = {}) {
  const bid = String(botId || '').trim()
  if (!bid) return []
  const db = getBotDb()
  const lim = Math.max(1, Math.min(500, Number(limit) || 100))
  const rows = db
    .prepare(
      'SELECT * FROM bot_direct_sessions WHERE bot_id = ? ORDER BY active DESC, updated_at DESC LIMIT ?',
    )
    .all(bid, lim)
  return rows.map(mapDirectSessionRow)
}

export function archiveBotDirectSession(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  const db = getBotDb()
  const ts = nowIso()
  db.prepare('UPDATE bot_direct_sessions SET active = 0, updated_at = ? WHERE session_id = ?').run(ts, sid)
  return getBotDirectSession(sid)
}

export function updateBotDirectSessionMeta(sessionId, { title, updatedAt } = {}) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  const current = getBotDirectSession(sid)
  if (!current) return null
  const db = getBotDb()
  const nextTitle = typeof title === 'string' ? title.trim() : current.title
  const nextUpdatedAt = updatedAt || nowIso()
  db.prepare('UPDATE bot_direct_sessions SET title = ?, updated_at = ? WHERE session_id = ?').run(
    nextTitle,
    nextUpdatedAt,
    sid,
  )
  return getBotDirectSession(sid)
}

export function insertBotDirectMessage({
  sessionId,
  botId,
  role = 'user',
  senderName = '',
  content = '',
  metadata = {},
} = {}) {
  const sid = String(sessionId || '').trim()
  const bid = String(botId || '').trim()
  if (!sid) throw new Error('缺少 sessionId')
  if (!bid) throw new Error('缺少 botId')
  const normalizedRole = ['user', 'assistant', 'system'].includes(role) ? role : 'user'
  const db = getBotDb()
  const ts = nowIso()
  const cleanMeta = metadata && typeof metadata === 'object' ? metadata : {}
  const info = db
    .prepare(
      `INSERT INTO bot_direct_messages (session_id, bot_id, role, sender_name, content, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      sid,
      bid,
      normalizedRole,
      String(senderName || '').trim(),
      String(content ?? ''),
      JSON.stringify(cleanMeta),
      ts,
    )
  db.prepare('UPDATE bot_direct_sessions SET updated_at = ? WHERE session_id = ?').run(ts, sid)
  const row = db
    .prepare('SELECT * FROM bot_direct_messages WHERE id = ?')
    .get(Number(info.lastInsertRowid))
  return mapDirectMessageRow(row)
}

export function listBotDirectMessages(sessionId, { limit = 200 } = {}) {
  const sid = String(sessionId || '').trim()
  if (!sid) return []
  const db = getBotDb()
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200))
  const rows = db
    .prepare('SELECT * FROM bot_direct_messages WHERE session_id = ? ORDER BY id DESC LIMIT ?')
    .all(sid, lim)
  return rows.reverse().map(mapDirectMessageRow)
}

export function deleteBotDirectSession(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  const existing = getBotDirectSession(sid)
  if (!existing) return null
  const db = getBotDb()
  db.prepare('DELETE FROM bot_direct_messages WHERE session_id = ?').run(sid)
  db.prepare('DELETE FROM bot_direct_sessions WHERE session_id = ?').run(sid)
  return existing
}

export function deleteBotDirectSessionsByBot(botId) {
  const bid = String(botId || '').trim()
  if (!bid) return 0
  const db = getBotDb()
  db.prepare('DELETE FROM bot_direct_messages WHERE bot_id = ?').run(bid)
  const info = db.prepare('DELETE FROM bot_direct_sessions WHERE bot_id = ?').run(bid)
  return Number(info.changes || 0)
}

export function deleteBotJobRow(jobId) {
  const jid = String(jobId || '').trim()
  if (!jid) return false
  const db = getBotDb()
  const info = db.prepare('DELETE FROM bot_jobs WHERE job_id = ?').run(jid)
  return Number(info.changes || 0) > 0
}

export function deleteBotJobsByBot(botId) {
  const bid = String(botId || '').trim()
  if (!bid) return 0
  const db = getBotDb()
  const info = db.prepare('DELETE FROM bot_jobs WHERE bot_id = ?').run(bid)
  return Number(info.changes || 0)
}

export function deleteBotDelegation(taskId) {
  const tid = String(taskId || '').trim()
  if (!tid) return false
  const db = getBotDb()
  const info = db.prepare('DELETE FROM bot_delegations WHERE task_id = ?').run(tid)
  return Number(info.changes || 0) > 0
}

export function deleteBotDelegationsByBot(botId) {
  const bid = String(botId || '').trim()
  if (!bid) return 0
  const db = getBotDb()
  const info = db.prepare('DELETE FROM bot_delegations WHERE bot_id = ?').run(bid)
  return Number(info.changes || 0)
}

// ============================================================================
// Orchestration 状态机持久化映射与事务辅助
// ============================================================================

export function mapOrchRunRow(row) {
  if (!row) return null
  return {
    id: String(row.id),
    itemId: row.item_id == null ? null : Number(row.item_id),
    groupId: String(row.group_id || ''),
    coordinatorBotId: String(row.coordinator_bot_id || ''),
    objective: String(row.objective || ''),
    status: String(row.status || 'running'),
    consumerGeneration: Number(row.consumer_generation ?? 1),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }
}

export function mapOrchTaskRow(row) {
  if (!row) return null
  const deps = safeJsonParse(row.depends_on_json, [])
  return {
    id: String(row.id),
    runId: String(row.run_id),
    taskKey: String(row.task_key),
    title: String(row.title || ''),
    botId: String(row.bot_id || ''),
    prompt: String(row.prompt || ''),
    dependsOn: Array.isArray(deps) ? deps.map((d) => String(d)) : [],
    status: String(row.status || 'pending'),
    activeDispatchId: row.active_dispatch_id == null ? null : String(row.active_dispatch_id),
    attemptCount: Number(row.attempt_count ?? 0),
    maxAttempts: Number(row.max_attempts ?? 3),
    result: String(row.result || ''),
    error: String(row.error || ''),
    lastHeartbeatAt: row.last_heartbeat_at == null ? null : String(row.last_heartbeat_at),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }
}

export function mapOrchGateRow(row) {
  if (!row) return null
  const opts = safeJsonParse(row.options_json, [])
  return {
    id: String(row.id),
    runId: String(row.run_id),
    taskId: String(row.task_id),
    title: String(row.title || ''),
    question: String(row.question || ''),
    options: Array.isArray(opts) ? opts : [],
    status: String(row.status || 'pending'),
    resolution: String(row.resolution || ''),
    resolvedBy: String(row.resolved_by || ''),
    deadlineAt: row.deadline_at == null ? null : String(row.deadline_at),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }
}

export function mapOrchMessageRow(row) {
  if (!row) return null
  const payload = safeJsonParse(row.payload_json, {})
  return {
    id: String(row.id),
    runId: String(row.run_id),
    taskId: row.task_id == null ? null : String(row.task_id),
    dispatchId: row.dispatch_id == null ? null : String(row.dispatch_id),
    type: String(row.type || 'status'),
    priority: String(row.priority || 'normal'),
    senderBotId: String(row.sender_bot_id || ''),
    recipientBotId: String(row.recipient_bot_id || ''),
    payload: payload && typeof payload === 'object' ? payload : {},
    deliveryStatus: String(row.delivery_status || 'outstanding'),
    consumerGeneration: Number(row.consumer_generation ?? 1),
    createdAt: String(row.created_at || ''),
    ackedAt: row.acked_at == null ? null : String(row.acked_at),
  }
}

let activeTxDepth = 0

export function withBotDbTransaction(fn) {
  const db = getBotDb()
  const isOuter = activeTxDepth === 0
  activeTxDepth += 1
  if (isOuter) {
    db.exec('BEGIN IMMEDIATE')
  }
  try {
    const res = fn(db)
    if (isOuter) {
      db.exec('COMMIT')
    }
    return res
  } catch (err) {
    if (isOuter) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // ignore rollback error
      }
    }
    throw err
  } finally {
    activeTxDepth -= 1
  }
}
