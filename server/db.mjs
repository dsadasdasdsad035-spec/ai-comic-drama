/**
 * 项目数据层（SQLite 版）：node:sqlite 单文件库，替代逐个 project.json。
 *
 * 为什么用内置 node:sqlite：零依赖（不用装 better-sqlite3），Node 22.13+ 自带，
 * 同步 API 足够本项目单用户场景；实验性警告无害。
 *
 * 关键设计：
 * 1. **首次启动自动迁移**：扫描各项目目录下的 project.json 灌库；原 json 文件保留不删，
 *    作为迁移前的冷备份（之后不再回读，真相源切到 DB）。
 * 2. **对外 API 与 data.mjs 完全同形**：listProjects / readProject / writeProject /
 *    createProject / mergeShots，路由层零改动。
 * 3. **shots.extra JSON 列兜底未知字段**：画布的 marks / candidates 等不建列，
 *    原样收进 extra，读时展开 —— 结构演进不丢数据。
 * 4. writeProject 合并语义不变：只更新传入的顶层字段，没传的一律保留。
 */
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { projectHealthCore } from '../src/promptAuditCore.mjs'

const UNSAFE_NAME_RE = /[\/\\\x00-\x1f\x7f]/
const DOTS_ONLY_RE = /^\.+$/
const MAX_NAME_CHARS = 100
const MAX_NAME_UTF8_BYTES = 200
const SCHEMA_VERSION = 1

export function isSafeProjectName(name) {
  const v = String(name ?? '').trim()
  if (!v) return false
  if (v.length > MAX_NAME_CHARS || Buffer.byteLength(v, 'utf8') > MAX_NAME_UTF8_BYTES) return false
  if (DOTS_ONLY_RE.test(v) || v.includes('..')) return false
  if (UNSAFE_NAME_RE.test(v)) return false
  return true
}

/** 项目名放行合法中文/Unicode 与常规历史字符，严格拦截路径穿越与控制字符 */
export function safeProjectName(name) {
  const v = String(name ?? '').trim()
  if (!isSafeProjectName(v)) throw new Error(`项目名不合法：${v}`)
  return v
}

