/**
 * 回归验证：中文/Unicode 项目名放行、路径穿越与非法字符严格拦截、
 * 以及中文项目单删/批量删除对 SQLite 记录与磁盘媒体目录的安全清理。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProject, openDatabase, safeProjectName as dbSafeProjectName } from './server/db.mjs'
import { safeProjectName as dataSafeProjectName } from './server/data.mjs'
import {
  DELETED_DIR,
  deleteProject,
  deleteProjects,
  previewProjectDelete,
  previewProjectDeletes,
} from './server/project-lifecycle.mjs'

const VALID_NAMES = [
  '赛博猫咖大劫案',
  '赛博猫咖 大劫案-v1_2',
  'project_01-test',
  '日本語プロジェクト',
  'demo.v2',
]

const INVALID_NAMES = [
  '',
  '   ',
  '.',
  '..',
  '...',
  '../etc',
  '..\\windows',
  'a..b',
  'a/b',
  'a\\b',
  'bad\x00name',
  'bad\nname',
  'bad\tname',
  'bad\x7fname',
  'a'.repeat(101),
  '猫'.repeat(67), // 201 UTF-8 bytes > 200
]

for (const fn of [dbSafeProjectName, dataSafeProjectName]) {
  for (const okName of VALID_NAMES) {
    assert.equal(fn(okName), okName, `应放行合法项目名：${okName}`)
  }
  for (const badName of INVALID_NAMES) {
    assert.throws(() => fn(badName), /项目名不合法/, `应拦截非法项目名：${JSON.stringify(badName)}`)
  }
}

// 端到端删除验证（临时目录，零副作用）
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cn-delete-'))
const tmpAppRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-cn-app-'))
try {
  const cn1 = '赛博猫咖大劫案'
  const cn2 = '星际猫咖 第二季-final_1'

  createProject(tmpRoot, cn1, { title: cn1 })
  createProject(tmpRoot, cn2, { title: cn2 })

  // 写入项目媒体文件
  const media1 = path.join(tmpRoot, cn1, 'assets', 'shot1.png')
  fs.mkdirSync(path.dirname(media1), { recursive: true })
  fs.writeFileSync(media1, Buffer.alloc(4096, 1))

  const media2 = path.join(tmpRoot, cn2, 'assets', 'shot2.png')
  fs.mkdirSync(path.dirname(media2), { recursive: true })
  fs.writeFileSync(media2, Buffer.alloc(2048, 2))

  // 1. 预览
  const prev1 = previewProjectDelete(tmpRoot, cn1)
  assert.equal(prev1.ok, true)
  assert.equal(prev1.exists, true)
  assert.ok(prev1.mediaBytes >= 4096, '应统计到中文项目媒体字节数')

  const prevBatch = previewProjectDeletes(tmpRoot, [cn1, '../escape'])
  assert.equal(prevBatch.items[0].ok, true)
  assert.equal(prevBatch.items[1].ok, false)
  assert.match(prevBatch.items[1].message, /项目名不合法/)

  // 2. 单删中文项目
  const res1 = deleteProject(tmpRoot, cn1, { appRoot: tmpAppRoot })
  assert.equal(res1.ok, true)
  assert.equal(res1.filesRemoved, true)
  assert.equal(fs.existsSync(path.join(tmpRoot, cn1)), false, '中文项目目录应被删除')
  assert.equal(fs.existsSync(path.join(tmpRoot, res1.snapshot)), true, '应生成删除快照')
  assert.ok(res1.snapshot.startsWith(DELETED_DIR + path.sep))

  // 3. 批量删中文项目
  const res2 = deleteProjects(tmpRoot, [cn2], { appRoot: tmpAppRoot })
  assert.equal(res2.ok, true)
  assert.deepEqual(res2.deleted, [cn2])
  assert.equal(fs.existsSync(path.join(tmpRoot, cn2)), false, '批量删除中文项目目录应被删除')

  // 4. 校验 SQLite 记录已清空
  const db = openDatabase(tmpRoot)
  try {
    const rows = db.prepare('SELECT name FROM projects').all()
    assert.equal(rows.length, 0, 'SQLite 中项目记录应全部清理')
  } finally {
    db.close()
  }

  // 5. 批量删包含路径穿越时必须直接拒绝
  assert.throws(() => deleteProjects(tmpRoot, [cn1, '../etc'], { appRoot: tmpAppRoot }), /项目名不合法/)

  console.log('verify-project-name-delete: ALL PASSED')
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
  fs.rmSync(tmpAppRoot, { recursive: true, force: true })
}