/** 项目根目录（与 data.mjs 相同的解析顺序），DB 文件就放这个目录下 */
export function resolveRoot(appRoot) {
  const env = process.env.SB_PROJECTS_DIR
  if (env) return path.resolve(env)
  const sibling = path.resolve(appRoot, '..', 'manga-pipeline', 'projects')
  if (fs.existsSync(sibling)) return sibling
  const local = path.resolve(appRoot, 'projects')
  fs.mkdirSync(local, { recursive: true })
  return local
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  title      TEXT DEFAULT '',
  style      TEXT DEFAULT '',
  aspect     TEXT DEFAULT '16:9',
  source     TEXT DEFAULT '',
  logline    TEXT DEFAULT '',
  revision   INTEGER DEFAULT 0,
  extra      TEXT DEFAULT '{}',
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS characters (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  name     TEXT NOT NULL,
  role     TEXT DEFAULT '',
  age      TEXT DEFAULT '',
  look_cn  TEXT DEFAULT '',
  look_en  TEXT DEFAULT '',
  palette  TEXT DEFAULT '',
  keywords TEXT DEFAULT '[]',
  sort     INTEGER DEFAULT 0,
  image    TEXT DEFAULT '',
  candidates TEXT DEFAULT '[]',
  active_idx INTEGER,
  expressions TEXT DEFAULT '',
  expression_sheet TEXT DEFAULT '',
  voice TEXT DEFAULT '',
  voice_provider TEXT DEFAULT '',
  voice_model_key TEXT DEFAULT '',
  voice_sample TEXT DEFAULT '',
  reference_images TEXT DEFAULT '[]',
  UNIQUE(project_id, name)
);
CREATE TABLE IF NOT EXISTS assets (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  kind     TEXT DEFAULT 'image',
  title    TEXT DEFAULT '',
  url      TEXT DEFAULT '',
  note     TEXT DEFAULT '',
  tags     TEXT DEFAULT '[]',
  design_id TEXT DEFAULT '',
  canvas_id TEXT DEFAULT '',
  sort     INTEGER DEFAULT 0,
  extra      TEXT DEFAULT '{}'
);
-- 画布节点几何：只存位置，不存内容。node_key 形如 shot:E01-S03 / asset:<canvasId>。
-- 单独成表而不是加列到 assets/shots：assets 落库是整表替换，几何跟着重写会因一次漏传就丢位置。
CREATE TABLE IF NOT EXISTS canvas_layouts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  node_key   TEXT NOT NULL,
  x          REAL NOT NULL,
  y          REAL NOT NULL,
  updated_at TEXT,
  UNIQUE(project_id, node_key)
);
CREATE TABLE IF NOT EXISTS designs (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  design_id  TEXT NOT NULL,
  kind       TEXT NOT NULL,
  subtype    TEXT DEFAULT '',
  name       TEXT NOT NULL,
  refs       TEXT DEFAULT '[]',
  summary_cn TEXT DEFAULT '',
  prompt_en  TEXT DEFAULT '',
  keywords   TEXT DEFAULT '[]',
  image      TEXT DEFAULT '',
  candidates TEXT DEFAULT '[]',
  active_idx INTEGER,
  views      TEXT DEFAULT '{}',
  sort       INTEGER DEFAULT 0,
  UNIQUE(project_id, design_id)
);
CREATE TABLE IF NOT EXISTS lexicon_whitebox (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  sheet_id   TEXT NOT NULL,
  payload    TEXT NOT NULL,
  sort       INTEGER DEFAULT 0,
  updated_at TEXT,
  UNIQUE(project_id, sheet_id)
);
CREATE TABLE IF NOT EXISTS material3d_scenes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  scene_id   TEXT NOT NULL,
  payload    TEXT NOT NULL,
  sort       INTEGER DEFAULT 0,
  updated_at TEXT,
  UNIQUE(project_id, scene_id)
);
CREATE TABLE IF NOT EXISTS scene_layouts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  layout_id  TEXT NOT NULL,
  episode    INTEGER,
  scene_no   INTEGER,
  layout     TEXT NOT NULL,
  sort       INTEGER DEFAULT 0,
  updated_at TEXT,
  UNIQUE(project_id, layout_id)
);
CREATE TABLE IF NOT EXISTS episodes (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  no       INTEGER NOT NULL,
  title    TEXT DEFAULT '',
  hook     TEXT DEFAULT '',
  target_seconds INTEGER,
  sort     INTEGER DEFAULT 0,
  UNIQUE(project_id, no)
);
CREATE TABLE IF NOT EXISTS scenes (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  ep_no    INTEGER NOT NULL,
  no       INTEGER,
  slug     TEXT DEFAULT '',
  place    TEXT DEFAULT '',
  time     TEXT DEFAULT '',
  beats    TEXT DEFAULT '',
  characters TEXT DEFAULT '[]',
  intensity INTEGER,
  tone     TEXT DEFAULT '',
  sort     INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shots (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL,
  shot_id   TEXT NOT NULL,
  episode   INTEGER,
  no        TEXT DEFAULT '',
  seconds   REAL,
  size      TEXT DEFAULT '',
  move      TEXT DEFAULT '',
  desc      TEXT DEFAULT '',
  dialogue  TEXT DEFAULT '[]',
  cast      TEXT DEFAULT '[]',
  keyframe_prompt TEXT DEFAULT '',
  keyframe  TEXT DEFAULT '',
  video_prompt TEXT DEFAULT '',
  clip      TEXT DEFAULT '',
  hand_edited TEXT DEFAULT '[]',
  extra     TEXT DEFAULT '{}',
  sort      INTEGER DEFAULT 0,
  updated_at TEXT,
  UNIQUE(project_id, shot_id)
);
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS skill_overrides (
  skill_id     TEXT PRIMARY KEY,
  body         TEXT NOT NULL,
  base_version INTEGER,
  updated_at   TEXT
);
CREATE TABLE IF NOT EXISTS skill_installs (
  skill_id     TEXT PRIMARY KEY,
  provider     TEXT NOT NULL DEFAULT 'skillhub',
  slug         TEXT DEFAULT '',
  namespace    TEXT DEFAULT '',
  version      TEXT DEFAULT '',
  text         TEXT NOT NULL,
  meta         TEXT DEFAULT '{}',
  installed_at TEXT
);
CREATE TABLE IF NOT EXISTS mcp_servers (
  server_id    TEXT PRIMARY KEY,
  market_id    TEXT DEFAULT '',
  name         TEXT NOT NULL,
  description  TEXT DEFAULT '',
  transport    TEXT NOT NULL DEFAULT 'http',
  url          TEXT DEFAULT '',
  command      TEXT DEFAULT '',
  args         TEXT DEFAULT '[]',
  headers      TEXT DEFAULT '{}',
  environment  TEXT DEFAULT '{}',
  auth_type    TEXT DEFAULT '',
  auth_secret  TEXT DEFAULT '',
  timeout_sec  INTEGER DEFAULT 60,
  creative_chat INTEGER DEFAULT 0,
  icon_url     TEXT DEFAULT '',
  installed_at TEXT
);
CREATE TABLE IF NOT EXISTS chat_threads (
  project       TEXT NOT NULL,
  surface       TEXT NOT NULL,
  episode       INTEGER NOT NULL DEFAULT 0,
  shot_id       TEXT NOT NULL DEFAULT '',
  messages      TEXT NOT NULL DEFAULT '[]',
  active_skills TEXT NOT NULL DEFAULT '[]',
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (project, surface, episode, shot_id)
);
-- 创意会话：按 project 归属；空 project 表示历史未绑定会话
CREATE TABLE IF NOT EXISTS creative_sessions (
  id         TEXT PRIMARY KEY,
  title      TEXT DEFAULT '',
  mode       TEXT DEFAULT 'plan',
  project    TEXT DEFAULT '',
  expert_id  TEXT DEFAULT '',
  created_at TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS creative_threads (
  session_id    TEXT PRIMARY KEY,
  messages      TEXT NOT NULL DEFAULT '[]',
  active_skills TEXT NOT NULL DEFAULT '[]',
  updated_at    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS creative_sources (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  kind        TEXT DEFAULT 'video',
  platform    TEXT DEFAULT '',
  platform_id TEXT DEFAULT '',
  author      TEXT DEFAULT '',
  title       TEXT DEFAULT '',
  url         TEXT DEFAULT '',
  cover       TEXT DEFAULT '',
  file        TEXT DEFAULT '',
  bytes       INTEGER DEFAULT 0,
  duration    REAL,
  width       INTEGER,
  height      INTEGER,
  fps         REAL,
  bitrate     INTEGER,
  vcodec      TEXT DEFAULT '',
  acodec      TEXT DEFAULT '',
  has_audio   INTEGER DEFAULT 0,
  meta        TEXT DEFAULT '{}',
  created_at  TEXT
);
CREATE TABLE IF NOT EXISTS creative_shots (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id  TEXT NOT NULL,
  idx        INTEGER NOT NULL,
  start      REAL NOT NULL,
  end        REAL NOT NULL,
  frames     TEXT DEFAULT '[]',
  status     TEXT DEFAULT 'pending',
  analysis   TEXT DEFAULT '',
  updated_at TEXT,
  UNIQUE(source_id, idx)
);
CREATE TABLE IF NOT EXISTS creative_artifacts (
  id          TEXT PRIMARY KEY,
  session_id  TEXT NOT NULL,
  source_id   TEXT DEFAULT '',
  kind        TEXT DEFAULT 'reverse',
  title       TEXT DEFAULT '',
  payload     TEXT DEFAULT '{}',
  model_label TEXT DEFAULT '',
  created_at  TEXT
);
-- 成片版本：导出成功即落库，发布台以它为唯一发布对象
CREATE TABLE IF NOT EXISTS deliverables (
  id         TEXT PRIMARY KEY,
  project    TEXT NOT NULL,
  episode    INTEGER NOT NULL DEFAULT 0,
  version    INTEGER NOT NULL,
  title      TEXT DEFAULT '',
  url        TEXT NOT NULL,
  srt_url    TEXT DEFAULT '',
  width      INTEGER,
  height     INTEGER,
  duration   REAL,
  bytes      INTEGER,
  source     TEXT DEFAULT 'export',
  config     TEXT DEFAULT '{}',
  auto_draft_note TEXT DEFAULT '',
  created_at TEXT,
  updated_at TEXT,
  UNIQUE(project, episode, version)
);
-- 平台账号：只存 profile 目录与状态，不存 cookie/token
CREATE TABLE IF NOT EXISTS publish_accounts (
  id              TEXT PRIMARY KEY,
  platform        TEXT NOT NULL,
  label           TEXT DEFAULT '',
  profile_dir     TEXT NOT NULL,
  status          TEXT DEFAULT 'unknown',
  last_checked_at TEXT,
  auto_draft      INTEGER DEFAULT 0,
  created_at      TEXT,
  updated_at      TEXT
);
-- 一次平台目标执行；同一幂等键可有多轮 run_no
CREATE TABLE IF NOT EXISTS publish_jobs (
  id              TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL,
  run_no          INTEGER DEFAULT 1,
  deliverable_id  TEXT NOT NULL,
  project         TEXT NOT NULL,
  episode         INTEGER DEFAULT 0,
  platform        TEXT NOT NULL,
  account_id      TEXT DEFAULT '',
  mode            TEXT NOT NULL,
  state           TEXT NOT NULL,
  stage           TEXT DEFAULT '',
  error_code      TEXT DEFAULT '',
  error_message   TEXT DEFAULT '',
  work_url        TEXT DEFAULT '',
  deliverable_url TEXT DEFAULT '',
  payload         TEXT DEFAULT '{}',
  created_at      TEXT,
  started_at      TEXT,
  ended_at        TEXT
);
CREATE TABLE IF NOT EXISTS publish_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     TEXT NOT NULL,
  state      TEXT DEFAULT '',
  stage      TEXT DEFAULT '',
  message    TEXT DEFAULT '',
  created_at TEXT
);
-- 暂存提交意图：助手只能生成这张卡，用户确认后才建任务。
-- config 存的是确认时的唯一依据，不接受确认请求里再传一份配置。
CREATE TABLE IF NOT EXISTS publish_intents (
  id             TEXT PRIMARY KEY,
  deliverable_id TEXT NOT NULL,
  project        TEXT NOT NULL,
  episode        INTEGER DEFAULT 0,
  source         TEXT DEFAULT 'assistant',
  config_hash    TEXT NOT NULL,
  config         TEXT DEFAULT '{}',
  targets        TEXT DEFAULT '[]',
  preflight      TEXT DEFAULT '{}',
  state          TEXT DEFAULT 'staged',
  job_ids        TEXT DEFAULT '[]',
  reason         TEXT DEFAULT '',
  created_at     TEXT,
  expires_at     TEXT,
  confirmed_at   TEXT
);
-- 在线素材来源留档：不放 assets 表，因为画布同步会整表替换 assets
CREATE TABLE IF NOT EXISTS stock_imports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL,
  provider    TEXT NOT NULL,
  item_id     TEXT NOT NULL,
  asset_url   TEXT NOT NULL,
  media_type  TEXT DEFAULT '',
  title       TEXT DEFAULT '',
  author      TEXT DEFAULT '',
  author_url  TEXT DEFAULT '',
  source_url  TEXT DEFAULT '',
  license     TEXT DEFAULT '',
  license_url TEXT DEFAULT '',
  attribution TEXT DEFAULT '',
  width       INTEGER,
  height      INTEGER,
  duration    REAL,
  bytes       INTEGER,
  created_at  TEXT,
  UNIQUE(project_id, provider, item_id)
);
CREATE INDEX IF NOT EXISTS idx_stock_imports_url ON stock_imports(project_id, asset_url);
-- 知识库是独立命名的资源，与项目无关（项目删了库还在）。
-- id 由本应用生成：库能改名（改名不该换 id），上游 slug 也可能变（撞名后缀 /
-- 控制台重建），所以两者分开存。upstream_slug 必须由创建后回读上游得到，不能由
-- 库名反推 —— 上游会把 name 归一成 slug（小写、去空格）并在撞名时追加后缀。
CREATE TABLE IF NOT EXISTS knowledge_bases (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  upstream_slug TEXT NOT NULL,
  created_at    TEXT
);
-- 会话 → 选定库。不写进 dsh 的 session 文件：那是严格版本化的耐用格式
-- （session.v4，未知结构抛 SessionFormatError），我们的业务字段会被格式迁移丢掉。
CREATE TABLE IF NOT EXISTS knowledge_sessions (
  dsh_session_id TEXT PRIMARY KEY,
  kb_id          TEXT NOT NULL,
  updated_at     TEXT
);
-- 旧的项目级映射：迁移到 knowledge_bases 后保留不删（老版本回退时数据仍可见），
-- 代码不再读写它。
CREATE TABLE IF NOT EXISTS knowledge_links (
  project_name   TEXT PRIMARY KEY,
  workspace_slug TEXT NOT NULL,
  created_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_deliverables_project ON deliverables(project, episode);
CREATE INDEX IF NOT EXISTS idx_publish_jobs_key ON publish_jobs(idempotency_key);
CREATE INDEX IF NOT EXISTS idx_publish_jobs_project ON publish_jobs(project, episode);
CREATE INDEX IF NOT EXISTS idx_publish_events_job ON publish_events(job_id);
CREATE INDEX IF NOT EXISTS idx_publish_intents_state ON publish_intents(state, expires_at);

-- 项目级「多宫格提示词方案库」：按 project_id 隔离，支持创意会话 / Bots / 手动读写
CREATE TABLE IF NOT EXISTS grid_prompt_plans (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL,
  title        TEXT NOT NULL,
  layout       TEXT NOT NULL DEFAULT '2x2',
  aspect       TEXT NOT NULL DEFAULT '16:9',
  source       TEXT NOT NULL DEFAULT 'manual',
  global_style TEXT DEFAULT '',
  cells        TEXT NOT NULL DEFAULT '[]',
  ref_assets   TEXT NOT NULL DEFAULT '[]',
  last_job     TEXT DEFAULT '',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grid_prompt_plans_project ON grid_prompt_plans(project_id, updated_at DESC);

-- 多宫格生图与智能切格任务记录：保留原大图与分割坐标，供 0 积分无损重切
CREATE TABLE IF NOT EXISTS grid_jobs (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL,
  plan_id         TEXT DEFAULT '',
  layout          TEXT NOT NULL DEFAULT '2x2',
  aspect          TEXT NOT NULL DEFAULT '16:9',
  model_key       TEXT DEFAULT '',
  full_image_url  TEXT NOT NULL,
  image_width     INTEGER DEFAULT 0,
  image_height    INTEGER DEFAULT 0,
  x_splits        TEXT NOT NULL DEFAULT '[]',
  y_splits        TEXT NOT NULL DEFAULT '[]',
  outer_trim      TEXT DEFAULT '',
  trim_border_px  INTEGER DEFAULT 0,
  slices          TEXT NOT NULL DEFAULT '[]',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_grid_jobs_project ON grid_jobs(project_id, created_at DESC);

-- 项目级「音乐与音效工坊」音轨库：持久化 BGM / 主题曲 / 环境音 / SFX，保留 clip_id 与画布/分集联动关系
CREATE TABLE IF NOT EXISTS project_audio_assets (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL,
  category       TEXT NOT NULL DEFAULT 'bgm',
  title          TEXT NOT NULL DEFAULT '',
  audio_url      TEXT NOT NULL,
  wav_url        TEXT DEFAULT '',
  cover_url      TEXT DEFAULT '',
  duration       REAL DEFAULT 0,
  bpm            INTEGER DEFAULT 0,
  provider       TEXT DEFAULT 'apimart',
  model          TEXT DEFAULT '',
  version        TEXT DEFAULT '',
  clip_id        TEXT DEFAULT '',
  task_id        TEXT DEFAULT '',
  audio_index    INTEGER DEFAULT 1,
  instrumental   INTEGER DEFAULT 1,
  prompt         TEXT DEFAULT '',
  lyrics         TEXT DEFAULT '',
  seed           TEXT DEFAULT '',
  loop_hint      INTEGER DEFAULT 0,
  episode_bgms   TEXT NOT NULL DEFAULT '[]',
  bound_shot_ids TEXT NOT NULL DEFAULT '[]',
  meta           TEXT DEFAULT '{}',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_audio_assets_project ON project_audio_assets(project_id, created_at DESC);

-- 项目级「特效与特技 / 动作与武术」资产表（0 内置假预设，全部由用户收编或导入）
CREATE TABLE IF NOT EXISTS project_vfx_action_assets (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL,
  kind            TEXT NOT NULL DEFAULT 'vfx',
  name            TEXT NOT NULL DEFAULT '',
  category        TEXT NOT NULL DEFAULT '',
  media_type      TEXT NOT NULL DEFAULT 'video',
  media_url       TEXT NOT NULL DEFAULT '',
  poster_url      TEXT NOT NULL DEFAULT '',
  prompt          TEXT NOT NULL DEFAULT '',
  source_type     TEXT NOT NULL DEFAULT 'upload',
  source_case_id  TEXT DEFAULT '',
  color_hex       TEXT DEFAULT '',
  intensity       TEXT DEFAULT 'normal',
  martial_style   TEXT DEFAULT '',
  tempo           TEXT DEFAULT '',
  choreo_phases   TEXT NOT NULL DEFAULT '{}',
  tags_json       TEXT NOT NULL DEFAULT '[]',
  duration_sec    REAL DEFAULT 0,
  meta            TEXT NOT NULL DEFAULT '{}',
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_vfx_action_project ON project_vfx_action_assets(project_id, kind, created_at DESC);

-- 项目级武术体系定调（多选流派标签）
CREATE TABLE IF NOT EXISTS project_martial_styles (
  project_id      TEXT PRIMARY KEY,
  styles_json     TEXT NOT NULL DEFAULT '[]',
  updated_at      TEXT NOT NULL
);

-- 项目级「服装」资产表（支持多品类、多风格、多格式、可视化微调与角色虚拟试穿记录）
CREATE TABLE IF NOT EXISTS project_costume_assets (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT NOT NULL,
  name               TEXT NOT NULL DEFAULT '',
  category           TEXT NOT NULL DEFAULT 'outerwear',
  style              TEXT NOT NULL DEFAULT '现代日常',
  format             TEXT NOT NULL DEFAULT 'ghost_mannequin',
  prompt             TEXT NOT NULL DEFAULT '',
  skill_id           TEXT NOT NULL DEFAULT 'costume-concept-sheet',
  image_url          TEXT NOT NULL DEFAULT '',
  resolution         TEXT NOT NULL DEFAULT '2K',
  tuning_json        TEXT NOT NULL DEFAULT '{}',
  tryon_records_json TEXT NOT NULL DEFAULT '[]',
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_project_costume_assets_project ON project_costume_assets(project_id, created_at DESC);
`

/** 固定列之外的 shot 字段全部收进 extra，读写时展开合并 */
const SHOT_COLS = [
  'shot_id', 'episode', 'no', 'seconds', 'size', 'move', 'desc',
  'dialogue', 'cast', 'keyframe_prompt', 'keyframe', 'video_prompt',
  'clip', 'hand_edited', 'extra',
]

let db = null
let dbFile = ''

function open(root) {
  if (db) return db
  fs.mkdirSync(root, { recursive: true })
  dbFile = path.join(root, 'storyboard.sqlite')
  const firstTime = !fs.existsSync(dbFile)
  db = new DatabaseSync(dbFile)
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec(SCHEMA)
  ensureColumns()
  if (firstTime) migrateFromJson(root)
  // 历史空标识回填：这些卡存在但读工具拿不到 key，等于对所有 agent 隐形
  const filled = backfillDesignIds()
  if (filled) console.log(`[db] 已补齐 ${filled} 张设定卡的标识`)
  // 历史孤儿标记一次性清理：旧版每次单镜写回都会给其余镜头打 orphan，
  // 标记既不可见也不可清理，只会经读工具喂给模型。只跑一次，由 settings 把关。
  const cleaned = cleanupLegacyOrphanMarks()
  if (cleaned) console.log(`[db] 已清理 ${cleaned} 条历史孤儿标记`)
  // 知识库从项目级改为独立资源：搬一次旧映射，之后由标记键把关不再跑。
  migrateKnowledgeLinks(db)
  return db
}

export function openDb(root) {
  return open(root)
}

/** 一次性清理的持久标记键；存在即表示已执行，不再重复清理 */
export const LEGACY_ORPHAN_CLEANUP_KEY = 'shots.orphanCleanedAt'

/**
 * 清理升级前遗留的 `orphan` 标记（幂等）。
 *
 * 为什么只跑一次而不是每次读取时过滤：`full` 模式仍会把缺席镜头标成 orphan，
 * 那是有效的诊断信号；每次过滤会把新标记一起吞掉，等于隐瞒问题。
 * @returns {number} 本次清理的行数
 */
export function cleanupLegacyOrphanMarks() {
  if (!db) return 0
  if (getSettingRaw(db, LEGACY_ORPHAN_CLEANUP_KEY) !== undefined) return 0
  let changes = 0
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = db
      .prepare(
        `UPDATE shots SET extra = json_remove(extra, '$.orphan')
         WHERE extra IS NOT NULL AND json_valid(extra) AND json_extract(extra, '$.orphan') = 1`,
      )
      .run()
    changes = Number(r.changes) || 0
    db.prepare('INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at').run(
      LEGACY_ORPHAN_CLEANUP_KEY,
      JSON.stringify(new Date().toISOString()),
      new Date().toISOString(),
    )
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 忽略 */
    }
    console.error('[db] 历史孤儿标记清理失败：', e?.message || e)
    return 0
  }
  return changes
}

/**
 * 给历史数据里标识为空的设定卡补一个非空标识。
 *
 * `designs` 有 `UNIQUE(project_id, design_id)`，空串会让同一个项目只能存一张卡；
 * 而读工具按 key 定位，空标识的卡会从物料地图里消失。
 * 只更新空值，重复执行不产生改动，因此可以安全地放在每次启动。
 * @returns {number} 本次补齐的行数
 */
export function backfillDesignIds() {
  if (!db) return 0
  const rows = db
    .prepare("SELECT id, kind FROM designs WHERE design_id IS NULL OR design_id = ''")
    .all()
  if (!rows.length) return 0
  const upd = db.prepare('UPDATE designs SET design_id = ? WHERE id = ?')
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      const kind = row.kind === 'prop' ? 'prop' : 'scene'
      upd.run(`design-${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, row.id)
    }
    db.exec('COMMIT')
  } catch (e) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 忽略 */
    }
    console.error('[db] 设定卡标识回填失败：', e?.message || e)
    return 0
  }
  return rows.length
}

/**
 * 给成片/发布模块用的独立连接：不参与 open() 的单例切换，
 * 这样验证脚本用临时项目根时不会误用主库。
 */
export function openDatabase(root) {
  fs.mkdirSync(root, { recursive: true })
  const file = path.join(root, 'storyboard.sqlite')
  const d = new DatabaseSync(file)
  d.exec('PRAGMA journal_mode = WAL;')
  d.exec('PRAGMA busy_timeout = 5000;')
  d.exec(SCHEMA)
  return d
}

/**
 * 老库补列：SCHEMA 只在新建时生效，已有库缺列就走 ALTER。
 *
 * 早先这里是一张手写的「旧库缺哪些列」清单，漏了 deliverables.auto_draft_note，
 * 结果发布台在老库上直接报 no such column。改成从 SCHEMA 自动推导：
 * 以后往建表语句里加列，老库启动时就会自动补上，不用再维护第二份清单。
 */
function ensureColumns() {
  for (const [table, defs] of Object.entries(schemaColumns())) {
    const cols = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name))
    for (const [name, def] of defs) {
      if (cols.has(name)) continue
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`)
      } catch {
        /* 加不上的列（例如 NOT NULL 且无默认值）留给建表语句，不阻塞启动 */
      }
    }
  }
}

/** 从 SCHEMA 文本解析出 { 表名: [[列名, 列定义], ...] }，跳过表级约束 */
function schemaColumns() {
  const out = {}
  const tableRe = /CREATE TABLE IF NOT EXISTS (\w+) \(([\s\S]*?)\n\);/g
  let t
  while ((t = tableRe.exec(SCHEMA))) {
    const table = t[1]
    const defs = []
    for (const rawLine of t[2].split('\n')) {
      const line = rawLine.trim().replace(/,$/, '')
      if (!line || line.startsWith('--')) continue
      if (/^(UNIQUE|PRIMARY|FOREIGN|CHECK|CONSTRAINT)\b/i.test(line)) continue
      const m = line.match(/^(\w+)\s+(.+)$/)
      if (!m) continue
      // 主键列不能后来补；其余按原定义 ADD COLUMN
      if (/PRIMARY KEY/i.test(m[2])) continue
      defs.push([m[1], m[2]])
    }
    out[table] = defs
  }
  return out
}

export function dbPath(root) {
  open(root)
  return dbFile
}

// ---------------------------------------------------------------- 迁移

function migrateFromJson(root) {
  const done = getSetting('schema')
  if (done) return
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && isSafeProjectName(d.name))
    .map((d) => d.name)
  let migrated = 0
  for (const name of dirs) {
    const file = path.join(root, name, 'project.json')
    if (!fs.existsSync(file)) continue
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'))
      importProject(db, name, d)
      migrated++
    } catch (e) {
      console.warn(`[db] 迁移失败 ${name}: ${e.message}`)
    }
  }
  setSetting('schema', { v: SCHEMA_VERSION, at: new Date().toISOString(), migrated })
  console.log(`[db] 已迁移 ${migrated}/${dirs.length} 个项目 → ${dbFile}`)
}

function importProject(d, name, data) {
  const now = new Date().toISOString()
  const r = d
    .prepare(
      `INSERT INTO projects (name,title,style,aspect,source,logline,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      name,
      String(data.name || name),
      String(data.style || ''),
      String(data.aspect || '16:9'),
      String(data.source || ''),
      String(data.logline || ''),
      String(data.created_at || now),
      String(data.updated_at || now),
    )
  const pid = Number(r.lastInsertRowid)
  for (const [i, c] of (data.characters || []).entries()) {
    d.prepare(
      `INSERT INTO characters
       (project_id,name,role,age,look_cn,look_en,palette,keywords,sort,image,candidates,active_idx,
        expressions,expression_sheet,voice,voice_provider,voice_model_key,voice_sample,reference_images)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      pid, String(c.name || ''), String(c.role || ''), String(c.age || ''),
      String(c.look_cn || ''), String(c.look_en || ''), String(c.palette || ''),
      JSON.stringify(c.keywords ?? []), i,
      String(c.image || ''), JSON.stringify(c.candidates ?? []),
      typeof c.activeIdx === 'number' ? c.activeIdx : null,
      jsonColumn(c.expressions), jsonColumn(c.expression_sheet),
      String(c.voice || ''), String(c.voice_provider || ''), String(c.voice_model_key || ''),
      jsonColumn(c.voice_sample),
      JSON.stringify(Array.isArray(c.reference_images) ? c.reference_images : []),
    )
  }
  for (const [i, ep] of (data.episodes || []).entries()) {
    const no = Number(ep.no) || i + 1
    d.prepare(
      `INSERT INTO episodes (project_id,no,title,hook,target_seconds,sort) VALUES (?,?,?,?,?,?)`,
    ).run(
      pid, no, String(ep.title || ''), String(ep.hook || ''),
      ep.targetSeconds == null ? null : Number(ep.targetSeconds), i,
    )
    for (const [si, sc] of (ep.scenes || []).entries()) {
      d.prepare(
        `INSERT INTO scenes (project_id,ep_no,no,slug,place,time,beats,characters,intensity,tone,sort)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        pid, no, sc.no == null ? si + 1 : Number(sc.no),
        String(sc.slug || ''), String(sc.place || ''), String(sc.time || ''),
        String(sc.beats || ''), JSON.stringify(sc.characters ?? []),
        sc.intensity == null ? null : Number(sc.intensity),
        String(sc.tone || ''), si,
      )
    }
  }
  for (const [i, s] of (data.shots || []).entries()) {
    insertShot(d, pid, s, i, String(data.updated_at || now))
  }
  importDesignsAssetsExtras(d, pid, data, now)
}

/** 从 project.json 体导入设定卡 / 素材库 / 白模 / 场景布局（首次迁移与补数据共用） */
function importDesignsAssetsExtras(d, pid, data, now) {
  for (const [i, a] of (data.assets || []).entries()) {
    d.prepare(
      'INSERT INTO assets (project_id,kind,title,url,note,tags,design_id,sort) VALUES (?,?,?,?,?,?,?,?)',
    ).run(
      pid,
      String(a?.kind || 'image'),
      String(a?.title || ''),
      String(a?.url || ''),
      String(a?.note || ''),
      JSON.stringify(a?.tags ?? []),
      String(a?.designId || a?.design_id || ''),
      i,
    )
  }
  for (const [i, sheet] of (data.designs || []).entries()) {
    d.prepare(
      `INSERT INTO designs
       (project_id,design_id,kind,subtype,name,refs,summary_cn,prompt_en,keywords,image,candidates,active_idx,views,sort)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      pid,
      String(sheet?.id || `design-migrate-${i}`),
      String(sheet?.kind || 'scene'),
      String(sheet?.subtype || ''),
      String(sheet?.name || ''),
      JSON.stringify(sheet?.refs ?? []),
      String(sheet?.summaryCn || sheet?.summary_cn || ''),
      String(sheet?.promptEn || sheet?.prompt_en || ''),
      JSON.stringify(sheet?.keywords ?? []),
      String(sheet?.image || ''),
      JSON.stringify(sheet?.candidates ?? []),
      typeof sheet?.activeIdx === 'number' ? sheet.activeIdx : typeof sheet?.active_idx === 'number' ? sheet.active_idx : null,
      JSON.stringify(sheet?.views && typeof sheet.views === 'object' ? sheet.views : {}),
      i,
    )
  }
  for (const [i, row] of (data.lexiconWhitebox || []).entries()) {
    const id = String(row?.id || `wb-${i}`).trim()
    if (!id) continue
    const title = String(row?.title || id).trim()
    const payload = { ...row, id, title }
    d.prepare(
      `INSERT INTO lexicon_whitebox (project_id,sheet_id,payload,sort,updated_at) VALUES (?,?,?,?,?)`,
    ).run(pid, id, JSON.stringify(payload), i, now)
  }
  for (const [i, row] of (data.material3dScenes || []).entries()) {
    const id = String(row?.id || `m3d-${i}`).trim()
    if (!id) continue
    const name = String(row?.name || id).trim()
    const payload = { ...row, id, name }
    d.prepare(
      `INSERT INTO material3d_scenes (project_id,scene_id,payload,sort,updated_at) VALUES (?,?,?,?,?)`,
    ).run(pid, id, JSON.stringify(payload), i, now)
  }
  for (const [i, raw] of (data.sceneLayouts || []).entries()) {
    const one = sanitizeStoredSceneLayout(raw)
    if (!one) continue
    d.prepare(
      `INSERT INTO scene_layouts (project_id,layout_id,episode,scene_no,layout,sort,updated_at)
       VALUES (?,?,?,?,?,?,?)`,
    ).run(pid, one.id, one.episode, one.sceneNo, JSON.stringify(one), i, now)
  }
}

/** 旧版只把场景图落在 assets（kind=scene/prop），补成设定卡供素材页展示 */
function designSheetsFromLegacyAssets(assets) {
  const out = []
  for (const [i, a] of (assets || []).entries()) {
    const kind = String(a?.kind || '')
    if (kind !== 'scene' && kind !== 'prop') continue
    const title = String(a?.title || '').trim()
    const url = String(a?.url || '').trim()
    if (!title && !url) continue
    const designId = String(a?.designId || a?.design_id || '').trim()
    out.push({
      id: designId || `design-legacy-${kind}-${i}-${Date.now()}`,
      kind,
      name: title || (kind === 'scene' ? `场景素材 ${i + 1}` : `道具素材 ${i + 1}`),
      refs: [],
      summaryCn: String(a?.note || '').slice(0, 2000),
      promptEn: '',
      keywords: Array.isArray(a?.tags) ? a.tags : [],
      ...(url ? { image: url } : {}),
    })
  }
  return out
}

function tableCount(pid, table) {
  const row = db.prepare(`SELECT COUNT(*) as c FROM ${table} WHERE project_id = ?`).get(pid)
  return Number(row?.c) || 0
}

/**
 * 已迁过库但 designs/assets 当初漏导：DB 表空且 project.json 仍有数据时补写。
 * 不覆盖 DB 里已有行（以 DB 为真源）。
 */
function backfillProjectFromJson(root, name) {
  const n = safeProjectName(name)
  const p = readProjectRow(db, n)
  if (!p) return
  const pid = p.id
  const file = path.join(root, n, 'project.json')
  if (!fs.existsSync(file)) return
  let json
  try {
    json = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return
  }
  const patch = {}
  if (tableCount(pid, 'designs') === 0) {
    const fromJson = Array.isArray(json.designs) ? json.designs : []
    const fromAssets = fromJson.length ? [] : designSheetsFromLegacyAssets(json.assets)
    const merged = fromJson.length ? fromJson : fromAssets
    if (merged.length) patch.designs = merged
  }
  if (tableCount(pid, 'assets') === 0 && Array.isArray(json.assets) && json.assets.length) {
    patch.assets = json.assets
  }
  if (tableCount(pid, 'lexicon_whitebox') === 0 && Array.isArray(json.lexiconWhitebox) && json.lexiconWhitebox.length) {
    patch.lexiconWhitebox = json.lexiconWhitebox
  }
  if (tableCount(pid, 'scene_layouts') === 0 && Array.isArray(json.sceneLayouts) && json.sceneLayouts.length) {
    patch.sceneLayouts = json.sceneLayouts
  }
  if (Object.keys(patch).length) {
    writeProject(root, n, patch)
    console.log(`[db] 已从 project.json 补全「${n}」: ${Object.keys(patch).join('、')}`)
  }
}

function insertShot(d, pid, s, sort, updatedAt) {
  if (!s || !s.id) return
  const extra = {}
  for (const [k, v] of Object.entries(s)) {
    if (k === 'id' || SHOT_COLS.includes(k === 'id' ? 'shot_id' : k)) continue
    extra[k] = v
  }
  // 'id' 映射成 shot_id；注意 SHOT_COLS 里没有 'id'
  d.prepare(
    `INSERT INTO shots (project_id,shot_id,episode,no,seconds,size,move,desc,dialogue,cast,
                        keyframe_prompt,keyframe,video_prompt,clip,hand_edited,extra,sort,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    pid, String(s.id), s.episode == null ? null : Number(s.episode), String(s.no || ''),
    Number(s.seconds) || 0, String(s.size || ''), String(s.move || ''), String(s.desc || ''),
    JSON.stringify(s.dialogue ?? []), JSON.stringify(s.cast ?? []),
    String(s.keyframe_prompt || ''), String(s.keyframe || ''), String(s.video_prompt || ''),
    String(s.clip || ''), JSON.stringify(s.handEdited ?? s.hand_edited ?? []),
    JSON.stringify(extra), sort, updatedAt,
  )
}

// ---------------------------------------------------------------- settings

function getSettingRaw(d, key) {
  const row = d.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row?.value
}

export function getSetting(key) {
  if (!db) return undefined
  const v = getSettingRaw(db, key)
  return v === undefined ? undefined : JSON.parse(v)
}

export function setSetting(key, value) {
  if (!db) throw new Error('DB 未打开')
  db.prepare(
    `INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
  ).run(key, JSON.stringify(value), new Date().toISOString())
}

// ---------------------------------------------------------------- 知识库

/**
 * 知识库迁移的标记键：跑过一次就不再跑。
 * 与 `LEGACY_ORPHAN_CLEANUP_KEY` 同构 —— 建表语句幂等，但数据搬迁只该发生一次。
 */
export const KNOWLEDGE_LINKS_MIGRATED_KEY = 'knowledge.linksMigratedAt'

/**
 * 把旧的「项目 → 上游库」映射迁成独立知识库（幂等）。
 *
 * 背景：库以前从属于项目（`knowledge_links.project_name` 主键），现在库是独立命名
 * 资源。迁移把每行项目映射变成一条 `knowledge_bases`：`name = project_name`、
 * `upstream_slug` 原样、`id` 新生成。库名取自项目名，因为那是用户当时能认出的唯一名字。
 *
 * 三条不变量：
 * 1. **先留快照再动数据**：迁移失败或想回退时，`knowledge_links` 的原始内容仍有存档。
 * 2. **标记键把关**：`settings` 里写过标记就不再迁，避免重复生成 id。
 * 3. **重名跳过而非失败**：若用户已手工建了同名库，跳过该行并记日志，不让整次迁移挂掉。
 *
 * @returns {{ migrated: number, skipped: number, snapshot: string }}
 */
export function migrateKnowledgeLinks(d) {
  const empty = { migrated: 0, skipped: 0, snapshot: '' }
  if (!d) return empty
  const done = d.prepare('SELECT value FROM settings WHERE key = ?').get(KNOWLEDGE_LINKS_MIGRATED_KEY)
  if (done !== undefined) return empty

  let rows = []
  try {
    rows = d.prepare('SELECT project_name, workspace_slug, created_at FROM knowledge_links').all()
  } catch {
    // 老库可能还没有这张表：没有可迁的就直接标记，避免每次启动重试
    rows = []
  }

  // 快照：写到媒体外的 state 目录不方便（这里只有 db 句柄），
  // 所以存进 settings —— 体量是一个项目名到 slug 的映射，几十行以内。
  const snapshot = JSON.stringify(
    rows.map((r) => ({
      projectName: String(r.project_name || ''),
      workspaceSlug: String(r.workspace_slug || ''),
      createdAt: String(r.created_at || ''),
    })),
  )

  let migrated = 0
  let skipped = 0
  d.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      const name = String(row.project_name || '').trim()
      const slug = String(row.workspace_slug || '').trim()
      if (!name || !slug) {
        skipped += 1
        continue
      }
      const existing = d.prepare('SELECT id FROM knowledge_bases WHERE name = ?').get(name)
      if (existing) {
        skipped += 1
        continue
      }
      d.prepare('INSERT INTO knowledge_bases (id, name, upstream_slug, created_at) VALUES (?,?,?,?)').run(
        newKnowledgeBaseId(),
        name,
        slug,
        String(row.created_at || '') || new Date().toISOString(),
      )
      migrated += 1
    }
    const now = new Date().toISOString()
    d.prepare(
      `INSERT INTO settings (key,value,updated_at) VALUES (?,?,?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    ).run(
      KNOWLEDGE_LINKS_MIGRATED_KEY,
      JSON.stringify({ at: now, migrated, skipped, snapshot }),
      now,
    )
    d.exec('COMMIT')
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* 事务已结束 */
    }
    console.error('[db] 知识库映射迁移失败：', e?.message || e)
    return empty
  }
  if (migrated || skipped) {
    console.log(`[db] 知识库迁移：${migrated} 条转独立库，${skipped} 条跳过（重名或数据不全）`)
  }
  return { migrated, skipped, snapshot }
}

/**
 * 知识库访问器。
 *
 * 入参用 `d` 而不是模块级 `db`：路由层走 `openDatabase(root)` 拿独立连接，
 * 这样验收脚本用临时项目根时不会误用主库（与 `openDatabase` 的注释一致）。
 *
 * id 与 name 的关系：id 是稳定主键，改名不换 id；name 有唯一约束，
 * 重名时抛 SQLITE_CONSTRAINT，由调用方翻成可读错误。
 */

/** 生成知识库 id：短、稳定、不含库名（库名可改，id 不能跟着变） */
export function newKnowledgeBaseId() {
  return `kb_${randomBytes(8).toString('hex')}`
}

function mapBaseRow(row) {
  if (!row) return null
  return {
    id: String(row.id || ''),
    name: String(row.name || ''),
    upstreamSlug: String(row.upstream_slug || ''),
    createdAt: String(row.created_at || ''),
  }
}

export function listKnowledgeBases(d) {
  return d
    .prepare('SELECT id, name, upstream_slug, created_at FROM knowledge_bases ORDER BY created_at ASC, name ASC')
    .all()
    .map(mapBaseRow)
}

export function getKnowledgeBase(d, id) {
  const key = String(id || '').trim()
  if (!key) return null
  return mapBaseRow(
    d.prepare('SELECT id, name, upstream_slug, created_at FROM knowledge_bases WHERE id = ?').get(key),
  )
}

/** 按名查：用于「重名检查」与「迁移时避免重复插入」 */
export function getKnowledgeBaseByName(d, name) {
  const key = String(name || '').trim()
  if (!key) return null
  return mapBaseRow(
    d.prepare('SELECT id, name, upstream_slug, created_at FROM knowledge_bases WHERE name = ?').get(key),
  )
}

/**
 * 建库。重名时抛出带 `code = 'kb_name_taken'` 的错误，路由层据此回 409。
 * `upstreamSlug` 必须来自上游回读，不接受调用方编造。
 */
export function createKnowledgeBase(d, { name, upstreamSlug, id }) {
  const cleanName = String(name || '').trim()
  const cleanSlug = String(upstreamSlug || '').trim()
  if (!cleanName) throw new Error('知识库名称不能为空')
  if (!cleanSlug) throw new Error('缺少上游库标识')
  const rowId = String(id || '').trim() || newKnowledgeBaseId()
  try {
    d.prepare('INSERT INTO knowledge_bases (id, name, upstream_slug, created_at) VALUES (?,?,?,?)').run(
      rowId,
      cleanName,
      cleanSlug,
      new Date().toISOString(),
    )
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message || ''))) {
      const err = new Error(`知识库名称已被占用：${cleanName}`)
      err.code = 'kb_name_taken'
      throw err
    }
    throw e
  }
  return getKnowledgeBase(d, rowId)
}

/** 改名。id 与 upstream_slug 不变；重名同样抛 `kb_name_taken`。 */
export function renameKnowledgeBase(d, id, name) {
  const key = String(id || '').trim()
  const cleanName = String(name || '').trim()
  if (!key) throw new Error('缺少知识库标识')
  if (!cleanName) throw new Error('知识库名称不能为空')
  if (!getKnowledgeBase(d, key)) {
    const err = new Error(`知识库不存在：${key}`)
    err.code = 'kb_not_found'
    throw err
  }
  try {
    d.prepare('UPDATE knowledge_bases SET name = ? WHERE id = ?').run(cleanName, key)
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message || ''))) {
      const err = new Error(`知识库名称已被占用：${cleanName}`)
      err.code = 'kb_name_taken'
      throw err
    }
    throw e
  }
  return getKnowledgeBase(d, key)
}

/**
 * 删库（只删本地记录与引用它的会话选择）。
 * 上游 workspace 由调用方尽力清理 —— 那是网络操作，不该放进这里。
 */
export function deleteKnowledgeBase(d, id) {
  const key = String(id || '').trim()
  if (!key) return { deleted: false, base: null, sessionsCleared: 0 }
  const base = getKnowledgeBase(d, key)
  if (!base) return { deleted: false, base: null, sessionsCleared: 0 }
  const cleared = d.prepare('DELETE FROM knowledge_sessions WHERE kb_id = ?').run(key)
  d.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(key)
  return { deleted: true, base, sessionsCleared: Number(cleared?.changes) || 0 }
}

/** 会话选定库。同一会话重复设置以最后一次为准。 */
export function setSessionKnowledgeBase(d, sessionId, kbId) {
  const sid = String(sessionId || '').trim()
  const kid = String(kbId || '').trim()
  if (!sid) throw new Error('缺少会话标识')
  if (!kid) throw new Error('缺少知识库标识')
  d.prepare(
    `INSERT INTO knowledge_sessions (dsh_session_id, kb_id, updated_at) VALUES (?,?,?)
     ON CONFLICT(dsh_session_id) DO UPDATE SET kb_id=excluded.kb_id, updated_at=excluded.updated_at`,
  ).run(sid, kid, new Date().toISOString())
  return { sessionId: sid, kbId: kid }
}

/**
 * 读会话的选库记录：未选返回 null，选了就返回 `{sessionId, kbId, base}`。
 *
 * `base` 为 null 表示「选过，但那个库已经不在了」。调用方必须区分这两种情况：
 * 前者是「还没选」，后者是「选过但被删了」，两者给用户的下一步动作不同
 * （去选一个 vs 重新选）。所以这里不把两者揉成同一个 null —— 那会让
 * 「库被删了」被说成「你还没选库」，用户按提示去选时界面上明明显示着已选。
 */
export function getSessionKnowledgeSelection(d, sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return null
  const row = d.prepare('SELECT kb_id FROM knowledge_sessions WHERE dsh_session_id = ?').get(sid)
  const kbId = String(row?.kb_id || '').trim()
  if (!kbId) return null
  return { sessionId: sid, kbId, base: getKnowledgeBase(d, kbId) }
}

/** 便捷读法：只要「选定的库仍存在」。未选与已删都返回 null。 */
export function getSessionKnowledgeBase(d, sessionId) {
  const picked = getSessionKnowledgeSelection(d, sessionId)
  return picked?.base ? picked : null
}

export function clearSessionKnowledgeBase(d, sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return 0
  return Number(d.prepare('DELETE FROM knowledge_sessions WHERE dsh_session_id = ?').run(sid)?.changes) || 0
}

/**
 * 清孤儿会话选择：dsh 会话被删除后这里会留下指向它的行。
 *
 * `liveSessionIds` 由调用方从 `dsh/sessions/*` 的目录名里读出来传进来；
 * 传空数组表示「读不到目录」，此时**不清**（宁可留孤儿，也不要因为路径变了
 * 把用户的选择全删掉）。
 */
export function pruneKnowledgeSessions(d, liveSessionIds) {
  const live = Array.isArray(liveSessionIds) ? liveSessionIds.filter(Boolean) : []
  if (!live.length) return 0
  const keep = new Set(live)
  const rows = d.prepare('SELECT dsh_session_id FROM knowledge_sessions').all()
  let removed = 0
  for (const row of rows) {
    const sid = String(row.dsh_session_id || '')
    if (keep.has(sid)) continue
    removed += Number(d.prepare('DELETE FROM knowledge_sessions WHERE dsh_session_id = ?').run(sid)?.changes) || 0
  }
  return removed
}

// ---------------------------------------------------------------- 技能覆盖

export function listSkillOverrides() {
  if (!db) return {}
  const rows = db.prepare('SELECT skill_id, body, base_version, updated_at FROM skill_overrides').all()
  const out = {}
  for (const row of rows) {
    out[row.skill_id] = {
      body: String(row.body || ''),
      baseVersion: Number(row.base_version) || 1,
      updatedAt: String(row.updated_at || ''),
    }
  }
  return out
}

export function getSkillOverride(id) {
  if (!db) return undefined
  const row = db.prepare('SELECT body, base_version, updated_at FROM skill_overrides WHERE skill_id = ?').get(String(id))
  if (!row) return undefined
  return {
    body: String(row.body || ''),
    baseVersion: Number(row.base_version) || 1,
    updatedAt: String(row.updated_at || ''),
  }
}

export function setSkillOverride(id, body, baseVersion = 1) {
  if (!db) throw new Error('DB 未打开')
  db.prepare(
    `INSERT INTO skill_overrides (skill_id, body, base_version, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(skill_id) DO UPDATE SET body=excluded.body, base_version=excluded.base_version, updated_at=excluded.updated_at`,
  ).run(String(id), String(body), Number(baseVersion) || 1, new Date().toISOString())
}

export function deleteSkillOverride(id) {
  if (!db) throw new Error('DB 未打开')
  db.prepare('DELETE FROM skill_overrides WHERE skill_id = ?').run(String(id))
}

// ---------------------------------------------------------------- 技能市场安装

export function listSkillInstalls() {
  if (!db) return []
  const rows = db.prepare(
    'SELECT skill_id, provider, slug, namespace, version, text, meta, installed_at FROM skill_installs ORDER BY skill_id',
  ).all()
  return rows.map((r) => ({
    id: r.skill_id,
    provider: r.provider || 'skillhub',
    slug: r.slug || '',
    namespace: r.namespace || '',
    version: r.version || '',
    text: r.text,
    meta: safeJsonParse(r.meta, {}),
    installedAt: r.installed_at || '',
  }))
}

export function getSkillInstall(id) {
  if (!db) return undefined
  const r = db.prepare(
    'SELECT skill_id, provider, slug, namespace, version, text, meta, installed_at FROM skill_installs WHERE skill_id = ?',
  ).get(String(id))
  if (!r) return undefined
  return {
    id: r.skill_id,
    provider: r.provider || 'skillhub',
    slug: r.slug || '',
    namespace: r.namespace || '',
    version: r.version || '',
    text: r.text,
    meta: safeJsonParse(r.meta, {}),
    installedAt: r.installed_at || '',
  }
}

export function getSkillInstallBySource(namespace, slug) {
  if (!db) return undefined
  const r = db
    .prepare('SELECT skill_id FROM skill_installs WHERE slug = ? AND namespace = ?')
    .get(String(slug), String(namespace || ''))
  return r ? getSkillInstall(r.skill_id) : undefined
}

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

export function upsertSkillInstall(record) {
  if (!db) throw new Error('DB 未打开')
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO skill_installs (skill_id, provider, slug, namespace, version, text, meta, installed_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT(skill_id) DO UPDATE SET
       provider=excluded.provider,
       slug=excluded.slug,
       namespace=excluded.namespace,
       version=excluded.version,
       text=excluded.text,
       meta=excluded.meta,
       installed_at=excluded.installed_at`,
  ).run(
    String(record.id),
    String(record.provider || 'skillhub'),
    String(record.slug || ''),
    String(record.namespace || ''),
    String(record.version || ''),
    String(record.text),
    JSON.stringify(record.meta || {}),
    record.installedAt || now,
  )
  return getSkillInstall(record.id)
}

export function deleteSkillInstall(id) {
  if (!db) throw new Error('DB 未打开')
  db.prepare('DELETE FROM skill_overrides WHERE skill_id = ?').run(String(id))
  db.prepare('DELETE FROM skill_installs WHERE skill_id = ?').run(String(id))
}

// ---------------------------------------------------------------- MCP 配置

function rowToMcpServer(r) {
  if (!r) return undefined
  return {
    id: r.server_id,
    marketId: r.market_id || '',
    name: r.name || r.server_id,
    description: r.description || '',
    transport: r.transport === 'stdio' ? 'stdio' : 'http',
    url: r.url || '',
    command: r.command || '',
    args: safeJsonParse(r.args, []),
    headers: safeJsonParse(r.headers, {}),
    environment: safeJsonParse(r.environment, {}),
    authType: r.auth_type || '',
    authSecret: r.auth_secret || '',
    timeoutSec: Number(r.timeout_sec) || 60,
    creativeChat: Boolean(r.creative_chat),
    iconUrl: r.icon_url || '',
    installedAt: r.installed_at || '',
  }
}

export function listMcpServers() {
  if (!db) return []
  const rows = db
    .prepare(
      `SELECT server_id, market_id, name, description, transport, url, command, args, headers, environment,
              auth_type, auth_secret, timeout_sec, creative_chat, icon_url, installed_at
       FROM mcp_servers ORDER BY name`,
    )
    .all()
  return rows.map(rowToMcpServer)
}

export function getMcpServer(id) {
  if (!db) return undefined
  const r = db
    .prepare(
      `SELECT server_id, market_id, name, description, transport, url, command, args, headers, environment,
              auth_type, auth_secret, timeout_sec, creative_chat, icon_url, installed_at
       FROM mcp_servers WHERE server_id = ?`,
    )
    .get(String(id))
  return rowToMcpServer(r)
}

export function upsertMcpServer(row) {
  if (!db) throw new Error('DB 未打开')
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO mcp_servers (
       server_id, market_id, name, description, transport, url, command, args, headers, environment,
       auth_type, auth_secret, timeout_sec, creative_chat, icon_url, installed_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(server_id) DO UPDATE SET
       market_id=excluded.market_id,
       name=excluded.name,
       description=excluded.description,
       transport=excluded.transport,
       url=excluded.url,
       command=excluded.command,
       args=excluded.args,
       headers=excluded.headers,
       environment=excluded.environment,
       auth_type=excluded.auth_type,
       auth_secret=excluded.auth_secret,
       timeout_sec=excluded.timeout_sec,
       creative_chat=excluded.creative_chat,
       icon_url=excluded.icon_url,
       installed_at=excluded.installed_at`,
  ).run(
    String(row.id),
    String(row.marketId || ''),
    String(row.name || row.id),
    String(row.description || ''),
    row.transport === 'stdio' ? 'stdio' : 'http',
    String(row.url || ''),
    String(row.command || ''),
    JSON.stringify(Array.isArray(row.args) ? row.args : []),
    JSON.stringify(row.headers && typeof row.headers === 'object' ? row.headers : {}),
    JSON.stringify(row.environment && typeof row.environment === 'object' ? row.environment : {}),
    String(row.authType || ''),
    String(row.authSecret || ''),
    Math.min(600, Math.max(5, Number(row.timeoutSec) || 60)),
    row.creativeChat ? 1 : 0,
    String(row.iconUrl || ''),
    row.installedAt || now,
  )
  return getMcpServer(row.id)
}

export function deleteMcpServer(id) {
  if (!db) throw new Error('DB 未打开')
  db.prepare('DELETE FROM mcp_servers WHERE server_id = ?').run(String(id))
}

// ---------------------------------------------------------------- 在线素材来源

/** 项目名 → projects.id；项目不存在时抛错，避免把来源记录挂到不存在的项目上 */
function stockProjectId(d, name) {
  const n = safeProjectName(name)
  const row = d.prepare('SELECT id FROM projects WHERE name = ?').get(n)
  if (!row) throw new Error(`项目不存在：${n}`)
  return row.id
}

function rowToStockImport(r) {
  if (!r) return undefined
  return {
    provider: r.provider,
    itemId: r.item_id,
    url: r.asset_url,
    mediaType: r.media_type || '',
    title: r.title || '',
    author: r.author || '',
    authorUrl: r.author_url || '',
    sourceUrl: r.source_url || '',
    license: r.license || '',
    licenseUrl: r.license_url || '',
    attribution: r.attribution || '',
    ...(r.width == null ? {} : { width: Number(r.width) }),
    ...(r.height == null ? {} : { height: Number(r.height) }),
    ...(r.duration == null ? {} : { duration: Number(r.duration) }),
    ...(r.bytes == null ? {} : { bytes: Number(r.bytes) }),
    createdAt: r.created_at || '',
  }
}

/** 导入成功后写来源记录；同一项目 + 来源 + 条目只保留一条 */
export function upsertStockImport(root, project, entry = {}) {
  open(root)
  const pid = stockProjectId(db, project)
  const provider = String(entry.provider || '').trim()
  const itemId = String(entry.itemId || '').trim()
  if (!provider || !itemId) throw new Error('来源记录缺少 provider 或 itemId')
  const created = String(entry.createdAt || new Date().toISOString())
  db.prepare(
    `INSERT INTO stock_imports
       (project_id,provider,item_id,asset_url,media_type,title,author,author_url,source_url,
        license,license_url,attribution,width,height,duration,bytes,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(project_id,provider,item_id) DO UPDATE SET
       asset_url=excluded.asset_url, media_type=excluded.media_type, title=excluded.title,
       author=excluded.author, author_url=excluded.author_url, source_url=excluded.source_url,
       license=excluded.license, license_url=excluded.license_url, attribution=excluded.attribution,
       width=excluded.width, height=excluded.height, duration=excluded.duration, bytes=excluded.bytes,
       created_at=excluded.created_at`,
  ).run(
    pid,
    provider,
    itemId,
    String(entry.url || ''),
    String(entry.mediaType || ''),
    String(entry.title || ''),
    String(entry.author || ''),
    String(entry.authorUrl || ''),
    String(entry.sourceUrl || ''),
    String(entry.license || ''),
    String(entry.licenseUrl || ''),
    String(entry.attribution || ''),
    entry.width == null ? null : Math.round(Number(entry.width)),
    entry.height == null ? null : Math.round(Number(entry.height)),
    entry.duration == null ? null : Number(entry.duration),
    entry.bytes == null ? null : Math.round(Number(entry.bytes)),
    created,
  )
  return getStockImportByItem(root, project, provider, itemId)
}

export function getStockImportByItem(root, project, provider, itemId) {
  open(root)
  const pid = stockProjectId(db, project)
  const row = db
    .prepare('SELECT * FROM stock_imports WHERE project_id=? AND provider=? AND item_id=?')
    .get(pid, String(provider), String(itemId))
  return rowToStockImport(row)
}

/** 按站内地址反查来源，供素材卡详情显示；普通素材返回 undefined */
export function findStockImportByUrl(root, project, url) {
  open(root)
  const pid = stockProjectId(db, project)
  const row = db
    .prepare('SELECT * FROM stock_imports WHERE project_id=? AND asset_url=?')
    .get(pid, String(url || ''))
  return rowToStockImport(row)
}

export function listStockImports(root, project, limit = 200) {
  open(root)
  const pid = stockProjectId(db, project)
  return db
    .prepare('SELECT * FROM stock_imports WHERE project_id=? ORDER BY id DESC LIMIT ?')
    .all(pid, Math.max(1, Math.min(1000, Number(limit) || 200)))
    .map(rowToStockImport)
}

// ---------------------------------------------------------------- 聊天线程

function threadKey(k = {}) {
  return {
    project: String(k.project || ''),
    surface: String(k.surface || ''),
    episode: Number.isFinite(Number(k.episode)) ? Math.max(0, Math.floor(Number(k.episode))) : 0,
    shotId: String(k.shotId || ''),
  }
}

export function getChatThread(key) {
  if (!db) return undefined
  const k = threadKey(key)
  const row = db
    .prepare(
      `SELECT messages, active_skills, updated_at FROM chat_threads
       WHERE project=? AND surface=? AND episode=? AND shot_id=?`,
    )
    .get(k.project, k.surface, k.episode, k.shotId)
  if (!row) return undefined
  let messages = []
  let activeSkills = []
  try {
    messages = JSON.parse(row.messages || '[]')
  } catch {
    messages = []
  }
  try {
    activeSkills = JSON.parse(row.active_skills || '[]')
  } catch {
    activeSkills = []
  }
  return { ...k, messages, activeSkills, updatedAt: row.updated_at }
}

export function saveChatThread(key, messages, activeSkills = []) {
  if (!db) throw new Error('DB 未打开')
  const k = threadKey(key)
  if (!Array.isArray(messages)) throw new Error('messages 必须是数组')
  const payload = JSON.stringify(messages)
  if (Buffer.byteLength(payload, 'utf8') > 1024 * 1024) throw new Error('线程超过 1MB，请清理会话后重试')
  db.prepare(
    `INSERT INTO chat_threads (project, surface, episode, shot_id, messages, active_skills, updated_at)
     VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(project, surface, episode, shot_id)
     DO UPDATE SET messages=excluded.messages, active_skills=excluded.active_skills, updated_at=excluded.updated_at`,
  ).run(
    k.project,
    k.surface,
    k.episode,
    k.shotId,
    payload,
    JSON.stringify(Array.isArray(activeSkills) ? activeSkills : []),
    new Date().toISOString(),
  )
  return getChatThread(k)
}

export function deleteChatThread(key) {
  if (!db) throw new Error('DB 未打开')
  const k = threadKey(key)
  db.prepare('DELETE FROM chat_threads WHERE project=? AND surface=? AND episode=? AND shot_id=?').run(
    k.project,
    k.surface,
    k.episode,
    k.shotId,
  )
}

// ---------------------------------------------------------------- 项目 CRUD

export function listProjects(root) {
  open(root)
  const rows = db
    .prepare(
      `SELECT p.name, p.title, p.style, p.aspect, p.updated_at,
              (SELECT COUNT(*) FROM episodes e WHERE e.project_id=p.id) AS episodes,
              (SELECT COUNT(*) FROM shots s WHERE s.project_id=p.id) AS shots,
              (SELECT SUM(s.seconds) FROM shots s WHERE s.project_id=p.id) AS seconds
       FROM projects p ORDER BY p.name`,
    )
    .all()
  // 大厅首屏要显示封面与健康徽标：这里一次批量算完，避免前端逐项目拉详情（N+1）。
  // 计算异常只降级为「不带 cover/health」，列表本身必须照常返回。
  let coverMap = new Map()
  let healthMap = new Map()
  let brokenSet = new Set()
  try {
    coverMap = firstKeyframeByProject()
    healthMap = projectHealthMap()
    brokenSet = brokenProjectSet()
  } catch {
    coverMap = new Map()
    healthMap = new Map()
    brokenSet = new Set()
  }
  return rows.map((r) => ({
    name: r.name,
    title: r.title || r.name,
    style: r.style || '',
    aspect: r.aspect || '16:9',
    episodes: Number(r.episodes) || 0,
    shots: Number(r.shots) || 0,
    seconds: Math.round((Number(r.seconds) || 0) * 10) / 10,
    updated_at: r.updated_at || '',
    ...(coverMap.get(r.name) ? { cover: coverMap.get(r.name) } : {}),
    ...(brokenSet.has(r.name) ? { broken: true } : {}),
    ...(healthMap.get(r.name) ? { health: healthMap.get(r.name) } : {}),
  }))
}

// ---------------------------------------------------------------- 大厅健康数据

/** 健康计算是派生数据：60 秒内存缓存，避免每次列表都全量审计 */
const HEALTH_TTL_MS = 60_000
let healthCache = null

/** 项目写入后让缓存失效，否则刚补完锚点回大厅还显示旧徽标 */
export function invalidateProjectHealth() {
  healthCache = null
}

/** 每个项目第一张非空首帧（按集号、镜号取），供大厅卡片封面 */
function firstKeyframeByProject() {
  const rows = db
    .prepare(
      `SELECT p.name AS project, s.keyframe
       FROM shots s JOIN projects p ON p.id = s.project_id
       WHERE s.keyframe IS NOT NULL AND s.keyframe <> ''
       ORDER BY p.name, COALESCE(s.episode, 1), COALESCE(s.no, ''), s.sort`,
    )
    .all()
  const map = new Map()
  for (const r of rows) if (!map.has(r.project)) map.set(r.project, r.keyframe)
  return map
}

/** 每项目镜头与角色，按项目分组；JSON 列损坏时按空值处理（broken 单独标记） */
function projectHealthMap() {
  const now = Date.now()
  if (healthCache && now - healthCache.at < HEALTH_TTL_MS) return healthCache.map
  const chars = new Map()
  for (const r of db
    .prepare(
      `SELECT p.name AS project, c.name, c.look_en
       FROM characters c JOIN projects p ON p.id = c.project_id
       ORDER BY c.sort`,
    )
    .all()) {
    const list = chars.get(r.project) ?? []
    list.push({ name: r.name, lookEn: r.look_en || '' })
    chars.set(r.project, list)
  }
  const shots = new Map()
  for (const r of db
    .prepare(
      `SELECT p.name AS project, s.episode, s.no, s.desc,
              s.keyframe, s.keyframe_prompt, s.dialogue, s.cast
       FROM shots s JOIN projects p ON p.id = s.project_id
       ORDER BY COALESCE(s.episode, 1), COALESCE(s.no, ''), s.sort`,
    )
    .all()) {
    const list = shots.get(r.project) ?? []
    list.push({
      episode: r.episode,
      no: r.no,
      desc: r.desc,
      keyframe: r.keyframe,
      keyframe_prompt: r.keyframe_prompt,
      dialogue: safeJson(r.dialogue, []),
      cast: safeJson(r.cast, []),
    })
    shots.set(r.project, list)
  }
  const map = new Map()
  // 空项目（无镜无角色）也要有 health，否则大厅显示不出「空项目」徽标
  const names = new Set([...chars.keys(), ...shots.keys()])
  for (const r of db.prepare('SELECT name FROM projects').all()) names.add(r.name)
  for (const name of names) {
    map.set(name, projectHealthCore(shots.get(name) ?? [], chars.get(name) ?? []))
  }
  healthCache = { at: now, map }
  return map
}

/** 损坏项目：任一 JSON 列不是合法 JSON，大厅只显示「损坏」并禁用入口 */
function brokenProjectSet() {
  const rows = db
    .prepare(
      `SELECT DISTINCT p.name AS project
       FROM shots s JOIN projects p ON p.id = s.project_id
       WHERE json_valid(s.dialogue) = 0
          OR json_valid(s.cast) = 0
          OR json_valid(s.hand_edited) = 0
          OR json_valid(s.extra) = 0`,
    )
    .all()
  return new Set(rows.map((r) => r.project))
}

function safeJson(raw, fallback) {
  try {
    const v = JSON.parse(raw)
    return v ?? fallback
  } catch {
    return fallback
  }
}

function rowToShot(r) {
  const s = {
    id: r.shot_id,
    episode: r.episode == null ? undefined : Number(r.episode),
    no: r.no,
    seconds: r.seconds == null ? undefined : Number(r.seconds),
    size: r.size,
    move: r.move,
    desc: r.desc,
    dialogue: JSON.parse(r.dialogue || '[]'),
    cast: JSON.parse(r.cast || '[]'),
    keyframe_prompt: r.keyframe_prompt,
    keyframe: r.keyframe,
    video_prompt: r.video_prompt,
    clip: r.clip,
    handEdited: JSON.parse(r.hand_edited || '[]'),
  }
  try {
    Object.assign(s, JSON.parse(r.extra || '{}'))
  } catch {
    /* extra 损坏不致命 */
  }
  for (const k of Object.keys(s)) if (s[k] === undefined) delete s[k]
  return s
}

function readProjectRow(d, n) {
  return d.prepare('SELECT * FROM projects WHERE name = ?').get(n)
}

export function readProject(root, name) {
  open(root)
  const n = safeProjectName(name)
  const p = readProjectRow(db, n)
  if (!p) throw new Error(`项目不存在：${n}`)
  backfillProjectFromJson(root, n)
  const row = readProjectRow(db, n) || p
  return assemble(row)
}

/** 服务端只做结构性 sanitize：畸形布局拒绝入库，几何细节由客户端几何层负责 */
function sanitizeStoredSceneLayout(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const id = String(raw.id || '').trim()
  const episode = Number(raw.episode)
  const sceneNo = Number(raw.sceneNo)
  const w = Number(raw.w)
  const h = Number(raw.h)
  if (!id || !Number.isFinite(episode) || !Number.isFinite(sceneNo) || episode < 1 || sceneNo < 1) return null
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 2 || h < 2 || w > 80 || h > 80) return null
  const cleanList = (v, max) =>
    (Array.isArray(v) ? v : [])
      .filter((x) => x && typeof x === 'object' && !Array.isArray(x))
      .slice(0, max)
  const source = raw.source === 'ai' || raw.source === 'fallback' || raw.source === 'legacy' ? raw.source : 'manual'
  return {
    ...raw,
    id,
    episode: Math.round(episode),
    sceneNo: Math.round(sceneNo),
    w,
    h,
    walls: cleanList(raw.walls, 24),
    props: cleanList(raw.props, 32),
    zones: cleanList(raw.zones, 12),
    ...(raw.axis && typeof raw.axis === 'object' ? { axis: raw.axis } : { axis: undefined }),
    source,
  }
}

/** 旧库/坏行容错：解析不出来就当没有，不让一条脏 JSON 打挂整个项目读取 */
function parseJsonColumn(raw, fallback = undefined) {
  if (raw == null || raw === '') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function jsonColumn(value) {
  return value === undefined || value === null ? '' : JSON.stringify(value)
}

function assemble(p) {
  const pid = p.id
  const characters = db
    .prepare('SELECT * FROM characters WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map((c) => {
      const expressions = parseJsonColumn(c.expressions)
      const expressionSheet = parseJsonColumn(c.expression_sheet)
      const voiceSample = parseJsonColumn(c.voice_sample)
      return {
        name: c.name,
        role: c.role,
        age: c.age,
        look_cn: c.look_cn,
        look_en: c.look_en,
        palette: c.palette,
        keywords: JSON.parse(c.keywords || '[]'),
        ...(c.voice ? { voice: c.voice } : {}),
        ...(c.voice_provider ? { voice_provider: c.voice_provider } : {}),
        ...(c.voice_model_key ? { voice_model_key: c.voice_model_key } : {}),
        ...(c.image ? { image: c.image } : {}),
        ...(c.candidates && c.candidates !== '[]' ? { candidates: JSON.parse(c.candidates || '[]') } : {}),
        ...(c.reference_images && c.reference_images !== '[]'
          ? { reference_images: JSON.parse(c.reference_images || '[]') }
          : {}),
        ...(c.active_idx == null ? {} : { activeIdx: Number(c.active_idx) }),
        ...(expressions && typeof expressions === 'object' ? { expressions } : {}),
        ...(expressionSheet && typeof expressionSheet === 'object' ? { expression_sheet: expressionSheet } : {}),
        ...(voiceSample && typeof voiceSample === 'object' ? { voice_sample: voiceSample } : {}),
      }
    })
  const assets = db
    .prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map(rowToAsset)
  const designs = db
    .prepare('SELECT * FROM designs WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map((d) => {
      let views
      if (d.views && d.views !== '{}') {
        try {
          const parsed = JSON.parse(d.views)
          if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) views = parsed
        } catch {
          /* ignore */
        }
      }
      return {
        id: d.design_id,
        kind: d.kind || 'scene',
        ...(d.subtype ? { subtype: d.subtype } : {}),
        name: d.name || '',
        refs: JSON.parse(d.refs || '[]'),
        summaryCn: d.summary_cn || '',
        promptEn: d.prompt_en || '',
        keywords: JSON.parse(d.keywords || '[]'),
        ...(d.image ? { image: d.image } : {}),
        ...(d.candidates && d.candidates !== '[]' ? { candidates: JSON.parse(d.candidates || '[]') } : {}),
        ...(d.active_idx == null ? {} : { activeIdx: Number(d.active_idx) }),
        ...(views ? { views } : {}),
      }
    })
  const episodes = db
    .prepare('SELECT * FROM episodes WHERE project_id = ? ORDER BY sort, no')
    .all(pid)
    .map((e) => ({
      no: Number(e.no),
      title: e.title,
      hook: e.hook,
      ...(e.target_seconds == null ? {} : { targetSeconds: Number(e.target_seconds) }),
      scenes: db
        .prepare('SELECT * FROM scenes WHERE project_id = ? AND ep_no = ? ORDER BY sort, id')
        .all(pid, e.no)
        .map((sc) => ({
          no: sc.no == null ? undefined : Number(sc.no),
          slug: sc.slug,
          place: sc.place,
          time: sc.time,
          beats: sc.beats,
          characters: JSON.parse(sc.characters || '[]'),
          ...(sc.intensity == null ? {} : { intensity: Number(sc.intensity) }),
          ...(sc.tone ? { tone: sc.tone } : {}),
        })),
    }))
  const lexiconWhitebox = db
    .prepare('SELECT * FROM lexicon_whitebox WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map((row) => {
      try {
        const parsed = JSON.parse(row.payload || '{}')
        if (!parsed || typeof parsed !== 'object') return null
        return { ...parsed, id: String(parsed.id || row.sheet_id) }
      } catch {
        return null
      }
    })
    .filter(Boolean)
  const material3dScenes = db
    .prepare('SELECT * FROM material3d_scenes WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map((row) => {
      try {
        const parsed = JSON.parse(row.payload || '{}')
        if (!parsed || typeof parsed !== 'object') return null
        return { ...parsed, id: String(parsed.id || row.scene_id) }
      } catch {
        return null
      }
    })
    .filter(Boolean)
  const sceneLayouts = db
    .prepare('SELECT * FROM scene_layouts WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map((row) => {
      try {
        return sanitizeStoredSceneLayout(JSON.parse(row.layout || '{}'))
      } catch {
        return null
      }
    })
    .filter(Boolean)
  const shots = db
    .prepare('SELECT * FROM shots WHERE project_id = ? ORDER BY sort, id')
    .all(pid)
    .map(rowToShot)
  // 画布几何：按 node_key 排序，读回顺序稳定（前端 diff 依赖它不变）
  const canvas = db
    .prepare('SELECT node_key, x, y FROM canvas_layouts WHERE project_id = ? ORDER BY node_key')
    .all(pid)
    .map((row) => ({ key: row.node_key, x: Number(row.x), y: Number(row.y) }))
  const rev = Number(p.revision)
  const projectExtra = parseJsonColumn(p.extra, {})
  return {
    schema: 1,
    name: p.title || p.name,
    style: p.style,
    aspect: p.aspect,
    source: p.source,
    logline: p.logline,
    revision: Number.isFinite(rev) && rev >= 0 ? Math.floor(rev) : 0,
    created_at: p.created_at,
    updated_at: p.updated_at,
    characters,
    assets,
    designs,
    lexiconWhitebox,
    material3dScenes,
    sceneLayouts,
    episodes,
    shots,
    canvas,
    ...(projectExtra.imageShotsToAssetCards ? { imageShotsToAssetCards: true } : {}),
  }
}

function assetExtraFromRow(raw) {
  const extra = parseJsonColumn(raw, {})
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return {}
  return extra
}

/** 与前端 `formatSrtTime` 一致，仅供遗留 cues 迁移 */
function formatSrtTimeMs(ms) {
  const total = Math.max(0, Math.round(ms))
  const h = Math.floor(total / 3_600_000)
  const m = Math.floor((total % 3_600_000) / 60_000)
  const s = Math.floor((total % 60_000) / 1000)
  const millis = total % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

function serializeSubtitleCuesToSrt(cues) {
  const rows = (Array.isArray(cues) ? cues : [])
    .map((c) => ({
      startMs: Number(c?.startMs) || 0,
      endMs: Number(c?.endMs) || 0,
      text: String(c?.text || '').trim(),
    }))
    .filter((c) => c.text)
    .sort((a, b) => a.startMs - b.startMs)
  if (!rows.length) return ''
  return rows
    .map(
      (cue, i) =>
        `${i + 1}\n${formatSrtTimeMs(cue.startMs)} --> ${formatSrtTimeMs(cue.endMs)}\n${cue.text}\n`,
    )
    .join('\n')
}

function resolveSubtitleSrtBody(extra, kind) {
  const raw = typeof extra?.srtBody === 'string' ? extra.srtBody.trim() : ''
  if (raw) return raw
  if (kind !== 'subtitle') return ''
  const cues = Array.isArray(extra?.cues) ? extra.cues : []
  return serializeSubtitleCuesToSrt(cues)
}

function rowToAsset(a) {
  const extra = assetExtraFromRow(a.extra)
  const kind = a.kind || 'image'
  const prompt = typeof extra.prompt === 'string' ? extra.prompt : ''
  const refIds = Array.isArray(extra.refIds) ? extra.refIds.filter((x) => typeof x === 'string') : []
  const sourceShotIds = Array.isArray(extra.sourceShotIds)
    ? extra.sourceShotIds.filter((x) => typeof x === 'string')
    : []
  const srtSourceIds = Array.isArray(extra.srtSourceIds)
    ? extra.srtSourceIds.filter((x) => typeof x === 'string')
    : []
  const voiceId = typeof extra.voiceId === 'string' ? extra.voiceId.trim() : ''
  const cuePerformances = Array.isArray(extra.cuePerformances) ? extra.cuePerformances : []
  const directorNote = typeof extra.directorNote === 'string' ? extra.directorNote : ''
  const timedVoiceMeta =
    extra.timedVoiceMeta && typeof extra.timedVoiceMeta === 'object' ? extra.timedVoiceMeta : undefined
  const promptSource =
    extra.promptSource === 'dialogue' || extra.promptSource === 'video_prompt'
      ? extra.promptSource
      : undefined
  const srtBody = resolveSubtitleSrtBody(extra, kind)
  return {
    kind,
    title: a.title || '',
    url: a.url || '',
    note: a.note || '',
    tags: JSON.parse(a.tags || '[]'),
    ...(a.design_id ? { designId: a.design_id } : {}),
    ...(a.canvas_id ? { canvasId: a.canvas_id } : {}),
    ...(prompt ? { prompt } : {}),
    ...(refIds.length ? { refIds } : {}),
    ...(sourceShotIds.length ? { sourceShotIds } : {}),
    ...(srtSourceIds.length ? { srtSourceIds } : {}),
    ...(voiceId ? { voiceId } : {}),
    ...(cuePerformances.length ? { cuePerformances } : {}),
    ...(directorNote ? { directorNote } : {}),
    ...(timedVoiceMeta ? { timedVoiceMeta } : {}),
    ...(promptSource ? { promptSource } : {}),
    ...(srtBody ? { srtBody } : {}),
  }
}

function packAssetExtra(a) {
  const extra = {}
  const prompt = typeof a?.prompt === 'string' ? a.prompt.trim() : ''
  if (prompt) extra.prompt = prompt
  const refIds = Array.isArray(a?.refIds) ? a.refIds.filter((x) => typeof x === 'string') : []
  if (refIds.length) extra.refIds = refIds
  const sourceShotIds = Array.isArray(a?.sourceShotIds)
    ? a.sourceShotIds.filter((x) => typeof x === 'string')
    : []
  if (sourceShotIds.length) extra.sourceShotIds = sourceShotIds
  const srtSourceIds = Array.isArray(a?.srtSourceIds)
    ? a.srtSourceIds.filter((x) => typeof x === 'string')
    : []
  if (srtSourceIds.length) extra.srtSourceIds = srtSourceIds
  const voiceId = typeof a?.voiceId === 'string' ? a.voiceId.trim() : ''
  if (voiceId) extra.voiceId = voiceId
  if (Array.isArray(a?.cuePerformances) && a.cuePerformances.length) {
    extra.cuePerformances = a.cuePerformances
  }
  const directorNote = typeof a?.directorNote === 'string' ? a.directorNote.trim() : ''
  if (directorNote) extra.directorNote = directorNote
  if (a?.timedVoiceMeta && typeof a.timedVoiceMeta === 'object') {
    extra.timedVoiceMeta = a.timedVoiceMeta
  }
  if (a?.promptSource === 'dialogue' || a?.promptSource === 'video_prompt') {
    extra.promptSource = a.promptSource
  }
  const kind = String(a?.kind || 'image')
  let srt = typeof a?.srtBody === 'string' ? a.srtBody.trim() : ''
  if (!srt && kind === 'subtitle' && Array.isArray(a?.cues) && a.cues.length) {
    srt = serializeSubtitleCuesToSrt(a.cues)
  }
  if (srt) extra.srtBody = srt
  return Object.keys(extra).length ? JSON.stringify(extra) : '{}'
}

/**
 * 落库。合并语义与旧版一致：
 *   只更新传入的顶层字段，没传的一律保留；
 *   shots / characters / episodes 传入即全量替换（调用方在 POST 路由里先做 mergeShots）。
 */
export function writeProject(root, name, data = {}) {
  open(root)
  invalidateProjectHealth()
  const n = safeProjectName(name)
  const now = new Date().toISOString()
  const cur = readProjectRow(db, n)
  if (!cur) {
    // 与旧版行为对齐：写不存在的项目 = 隐式创建骨架
    db.prepare(
      `INSERT INTO projects (name,title,style,aspect,source,logline,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(n, String(data.name || n), '', '16:9', '', '', now, now)
    return writeProject(root, n, data)
  }
  const pid = cur.id
  const cols = {
    title: 'name',
    style: 'style',
    aspect: 'aspect',
    source: 'source',
    logline: 'logline',
  }
  const sets = []
  const vals = []
  for (const [k, col] of Object.entries(cols)) {
    if (data[k] === undefined) continue
    if (typeof data[k] !== 'string') throw new Error(`${k} 必须是字符串`)
    sets.push(`${col} = ?`)
    vals.push(data[k])
  }
  if (sets.length) {
    db.prepare(`UPDATE projects SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).run(...vals, now, pid)
  }

  if (data.shots !== undefined) {
    if (!Array.isArray(data.shots)) throw new Error('shots 必须是数组 —— 拒绝写入会丢掉镜头列表的内容')
    db.prepare('DELETE FROM shots WHERE project_id = ?').run(pid)
    for (const [i, s] of data.shots.entries()) insertShot(db, pid, s, i, now)
  }

  if (data.assets !== undefined) {
    if (!Array.isArray(data.assets)) throw new Error('assets 必须是数组')
    // 画布身份兜底：调用方可能没带 canvasId（旧客户端、或某条同步通道漏传）。
    // 这里按 design_id 优先、其次 kind+title 沿用旧值——整表替换最容易丢的就是这个字段，
    // 丢了就等于素材参考连线断链，所以服务端再拦一次，而不是只在某一处前端代码里保证。
    const oldAssets = db.prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY sort, id').all(pid)
    const byDesign = new Map()
    const byTitle = new Map()
    for (const a of oldAssets) {
      const cid = String(a.canvas_id || '').trim()
      if (!cid) continue
      const designId = String(a.design_id || '').trim()
      if (designId && !byDesign.has(designId)) byDesign.set(designId, cid)
      const key = `${a.kind || 'image'}:${String(a.title || '').trim()}`
      if (!byTitle.has(key)) byTitle.set(key, cid)
    }
    const used = new Set()
    const clean = data.assets.map((a) => {
      const kind = String(a?.kind || 'image')
      const title = String(a?.title || '')
      const designId = String(a?.designId || '').trim()
      let canvasId = String(a?.canvasId || '').trim()
      if (!canvasId) canvasId = byDesign.get(designId) || byTitle.get(`${kind}:${title.trim()}`) || ''
      // 同一身份被两张卡同时占用会让画布出现两个同 id 节点，后来的让位
      if (canvasId && used.has(canvasId)) canvasId = ''
      if (canvasId) used.add(canvasId)
      let srtBody = typeof a?.srtBody === 'string' ? a.srtBody.trim() : ''
      if (!srtBody && kind === 'subtitle' && Array.isArray(a?.cues) && a.cues.length) {
        srtBody = serializeSubtitleCuesToSrt(a.cues)
      }
      return {
        kind,
        title,
        url: String(a?.url || ''),
        note: String(a?.note || ''),
        tags: a?.tags ?? [],
        designId,
        canvasId,
        prompt: typeof a?.prompt === 'string' ? a.prompt : '',
        refIds: Array.isArray(a?.refIds) ? a.refIds : [],
        sourceShotIds: Array.isArray(a?.sourceShotIds) ? a.sourceShotIds : [],
        srtSourceIds: Array.isArray(a?.srtSourceIds) ? a.srtSourceIds : [],
        ...(typeof a?.voiceId === 'string' && a.voiceId.trim() ? { voiceId: a.voiceId.trim() } : {}),
        ...(Array.isArray(a?.cuePerformances) && a.cuePerformances.length
          ? { cuePerformances: a.cuePerformances }
          : {}),
        ...(typeof a?.directorNote === 'string' && a.directorNote.trim()
          ? { directorNote: a.directorNote.trim() }
          : {}),
        ...(a?.timedVoiceMeta && typeof a.timedVoiceMeta === 'object'
          ? { timedVoiceMeta: a.timedVoiceMeta }
          : {}),
        ...(a?.promptSource === 'dialogue' || a?.promptSource === 'video_prompt'
          ? { promptSource: a.promptSource }
          : {}),
        ...(srtBody ? { srtBody } : {}),
      }
    })
    db.prepare('DELETE FROM assets WHERE project_id = ?').run(pid)
    for (const [i, a] of clean.entries()) {
      db.prepare(
        'INSERT INTO assets (project_id,kind,title,url,note,tags,design_id,canvas_id,sort,extra) VALUES (?,?,?,?,?,?,?,?,?,?)',
      ).run(
        pid,
        a.kind,
        a.title,
        a.url,
        a.note,
        JSON.stringify(a.tags),
        a.designId,
        a.canvasId,
        i,
        packAssetExtra(a),
      )
    }
  }

  if (data.imageShotsToAssetCards !== undefined) {
    const prev = parseJsonColumn(cur.extra, {})
    const next = { ...prev, imageShotsToAssetCards: Boolean(data.imageShotsToAssetCards) }
    db.prepare('UPDATE projects SET extra = ?, updated_at = ? WHERE id = ?').run(
      jsonColumn(next),
      now,
      pid,
    )
  }

  if (data.designs !== undefined) {
    if (!Array.isArray(data.designs)) throw new Error('designs 必须是数组')
    // 原子写入：先 DELETE 再逐条 INSERT，任一插入失败都必须回到提交前。
    // 否则会留下「旧卡全没、新卡没进」的中间态（标识撞唯一约束时最典型）。
    db.exec('BEGIN IMMEDIATE')
    try {
      db.prepare('DELETE FROM designs WHERE project_id = ?').run(pid)
      for (const [i, d] of data.designs.entries()) {
        db.prepare(
          `INSERT INTO designs
           (project_id,design_id,kind,subtype,name,refs,summary_cn,prompt_en,keywords,image,candidates,active_idx,views,sort)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          pid,
          String(d?.id || ''),
          String(d?.kind || 'scene'),
          String(d?.subtype || ''),
          String(d?.name || ''),
          JSON.stringify(d?.refs ?? []),
          String(d?.summaryCn || ''),
          String(d?.promptEn || ''),
          JSON.stringify(d?.keywords ?? []),
          String(d?.image || ''),
          JSON.stringify(d?.candidates ?? []),
          typeof d?.activeIdx === 'number' ? d.activeIdx : null,
          JSON.stringify(d?.views && typeof d.views === 'object' ? d.views : {}),
          i,
        )
      }
      db.exec('COMMIT')
    } catch (e) {
      try {
        db.exec('ROLLBACK')
      } catch {
        /* 事务已被 SQLite 结束时 ROLLBACK 也会报错，忽略 */
      }
      throw e
    }
  }

  if (data.lexiconWhitebox !== undefined) {
    if (!Array.isArray(data.lexiconWhitebox)) throw new Error('lexiconWhitebox 必须是数组')
    const clean = data.lexiconWhitebox.map((d, i) => {
      const id = String(d?.id || '').trim()
      if (!id) throw new Error(`镜头语言白模第 ${i + 1} 项缺少 id`)
      const title = String(d?.title || id).trim()
      const payload = { ...d, id, title }
      if (JSON.stringify(payload).length > 2_000_000) throw new Error(`白模 ${id} 数据过大`)
      return { id, payload }
    })
    db.prepare('DELETE FROM lexicon_whitebox WHERE project_id = ?').run(pid)
    for (const [i, { id, payload }] of clean.entries()) {
      db.prepare(
        `INSERT INTO lexicon_whitebox (project_id,sheet_id,payload,sort,updated_at) VALUES (?,?,?,?,?)`,
      ).run(pid, id, JSON.stringify(payload), i, now)
    }
  }

  if (data.material3dScenes !== undefined) {
    if (!Array.isArray(data.material3dScenes)) throw new Error('material3dScenes 必须是数组')
    const clean = data.material3dScenes.map((d, i) => {
      const id = String(d?.id || '').trim()
      if (!id) throw new Error(`场景三维第 ${i + 1} 项缺少 id`)
      const name = String(d?.name || id).trim()
      const payload = { ...d, id, name }
      if (JSON.stringify(payload).length > 2_000_000) throw new Error(`三维场景 ${id} 数据过大`)
      return { id, payload }
    })
    db.prepare('DELETE FROM material3d_scenes WHERE project_id = ?').run(pid)
    for (const [i, { id, payload }] of clean.entries()) {
      db.prepare(
        `INSERT INTO material3d_scenes (project_id,scene_id,payload,sort,updated_at) VALUES (?,?,?,?,?)`,
      ).run(pid, id, JSON.stringify(payload), i, now)
    }
  }

  if (data.sceneLayouts !== undefined) {
    if (!Array.isArray(data.sceneLayouts)) throw new Error('sceneLayouts 必须是数组')
    const clean = data.sceneLayouts.map((d, i) => {
      const one = sanitizeStoredSceneLayout(d)
      if (!one) throw new Error(`场景布局第 ${i + 1} 项无效（需要 id/episode/sceneNo/w/h）`)
      if (JSON.stringify(one).length > 1_000_000) throw new Error(`场景布局 ${one.id} 过大`)
      return one
    })
    db.prepare('DELETE FROM scene_layouts WHERE project_id = ?').run(pid)
    for (const [i, d] of clean.entries()) {
      db.prepare(
        `INSERT INTO scene_layouts (project_id,layout_id,episode,scene_no,layout,sort,updated_at)
         VALUES (?,?,?,?,?,?,?)`,
      ).run(pid, d.id, d.episode, d.sceneNo, JSON.stringify(d), i, now)
    }
  }

  // 画布几何：逐行 upsert，只在用户完成拖动/增删卡片后提交。
  // 与 assets 的整表替换区分开——这里漏传一个 key 只是那一张卡回到默认落位，不会丢别的卡。
  if (data.canvas !== undefined) {
    if (!Array.isArray(data.canvas)) throw new Error('canvas 必须是数组')
    if (data.canvas.length > MAX_CANVAS_ROWS) {
      throw new Error(`canvas 单次最多 ${MAX_CANVAS_ROWS} 行，收到 ${data.canvas.length} 行`)
    }
    const upsert = db.prepare(
      `INSERT INTO canvas_layouts (project_id,node_key,x,y,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(project_id,node_key) DO UPDATE SET x=excluded.x, y=excluded.y, updated_at=excluded.updated_at`,
    )
    const seen = new Set()
    for (const [i, item] of data.canvas.entries()) {
      const key = assertCanvasKey(item?.key, `canvas 第 ${i + 1} 项`)
      const x = Number(item?.x)
      const y = Number(item?.y)
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error(`canvas 第 ${i + 1} 项的坐标不是有限数`)
      }
      // 同一 key 在一次请求里重复出现，以第一次为准：后面的更容易是重排残留
      if (seen.has(key)) continue
      seen.add(key)
      upsert.run(pid, key, x, y, now)
    }
  }

  // 删除与顺序无关但语义优先：同一 key 既提交坐标又声明删除时以删除为准
  // （与 deleteShotIds 的既有约定一致：同一 id 两处出现时以删除为准）
  if (data.canvasDelete !== undefined) {
    if (!Array.isArray(data.canvasDelete)) throw new Error('canvasDelete 必须是数组')
    if (data.canvasDelete.length > MAX_CANVAS_ROWS) {
      throw new Error(`canvasDelete 单次最多 ${MAX_CANVAS_ROWS} 项，收到 ${data.canvasDelete.length} 项`)
    }
    const del = db.prepare('DELETE FROM canvas_layouts WHERE project_id = ? AND node_key = ?')
    for (const [i, raw] of data.canvasDelete.entries()) {
      del.run(pid, assertCanvasKey(raw, `canvasDelete 第 ${i + 1} 项`))
    }
  }

  if (data.characters !== undefined) {
    if (!Array.isArray(data.characters)) throw new Error('characters 必须是数组')
    db.prepare('DELETE FROM characters WHERE project_id = ?').run(pid)
    for (const [i, c] of data.characters.entries()) {
      db.prepare(
        `INSERT INTO characters
         (project_id,name,role,age,look_cn,look_en,palette,keywords,sort,image,candidates,active_idx,
          expressions,expression_sheet,voice,voice_provider,voice_model_key,voice_sample,reference_images)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        pid, String(c?.name || ''), String(c?.role || ''), String(c?.age || ''),
        String(c?.look_cn || ''), String(c?.look_en || ''), String(c?.palette || ''),
        JSON.stringify(c?.keywords ?? []), i,
        String(c?.image || ''), JSON.stringify(c?.candidates ?? []),
        typeof c?.activeIdx === 'number' ? c.activeIdx : null,
        jsonColumn(c?.expressions), jsonColumn(c?.expression_sheet),
        String(c?.voice || ''), String(c?.voice_provider || ''), String(c?.voice_model_key || ''),
        jsonColumn(c?.voice_sample),
        JSON.stringify(Array.isArray(c?.reference_images) ? c.reference_images : []),
      )
    }
  }

  if (data.episodes !== undefined) {
    if (!Array.isArray(data.episodes)) throw new Error('episodes 必须是数组')
    db.prepare('DELETE FROM episodes WHERE project_id = ?').run(pid)
    db.prepare('DELETE FROM scenes WHERE project_id = ?').run(pid)
    for (const [i, ep] of data.episodes.entries()) {
      const no = Number(ep?.no) || i + 1
      db.prepare(
        `INSERT INTO episodes (project_id,no,title,hook,target_seconds,sort) VALUES (?,?,?,?,?,?)`,
      ).run(
        pid, no, String(ep?.title || ''), String(ep?.hook || ''),
        ep?.targetSeconds == null ? null : Number(ep.targetSeconds), i,
      )
      for (const [si, sc] of (ep?.scenes || []).entries()) {
        db.prepare(
          `INSERT INTO scenes (project_id,ep_no,no,slug,place,time,beats,characters,intensity,tone,sort)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          pid, no, sc?.no == null ? si + 1 : Number(sc.no),
          String(sc?.slug || ''), String(sc?.place || ''), String(sc?.time || ''),
          String(sc?.beats || ''), JSON.stringify(sc?.characters ?? []),
          sc?.intensity == null ? null : Number(sc.intensity),
          String(sc?.tone || ''), si,
        )
      }
    }
  }

  const p = readProjectRow(db, n)
  const prevRev = Number(cur.revision)
  const baseRev = Number.isFinite(prevRev) && prevRev >= 0 ? Math.floor(prevRev) : 0
  const nextRev = baseRev + 1
  db.prepare('UPDATE projects SET updated_at = ?, revision = ? WHERE id = ?').run(now, nextRev, pid)
  return assemble({ ...p, updated_at: now, revision: nextRev })
}

/** 新建项目。已存在则报错（不覆盖） */
export function createProject(root, name, init = {}) {
  open(root)
  invalidateProjectHealth()
  const n = safeProjectName(name)
  if (readProjectRow(db, n)) throw new Error(`项目已存在：${n}`)
  const now = new Date().toISOString()
  db.prepare(
    `INSERT INTO projects (name,title,style,aspect,source,logline,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(n, String(init.title || n), String(init.style || ''), String(init.aspect || '16:9'), '', '', now, now)
  return { name: n, created: true }
}

/**
 * 写回模式：
 * - `partial`（缺省）：本次提交只是「要改的那几条」，其余镜头原样保留且**不打标记**。
 * - `full`：本次提交声明为「当前全集」，缺席的既有镜头保留并标 orphan（保护性保留，不删）。
 *
 * 为什么缺省是 partial：漏传 `full` 只是少一个诊断标记；漏传 `partial`
 * 会让每一次单镜写回都生产不可见、不可清理的孤儿（这正是本次要修的病）。
 */
export const SHOTS_MODES = ['partial', 'full']

export function normalizeShotsMode(mode) {
  const m = String(mode ?? '').trim()
  if (!m) return 'partial'
  if (!SHOTS_MODES.includes(m)) throw new Error(`shotsMode 只能是 partial 或 full，收到：${m}`)
  return m
}

/**
 * 画布布局的 key 形态：`shot:<shotId>` / `asset:<canvasId>`。
 *
 * 只用这两种前缀，是因为节点 id 必须能由 key 确定性派生（素材卡 id 就是
 * `asset-<canvasId>`，与 shot.refIds 里的 token 同源）。多一种前缀就多一处
 * 「派生规则」与「实际节点 id」对不上的机会。
 */
export const CANVAS_KEY_PREFIXES = ['shot:', 'asset:']

/** 单次布局写入的行数上限：>5000 一定是把整块画布当补丁发过来了 */
export const MAX_CANVAS_ROWS = 5000

export function isCanvasNodeKey(key) {
  const k = String(key ?? '')
  return CANVAS_KEY_PREFIXES.some((p) => k.startsWith(p) && k.length > p.length)
}

/** 校验并规整 key；不合法直接抛错，让外层 400 而不是静默丢一行 */
export function assertCanvasKey(key, where = 'canvas') {
  const k = String(key ?? '').trim()
  if (!isCanvasNodeKey(k)) {
    throw new Error(`${where} 的 key 无效：${k || '(空)'}（只接受 shot:<shotId> 或 asset:<canvasId>）`)
  }
  return k
}

/**
 * 字段级合并：只更新 incoming 里出现的字段，未出现的保持原样。
 * 只有 `full` 模式才把不在 incoming 里的现有镜头标 orphan；`partial` 不碰标记。
 * handEdited 的手改保护不在这里做（保存是人的意图；保护在生成时）。
 */
export function mergeShots(existing = [], incoming = [], mode = 'partial') {
  const resolved = normalizeShotsMode(mode)
  const byId = new Map()
  for (const s of existing) if (s && s.id) byId.set(s.id, s)
  const out = []
  const touched = new Set()

  for (const inc of incoming) {
    if (!inc || !inc.id) continue
    const old = byId.get(inc.id)
    touched.add(inc.id)
    if (!old) {
      out.push({ ...inc })
      continue
    }
    const merged = { ...old }
    for (const [k, v] of Object.entries(inc)) {
      if (k === 'handEdited') continue
      if (v === undefined) continue
      merged[k] = v
    }
    // handEdited 只增不减：一旦手改过就永久留痕。
    // 例外只有显式解锁：incoming 带 `handEditedUnlocked`（非空字符串数组）时，
    // 这些字段从标记里移除——「交由模型重写」这类动作必须能真的解除锁，
    // 否则正文会被永久冻结。其余字段仍按并集保留。
    const unlocked = Array.isArray(inc.handEditedUnlocked)
      ? inc.handEditedUnlocked.map((x) => String(x)).filter(Boolean)
      : []
    if (unlocked.length) {
      const keep = new Set([...(old.handEdited || []), ...(Array.isArray(inc.handEdited) ? inc.handEdited : [])])
      for (const k of unlocked) keep.delete(k)
      if (keep.size) merged.handEdited = [...keep]
      else delete merged.handEdited
    } else {
      const hand = new Set([...(old.handEdited || []), ...(Array.isArray(inc.handEdited) ? inc.handEdited : [])])
      if (hand.size) merged.handEdited = [...hand]
    }
    // 解锁指令只是一次性信号，不落库
    delete merged.handEditedUnlocked
    delete merged.orphan
    out.push(merged)
  }

  // 局部写回：未提交的镜头原样保留（含它们已有的标记），不新打 orphan
  for (const s of existing) {
    if (!s || !s.id || touched.has(s.id)) continue
    out.push(resolved === 'full' ? { ...s, orphan: true } : s)
  }
  return out
}

/**
 * 显式删除镜头：只删传入的 id。
 * 与 mergeShots 的 orphan 语义分开——缺席是保护性保留，只有点名才是删除意图。
 */
export function deleteShots(existing = [], ids = []) {
  if (!Array.isArray(ids) || ids.length === 0) return { shots: existing, removed: 0 }
  const drop = new Set(ids.map((x) => String(x)))
  const shots = existing.filter((s) => !s || !s.id || !drop.has(String(s.id)))
  return { shots, removed: existing.length - shots.length }
}

/** 兜底清理悬空转场：transition_out.to 指向已不存在的 shotId 时清除 */
export function pruneDanglingTransitions(shots = []) {
  const ids = new Set(shots.filter((s) => s && s.id).map((s) => String(s.id)))
  let cleared = 0
  const out = shots.map((s) => {
    const to = s?.transition_out?.to
    if (!s || !to) return s
    if (!String(to).startsWith('E') || ids.has(String(to))) return s
    cleared++
    return { ...s, transition_out: null }
  })
  return { shots: out, cleared }
}

/** 集内镜号唯一性：重复会让 E{集}-{镜号} 的 id 碰撞 */
export function findDuplicateShotNos(shots = []) {
  const seen = new Map()
  const dups = []
  for (const s of shots) {
    if (!s || !s.id || s.orphan) continue
    const no = String(s.no ?? '').trim()
    if (!no) continue
    const key = `${Number(s.episode) || 1}:${no}`
    if (seen.has(key)) dups.push({ episode: Number(s.episode) || 1, no, ids: [seen.get(key), String(s.id)] })
    else seen.set(key, String(s.id))
  }
  return dups
}

// ---------------------------------------------------------------- 多宫格提示词方案库 & 切格作业

const GRID_LAYOUTS = new Set(['2x2', '2x3', '3x3'])
const GRID_ASPECTS = new Set(['16:9', '9:16'])
const GRID_SOURCES = new Set(['creative', 'bots', 'manual'])

function normGridLayout(raw) {
  const s = String(raw || '2x2').trim().toLowerCase().replace(/×/g, 'x')
  return GRID_LAYOUTS.has(s) ? s : '2x2'
}

function normGridAspect(raw) {
  const s = String(raw || '16:9').trim()
  return GRID_ASPECTS.has(s) ? s : '16:9'
}

function normGridSource(raw) {
  const s = String(raw || 'manual').trim().toLowerCase()
  return GRID_SOURCES.has(s) ? s : 'manual'
}

function gridCellTargetCount(layout) {
  if (layout === '3x3') return 9
  if (layout === '2x3') return 6
  return 4
}

function normGridCells(cells, layout) {
  const target = gridCellTargetCount(layout)
  const list = Array.isArray(cells) ? cells : []
  const byIdx = new Map()
  for (let i = 0; i < list.length; i++) {
    const c = list[i]
    if (!c || typeof c !== 'object') continue
    const rawIdx = Number(c.index)
    const idx = Number.isInteger(rawIdx) && rawIdx >= 1 && rawIdx <= target ? rawIdx : i + 1
    if (idx < 1 || idx > target) continue
    byIdx.set(idx, {
      index: idx,
      shotSize: String(c.shotSize ?? c.shot_size ?? '').trim(),
      prompt: String(c.prompt ?? '').trim(),
      dialogue: String(c.dialogue ?? '').trim(),
    })
  }
  const out = []
  for (let i = 1; i <= target; i++) {
    out.push(byIdx.get(i) || { index: i, shotSize: '', prompt: '', dialogue: '' })
  }
  return out
}

function normGridRefAssets(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const url = String(item.url || '').trim()
    if (!url || seen.has(url)) continue
    seen.add(url)
    out.push({
      id: String(item.id || url).trim(),
      kind: String(item.kind || 'asset').trim(),
      label: String(item.label || item.name || '参考图').trim(),
      url,
    })
  }
  return out.slice(0, 10)
}

function formatGridPlanRow(row) {
  if (!row) return null
  const layout = normGridLayout(row.layout)
  const cells = normGridCells(safeJsonParse(row.cells, []), layout)
  const refAssets = normGridRefAssets(safeJsonParse(row.ref_assets, []))
  const lastJob = row.last_job ? safeJsonParse(row.last_job, null) : null
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    title: String(row.title || '未命名方案'),
    layout,
    aspect: normGridAspect(row.aspect),
    source: normGridSource(row.source),
    globalStyle: String(row.global_style || ''),
    cells,
    refAssets,
    ...(lastJob ? { lastJob } : {}),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }
}

export function listGridPlans(root, projectId) {
  const pid = safeProjectName(projectId)
  const d = open(root)
  const rows = d
    .prepare('SELECT * FROM grid_prompt_plans WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC')
    .all(pid)
  return rows.map(formatGridPlanRow).filter(Boolean)
}

export function getGridPlan(root, projectId, planId) {
  const pid = safeProjectName(projectId)
  const id = String(planId || '').trim()
  if (!id) return null
  const d = open(root)
  const row = d
    .prepare('SELECT * FROM grid_prompt_plans WHERE project_id = ? AND id = ?')
    .get(pid, id)
  return formatGridPlanRow(row)
}

export function createGridPlan(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const d = open(root)
  const id = String(input.id || '').trim() || `gp_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
  const layout = normGridLayout(input.layout)
  const aspect = normGridAspect(input.aspect)
  const source = normGridSource(input.source)
  const title = String(input.title || '').trim() || `未命名 ${layout.replace('x', '×')} 方案`
  const globalStyle = String(input.globalStyle ?? input.global_style ?? '').trim()
  const cells = normGridCells(input.cells, layout)
  const refAssets = normGridRefAssets(input.refAssets ?? input.ref_assets)
  const now = new Date().toISOString()
  d.prepare(
    `INSERT INTO grid_prompt_plans
      (id, project_id, title, layout, aspect, source, global_style, cells, ref_assets, last_job, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    pid,
    title,
    layout,
    aspect,
    source,
    globalStyle,
    JSON.stringify(cells),
    JSON.stringify(refAssets),
    input.lastJob ? JSON.stringify(input.lastJob) : '',
    now,
    now,
  )
  return getGridPlan(root, pid, id)
}

export function updateGridPlan(root, projectId, planId, patch = {}) {
  const pid = safeProjectName(projectId)
  const id = String(planId || '').trim()
  const existing = getGridPlan(root, pid, id)
  if (!existing) return null
  const layout = patch.layout !== undefined ? normGridLayout(patch.layout) : existing.layout
  const aspect = patch.aspect !== undefined ? normGridAspect(patch.aspect) : existing.aspect
  const source = patch.source !== undefined ? normGridSource(patch.source) : existing.source
  const title = patch.title !== undefined ? (String(patch.title || '').trim() || existing.title) : existing.title
  const globalStyle =
    patch.globalStyle !== undefined || patch.global_style !== undefined
      ? String(patch.globalStyle ?? patch.global_style ?? '').trim()
      : existing.globalStyle

  let cells = existing.cells
  if (Array.isArray(patch.cells)) {
    // 支持局部按 index 合并更新（如对话只修改第 3 格），也支持整表替换
    const target = gridCellTargetCount(layout)
    const mergeMode = patch.mergeCells === true || (patch.cells.length < target && patch.replaceCells !== true)
    if (mergeMode) {
      const byIdx = new Map(normGridCells(existing.cells, layout).map((c) => [c.index, { ...c }]))
      for (const raw of patch.cells) {
        if (!raw || typeof raw !== 'object') continue
        const idx = Number(raw.index)
        if (!Number.isInteger(idx) || idx < 1 || idx > target) continue
        const prev = byIdx.get(idx) || { index: idx, shotSize: '', prompt: '', dialogue: '' }
        byIdx.set(idx, {
          index: idx,
          shotSize: raw.shotSize !== undefined || raw.shot_size !== undefined
            ? String(raw.shotSize ?? raw.shot_size ?? '').trim()
            : prev.shotSize,
          prompt: raw.prompt !== undefined ? String(raw.prompt ?? '').trim() : prev.prompt,
          dialogue: raw.dialogue !== undefined ? String(raw.dialogue ?? '').trim() : prev.dialogue,
        })
      }
      cells = normGridCells([...byIdx.values()], layout)
    } else {
      cells = normGridCells(patch.cells, layout)
    }
  } else if (layout !== existing.layout) {
    cells = normGridCells(existing.cells, layout)
  }

  const refAssets =
    patch.refAssets !== undefined || patch.ref_assets !== undefined
      ? normGridRefAssets(patch.refAssets ?? patch.ref_assets)
      : existing.refAssets

  const lastJob = patch.lastJob !== undefined ? patch.lastJob : existing.lastJob ?? null
  const now = new Date().toISOString()
  const d = open(root)
  d.prepare(
    `UPDATE grid_prompt_plans
     SET title = ?, layout = ?, aspect = ?, source = ?, global_style = ?, cells = ?, ref_assets = ?, last_job = ?, updated_at = ?
     WHERE project_id = ? AND id = ?`,
  ).run(
    title,
    layout,
    aspect,
    source,
    globalStyle,
    JSON.stringify(cells),
    JSON.stringify(refAssets),
    lastJob ? JSON.stringify(lastJob) : '',
    now,
    pid,
    id,
  )
  return getGridPlan(root, pid, id)
}

export function deleteGridPlan(root, projectId, planId) {
  const pid = safeProjectName(projectId)
  const id = String(planId || '').trim()
  if (!id) return false
  const d = open(root)
  const r = d.prepare('DELETE FROM grid_prompt_plans WHERE project_id = ? AND id = ?').run(pid, id)
  return Number(r.changes || 0) > 0
}

function formatGridJobRow(row) {
  if (!row) return null
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    planId: String(row.plan_id || ''),
    layout: normGridLayout(row.layout),
    aspect: normGridAspect(row.aspect),
    modelKey: String(row.model_key || ''),
    fullImageUrl: String(row.full_image_url || ''),
    width: Number(row.image_width) || 0,
    height: Number(row.image_height) || 0,
    xSplits: safeJsonParse(row.x_splits, []),
    ySplits: safeJsonParse(row.y_splits, []),
    outerTrim: row.outer_trim ? safeJsonParse(row.outer_trim, null) : null,
    trimBorderPx: Number(row.trim_border_px) || 0,
    slices: safeJsonParse(row.slices, []),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }
}

export function saveGridJob(root, projectId, job = {}) {
  const pid = safeProjectName(projectId)
  const d = open(root)
  const id = String(job.id || '').trim() || `gj_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
  const now = new Date().toISOString()
  d.prepare(
    `INSERT INTO grid_jobs
      (id, project_id, plan_id, layout, aspect, model_key, full_image_url, image_width, image_height, x_splits, y_splits, outer_trim, trim_border_px, slices, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(id) DO UPDATE SET
       x_splits = excluded.x_splits,
       y_splits = excluded.y_splits,
       outer_trim = excluded.outer_trim,
       trim_border_px = excluded.trim_border_px,
       slices = excluded.slices,
       updated_at = excluded.updated_at`,
  ).run(
    id,
    pid,
    String(job.planId || ''),
    normGridLayout(job.layout),
    normGridAspect(job.aspect),
    String(job.modelKey || ''),
    String(job.fullImageUrl || ''),
    Math.round(Number(job.width) || 0),
    Math.round(Number(job.height) || 0),
    JSON.stringify(Array.isArray(job.xSplits) ? job.xSplits : []),
    JSON.stringify(Array.isArray(job.ySplits) ? job.ySplits : []),
    job.outerTrim ? JSON.stringify(job.outerTrim) : '',
    Math.max(0, Math.round(Number(job.trimBorderPx) || 0)),
    JSON.stringify(Array.isArray(job.slices) ? job.slices : []),
    now,
    now,
  )
  return getGridJob(root, pid, id)
}

export function getGridJob(root, projectId, gridJobId) {
  const pid = safeProjectName(projectId)
  const id = String(gridJobId || '').trim()
  if (!id) return null
  const d = open(root)
  const row = d
    .prepare('SELECT * FROM grid_jobs WHERE project_id = ? AND id = ?')
    .get(pid, id)
  return formatGridJobRow(row)
}

export function updateGridJobSlices(root, projectId, gridJobId, patch = {}) {
  const pid = safeProjectName(projectId)
  const existing = getGridJob(root, pid, gridJobId)
  if (!existing) return null
  const now = new Date().toISOString()
  const d = open(root)
  const xSplits = Array.isArray(patch.xSplits) ? patch.xSplits : existing.xSplits
  const ySplits = Array.isArray(patch.ySplits) ? patch.ySplits : existing.ySplits
  const outerTrim = patch.outerTrim !== undefined ? patch.outerTrim : existing.outerTrim
  const trimBorderPx =
    patch.trimBorderPx !== undefined ? Math.max(0, Math.round(Number(patch.trimBorderPx) || 0)) : existing.trimBorderPx
  const slices = Array.isArray(patch.slices) ? patch.slices : existing.slices
  d.prepare(
    `UPDATE grid_jobs
     SET x_splits = ?, y_splits = ?, outer_trim = ?, trim_border_px = ?, slices = ?, updated_at = ?
     WHERE project_id = ? AND id = ?`,
  ).run(
    JSON.stringify(xSplits),
    JSON.stringify(ySplits),
    outerTrim ? JSON.stringify(outerTrim) : '',
    trimBorderPx,
    JSON.stringify(slices),
    now,
    pid,
    existing.id,
  )
  return getGridJob(root, pid, existing.id)
}

// ---------------------------------------------------------------- 音乐与音效工坊音轨库

const VALID_AUDIO_CATEGORIES = new Set(['bgm', 'song', 'ambience', 'sfx'])

function safeAudioJsonParse(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function normAudioCategory(raw) {
  const s = String(raw || '').trim().toLowerCase()
  return VALID_AUDIO_CATEGORIES.has(s) ? s : 'bgm'
}

function normEpisodeBgms(raw) {
  const arr = Array.isArray(raw) ? raw : safeAudioJsonParse(raw, [])
  if (!Array.isArray(arr)) return []
  const seen = new Set()
  const out = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const ep = Math.max(1, Math.round(Number(item.episodeNo ?? item.episode ?? 0)))
    if (!Number.isFinite(ep) || ep < 1 || seen.has(ep)) continue
    seen.add(ep)
    const vol = Number(item.volume)
    out.push({
      episodeNo: ep,
      volume: Number.isFinite(vol) ? Math.min(1, Math.max(0, Math.round(vol * 100) / 100)) : 0.3,
    })
  }
  return out
}

function normBoundShots(raw) {
  const arr = Array.isArray(raw) ? raw : safeAudioJsonParse(raw, [])
  if (!Array.isArray(arr)) return []
  const seen = new Set()
  const out = []
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const sid = String(item.shotId || '').trim()
    if (!sid || seen.has(sid)) continue
    seen.add(sid)
    const vol = Number(item.volume)
    out.push({
      shotId: sid,
      ...(item.shotNo ? { shotNo: String(item.shotNo).trim() } : {}),
      volume: Number.isFinite(vol) ? Math.min(1, Math.max(0, Math.round(vol * 100) / 100)) : 0.7,
    })
  }
  return out
}

function formatAudioAssetRow(row) {
  if (!row) return null
  const meta = safeAudioJsonParse(row.meta, {})
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    category: normAudioCategory(row.category),
    title: String(row.title || '未命名音轨'),
    audioUrl: String(row.audio_url || ''),
    wavUrl: String(row.wav_url || ''),
    coverUrl: String(row.cover_url || ''),
    duration: Number(row.duration) || 0,
    bpm: Number(row.bpm) || 0,
    provider: String(row.provider || 'apimart'),
    model: String(row.model || ''),
    version: String(row.version || ''),
    clipId: String(row.clip_id || ''),
    taskId: String(row.task_id || ''),
    audioIndex: Number(row.audio_index) || 1,
    instrumental: Boolean(row.instrumental),
    prompt: String(row.prompt || ''),
    lyrics: String(row.lyrics || ''),
    seed: String(row.seed || ''),
    loopHint: Boolean(row.loop_hint),
    episodeBgms: normEpisodeBgms(row.episode_bgms),
    boundShots: normBoundShots(row.bound_shot_ids),
    meta: meta && typeof meta === 'object' ? meta : {},
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  }
}

export function buildEpisodeBgmMap(assets) {
  const map = {}
  for (const a of Array.isArray(assets) ? assets : []) {
    for (const b of a.episodeBgms || []) {
      map[String(b.episodeNo)] = {
        assetId: a.id,
        title: a.title,
        audioUrl: a.audioUrl,
        category: a.category,
        duration: a.duration,
        volume: b.volume,
      }
    }
  }
  return map
}

export function listProjectAudioAssets(root, projectId, opts = {}) {
  const pid = safeProjectName(projectId)
  const d = open(root)
  const cat = String(opts?.category || '').trim().toLowerCase()
  const rows =
    cat && VALID_AUDIO_CATEGORIES.has(cat)
      ? d
          .prepare(
            'SELECT * FROM project_audio_assets WHERE project_id = ? AND category = ? ORDER BY created_at DESC, rowid DESC',
          )
          .all(pid, cat)
      : d
          .prepare(
            'SELECT * FROM project_audio_assets WHERE project_id = ? ORDER BY created_at DESC, rowid DESC',
          )
          .all(pid)
  return rows.map(formatAudioAssetRow).filter(Boolean)
}

export function getProjectAudioAsset(root, projectId, assetId) {
  const pid = safeProjectName(projectId)
  const id = String(assetId || '').trim()
  if (!id) return null
  const d = open(root)
  const row = d
    .prepare('SELECT * FROM project_audio_assets WHERE project_id = ? AND id = ?')
    .get(pid, id)
  return formatAudioAssetRow(row)
}

export function createProjectAudioAsset(root, projectId, input = {}) {
  const pid = safeProjectName(projectId)
  const audioUrl = String(input.audioUrl ?? input.audio_url ?? input.url ?? '').trim()
  if (!audioUrl) throw new Error('音轨缺少 audioUrl')
  const d = open(root)
  const id = String(input.id || '').trim() || `aud_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
  const category = normAudioCategory(input.category)
  const title = String(input.title || '').trim().slice(0, 120) || '未命名音轨'
  const wavUrl = String(input.wavUrl ?? input.wav_url ?? '').trim()
  const coverUrl = String(input.coverUrl ?? input.cover_url ?? '').trim()
  const duration = Number.isFinite(Number(input.duration)) ? Math.max(0, Math.round(Number(input.duration) * 100) / 100) : 0
  const bpm = Number.isFinite(Number(input.bpm)) && Number(input.bpm) > 0 ? Math.round(Number(input.bpm)) : 0
  const provider = String(input.provider || 'apimart').trim()
  const model = String(input.model || '').trim()
  const version = String(input.version || '').trim()
  const clipId = String(input.clipId ?? input.clip_id ?? '').trim()
  const taskId = String(input.taskId ?? input.task_id ?? '').trim()
  const audioIndex = Math.max(1, Math.round(Number(input.audioIndex ?? input.audio_index ?? 1) || 1))
  const instrumental = input.instrumental === false ? 0 : 1
  const prompt = String(input.prompt || '').trim()
  const lyrics = String(input.lyrics || '').trim()
  const seed = String(input.seed ?? '').trim()
  const loopHint = input.loopHint ? 1 : 0
  const episodeBgms = normEpisodeBgms(input.episodeBgms ?? [])
  const boundShots = normBoundShots(input.boundShots ?? [])
  const meta = input.meta && typeof input.meta === 'object' ? input.meta : {}
  const now = new Date().toISOString()

  d.prepare(
    `INSERT INTO project_audio_assets
      (id, project_id, category, title, audio_url, wav_url, cover_url, duration, bpm, provider, model, version,
       clip_id, task_id, audio_index, instrumental, prompt, lyrics, seed, loop_hint,
       episode_bgms, bound_shot_ids, meta, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    pid,
    category,
    title,
    audioUrl,
    wavUrl,
    coverUrl,
    duration,
    bpm,
    provider,
    model,
    version,
    clipId,
    taskId,
    audioIndex,
    instrumental,
    prompt,
    lyrics,
    seed,
    loopHint,
    JSON.stringify(episodeBgms),
    JSON.stringify(boundShots),
    JSON.stringify(meta),
    now,
    now,
  )
  return getProjectAudioAsset(root, pid, id)
}

export function deleteProjectAudioAsset(root, projectId, assetId) {
  const pid = safeProjectName(projectId)
  const id = String(assetId || '').trim()
  if (!id) return false
  const existing = getProjectAudioAsset(root, pid, id)
  if (!existing) return false
  const d = open(root)
  // 同步清理已绑定分镜的 sfx_tracks 中对该音轨的引用
  for (const bound of existing.boundShots || []) {
    try {
      syncShotSfxTrack(d, pid, bound.shotId, existing, { detach: true })
    } catch {
      /* 分镜可能已被删除，忽略 */
    }
  }
  const r = d.prepare('DELETE FROM project_audio_assets WHERE project_id = ? AND id = ?').run(pid, id)
  return Number(r?.changes || 0) > 0
}

function syncShotSfxTrack(db, projectName, shotId, asset, { volume = 0.7, detach = false } = {}) {
  const sid = String(shotId || '').trim()
  if (!sid) return false
  const projRow = db.prepare('SELECT id FROM projects WHERE name = ?').get(projectName)
  if (!projRow) return false
  const numericPid = projRow.id
  const row =
    db.prepare('SELECT shot_id, extra FROM shots WHERE project_id = ? AND shot_id = ?').get(numericPid, sid) ||
    db.prepare('SELECT shot_id, extra FROM shots WHERE project_id = ? AND no = ?').get(numericPid, sid)
  if (!row) return false
  const extra = safeAudioJsonParse(row.extra, {})
  const list = Array.isArray(extra.sfx_tracks) ? [...extra.sfx_tracks] : []
  const filtered = list.filter((t) => t && t.assetId !== asset.id)
  if (!detach) {
    filtered.push({
      assetId: asset.id,
      title: asset.title,
      url: asset.audioUrl,
      category: asset.category,
      duration: asset.duration || 0,
      volume: Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Number(volume))) : 0.7,
      loop: Boolean(asset.loopHint),
      boundAt: new Date().toISOString(),
    })
  }
  extra.sfx_tracks = filtered
  db.prepare('UPDATE shots SET extra = ? WHERE project_id = ? AND shot_id = ?').run(
    JSON.stringify(extra),
    numericPid,
    row.shot_id,
  )
  return true
}

export function setEpisodeBgmAudioAsset(root, projectId, assetId, { episodeNo = 1, volume = 0.3, clear = false } = {}) {
  const pid = safeProjectName(projectId)
  const id = String(assetId || '').trim()
  const ep = Math.max(1, Math.round(Number(episodeNo) || 1))
  const vol = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Math.round(Number(volume) * 100) / 100)) : 0.3
  const d = open(root)
  const target = getProjectAudioAsset(root, pid, id)
  if (!target) return null
  const now = new Date().toISOString()

  const all = listProjectAudioAssets(root, pid)
  d.exec('BEGIN IMMEDIATE')
  try {
    const upd = d.prepare(
      'UPDATE project_audio_assets SET episode_bgms = ?, updated_at = ? WHERE project_id = ? AND id = ?',
    )
    for (const a of all) {
      const rest = (a.episodeBgms || []).filter((b) => b.episodeNo !== ep)
      if (a.id === id) {
        const next = clear ? rest : [...rest, { episodeNo: ep, volume: vol }]
        upd.run(JSON.stringify(next), now, pid, a.id)
      } else if (rest.length !== (a.episodeBgms || []).length) {
        upd.run(JSON.stringify(rest), now, pid, a.id)
      }
    }
    d.exec('COMMIT')
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
  const assets = listProjectAudioAssets(root, pid)
  return {
    asset: assets.find((a) => a.id === id) || null,
    assets,
    episodeBgmMap: buildEpisodeBgmMap(assets),
  }
}

export function bindAudioAssetToShot(
  root,
  projectId,
  assetId,
  { shotId = '', shotNo = '', volume, detach = false } = {},
) {
  const pid = safeProjectName(projectId)
  const id = String(assetId || '').trim()
  const sid = String(shotId || '').trim()
  if (!sid) throw new Error('缺少 shotId')
  const d = open(root)
  const target = getProjectAudioAsset(root, pid, id)
  if (!target) return null
  const defaultVol = target.category === 'bgm' ? 0.3 : target.category === 'ambience' ? 0.5 : 0.7
  const vol = Number.isFinite(Number(volume)) ? Math.min(1, Math.max(0, Math.round(Number(volume) * 100) / 100)) : defaultVol
  const rest = (target.boundShots || []).filter((b) => b.shotId !== sid)
  const next = detach
    ? rest
    : [...rest, { shotId: sid, ...(shotNo ? { shotNo: String(shotNo).trim() } : {}), volume: vol }]
  const now = new Date().toISOString()

  d.exec('BEGIN IMMEDIATE')
  try {
    d.prepare(
      'UPDATE project_audio_assets SET bound_shot_ids = ?, updated_at = ? WHERE project_id = ? AND id = ?',
    ).run(JSON.stringify(next), now, pid, id)
    syncShotSfxTrack(d, pid, sid, target, { volume: vol, detach })
    d.exec('COMMIT')
  } catch (e) {
    try {
      d.exec('ROLLBACK')
    } catch {
      /* ignore */
    }
    throw e
  }
  const assets = listProjectAudioAssets(root, pid)
  return {
    asset: assets.find((a) => a.id === id) || null,
    assets,
    episodeBgmMap: buildEpisodeBgmMap(assets),
  }
}
