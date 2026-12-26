/**
 * 内置专家技能引用防回归验收脚本。
 *
 * 覆盖：
 * 1. 仓库真实技能清单（skills/ + 插件技能目录）完整可读、0 错误；
 * 2. 全部内置专家（experts/<id>/manifest.json 与 listBuiltinExperts()）引用的每个 skillId
 *    在当前真实技能清单中 100% 存在（0 悬空死链），且 resolveExpertSkillAllowlist 覆盖全部绑定技能；
 * 3. 全部内置专家 soul.md 文本不含已删旧技能死链，且对齐最新 skills/；
 * 4. 存量无效技能引用幂等清理（reconcileStoredExpertSkillRefs + migrateLegacyCustomExperts）：
 *    - 精准清理已删除旧技能与不存在技能；
 *    - 完整保留自定义 Bot 本体与用户手工勾选的有效技能（含 `*` 与已安装技能）；
 *    - 清理内置专家过期本地覆盖（保留 skills/ 软链目录）；
 *    - 重复执行严格幂等（第二次 changed=false 且不改写磁盘）；
 *    - syncExpertSkillRoot 自动剔除已删除旧技能的残留软链。
 *
 * 跑法：node verify-expert-skills.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = process.cwd()
const tmpState = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-expert-skills-state-'))
const tmpProjects = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-expert-skills-proj-'))
process.env.SB_STATE_ROOT = tmpState
process.env.SB_PROJECTS_DIR = tmpProjects

const { dbPath, setSetting } = await import('./server/db.mjs')
const {
  listAvailableSkillIds,
  listSkillFiles,
  skillsDir,
  installedSkillsDir,
  blenderPluginSkillsDir,
} = await import('./server/skills.mjs')
const {
  DEPRECATED_BUILTIN_SKILL_IDS,
  listBuiltinExperts,
  listAllExperts,
  getExpert,
  saveCustomExperts,
  reconcileStoredExpertSkillRefs,
} = await import('./server/experts.mjs')
const {
  resolveExpertSkillAllowlist,
  syncExpertSkillRoot,
  writeExpertsPatch,
} = await import('./server/dsh-experts.mjs')

dbPath(tmpProjects)

let passed = 0
let failed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`✅ ${name}`)
  } catch (e) {
    failed += 1
    console.error(`❌ ${name}\n   ${e?.message || e}`)
  }
}

try {
  // 1. 盘点仓库当前最新真实技能清单
  const repoSkillsRoot = skillsDir(ROOT)
  const repoBuiltinSkillDirs = fs
    .readdirSync(repoSkillsRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(repoSkillsRoot, d.name, 'SKILL.md')))
    .map((d) => d.name)
    .sort()

  const pluginRoot = blenderPluginSkillsDir(ROOT)
  const pluginSkillDirs = pluginRoot
    ? fs
        .readdirSync(pluginRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory() && fs.existsSync(path.join(pluginRoot, d.name, 'SKILL.md')))
        .map((d) => d.name)
        .sort()
    : []

  const availableIds = listAvailableSkillIds(ROOT)
  const availableSet = new Set(availableIds)

  check('skills/ 真实技能清单非空且全部被 listSkillFiles 0 错误加载', () => {
    assert.ok(repoBuiltinSkillDirs.length >= 10, `skills/ 技能数量异常：${repoBuiltinSkillDirs.join(', ')}`)
    const lf = listSkillFiles(ROOT)
    assert.deepEqual(lf.errors, [], `listSkillFiles 存在读取错误：${JSON.stringify(lf.errors)}`)
    const loadedIds = new Set(lf.skills.map((s) => s.id))
    for (const id of repoBuiltinSkillDirs) {
      assert.ok(loadedIds.has(id), `skills/${id} 未进入 listSkillFiles`)
      assert.ok(availableSet.has(id), `skills/${id} 未进入 listAvailableSkillIds`)
    }
    for (const id of pluginSkillDirs) {
      assert.ok(loadedIds.has(id), `插件技能 ${id} 未进入 listSkillFiles`)
      assert.ok(availableSet.has(id), `插件技能 ${id} 未进入 listAvailableSkillIds`)
    }
  })

  // 2. 遍历全部内置专家（manifest.json 原文 + listBuiltinExperts），断言 0 悬空死链
  const rawExpertsDir = path.join(ROOT, 'experts')
  const rawManifests = fs
    .readdirSync(rawExpertsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(rawExpertsDir, d.name, 'manifest.json')))
    .map((d) => {
      const dir = path.join(rawExpertsDir, d.name)
      return {
        id: d.name,
        manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')),
        soul: fs.readFileSync(path.join(dir, 'soul.md'), 'utf8'),
      }
    })

  check('全部内置专家 manifest.json 与 listBuiltinExperts() 0 悬空技能死链', () => {
    assert.ok(rawManifests.length >= 2, '内置专家数应 >= 2')
    const runtimeBuiltins = listBuiltinExperts(ROOT)
    assert.equal(runtimeBuiltins.length, rawManifests.length, '内置专家加载数量不匹配')

    for (const raw of rawManifests) {
      const skillIds = Array.isArray(raw.manifest.skillIds) ? raw.manifest.skillIds.map(String) : []
      assert.ok(skillIds.length > 0, `内置专家 ${raw.id} 未声明任何 skillIds`)
      for (const sid of skillIds) {
        if (sid === '*') continue
        assert.ok(
          availableSet.has(sid),
          `内置专家「${raw.id}」manifest.json 引用了不存在的技能「${sid}」（真实技能：${availableIds.join(', ')}）`,
        )
        assert.ok(
          !DEPRECATED_BUILTIN_SKILL_IDS.has(sid),
          `内置专家「${raw.id}」引用了已废弃旧技能「${sid}」`,
        )
      }
    }

    for (const expert of runtimeBuiltins) {
      const allow = resolveExpertSkillAllowlist(expert.id, ROOT)
      assert.ok(allow.ids.length > 0, `内置专家「${expert.id}」运行期可用技能白名单为空`)
      for (const sid of expert.skillIds) {
        if (sid === '*') continue
        assert.ok(availableSet.has(sid), `listBuiltinExperts 返回了悬空技能：${expert.id} -> ${sid}`)
        assert.ok(allow.ids.includes(sid), `resolveExpertSkillAllowlist 漏掉了 ${expert.id} 的绑定技能：${sid}`)
      }
    }
  })

  check('expert-blender 已对齐全部三维/Blender/白模新技能且具备 read_skill_file', () => {
    const blender = listBuiltinExperts(ROOT).find((e) => e.id === 'expert-blender')
    assert.ok(blender, '缺少内置专家 expert-blender')
    for (const expected of [
      'scenario-blender-blockout',
      'scenario-blender-previs-storyboard',
      'whitebox-to-video-pipeline',
      'sculta',
    ]) {
      assert.ok(blender.skillIds.includes(expected), `expert-blender 缺少新技能绑定：${expected}`)
    }
    if (pluginSkillDirs.includes('blender-modeling')) {
      assert.ok(blender.skillIds.includes('blender-modeling'), 'expert-blender 应保留 blender-modeling')
    }
    assert.ok(blender.toolIds.includes('read_skill_file'), 'expert-blender 应包含 read_skill_file 以读取 references/')
  })

  check('全部内置专家 soul.md 不含已删除旧技能死链并引用真实新技能', () => {
    const deadSoulPatterns = [
      /\bshort-drama(?:-[a-z-]+)?\b/i,
      /\bbyted-sol-seedance-prompt\b/i,
      /\bseedance-prompt-render\b/i,
      /按\s*(?:script|shotlist|joins)\s*相关技能/,
    ]
    for (const raw of rawManifests) {
      for (const re of deadSoulPatterns) {
        assert.doesNotMatch(raw.soul, re, `内置专家「${raw.id}」soul.md 残留旧技能死链：${re}`)
      }
    }
    const omni = rawManifests.find((m) => m.id === 'expert-omni')
    assert.ok(omni, '缺少 expert-omni')
    for (const id of [
      'addictive-story-hooks',
      'hell-grind-ai-cinema-suite',
      'shot-by-shot-visualization',
      'whitebox-to-video-pipeline',
      'scenario-blender-blockout',
      'scenario-blender-previs-storyboard',
      'sculta',
      'manim-video',
      'video-superres-realesrgan',
      'orchestration',
    ]) {
      assert.ok(omni.soul.includes(id), `expert-omni soul.md 未提及最新内置技能：${id}`)
    }

    const blender = rawManifests.find((m) => m.id === 'expert-blender')
    assert.ok(blender, '缺少 expert-blender')
    for (const id of [
      'blender-modeling',
      'scenario-blender-blockout',
      'scenario-blender-previs-storyboard',
      'whitebox-to-video-pipeline',
      'sculta',
    ]) {
      assert.ok(blender.soul.includes(id), `expert-blender soul.md 未提及绑定技能：${id}`)
    }
  })

  // 3. 存量无效技能引用幂等清理（不破坏自定义 Bot 与有效技能）
  check('存量自定义 Bot 清理死链、保留有效技能与已安装技能，且严格幂等', () => {
    // 准备一个真实存在的「用户已安装技能」
    const userSkillDir = path.join(installedSkillsDir(ROOT), 'my-user-custom-skill')
    fs.mkdirSync(userSkillDir, { recursive: true })
    fs.writeFileSync(
      path.join(userSkillDir, 'SKILL.md'),
      '---\nname: my-user-custom-skill\ndescription: 用户自定义技能\n---\n# 自定义\n',
      'utf8',
    )

    // 写入 3 个存量自定义 Bot
    saveCustomExperts([
      {
        id: 'legacy-mixed-bot',
        name: '存量混合编剧 Bot',
        description: '测试死链清理与有效技能保留',
        soul: '我是用户手工定制的编剧 Bot。',
        skillIds: [
          'short-drama',
          'byted-sol-seedance-prompt',
          'addictive-story-hooks',
          'short-drama-video-prompts',
          'my-user-custom-skill',
          'ghost-deleted-custom-skill',
        ],
        toolIds: ['read_shots', 'read_skill'],
      },
      {
        id: 'legacy-wildcard-bot',
        name: '存量通配 Bot',
        soul: '我是通配自定义 Bot。',
        skillIds: ['*', 'short-drama-write'],
        toolIds: ['read_source'],
      },
      {
        id: 'clean-custom-bot',
        name: '纯净自定义 Bot',
        soul: '只勾了有效技能。',
        skillIds: ['manim-video', 'orchestration'],
        toolIds: ['read_skill'],
      },
    ])

    // 模拟状态目录误留了内置专家的过期 manifest.json/soul.md，同时存在 skills/ 软链目录
    const staleBuiltinDir = path.join(tmpState, 'dsh', 'experts', 'expert-blender')
    const staleBuiltinSkillsDir = path.join(staleBuiltinDir, 'skills')
    fs.mkdirSync(staleBuiltinSkillsDir, { recursive: true })
    fs.writeFileSync(
      path.join(staleBuiltinDir, 'manifest.json'),
      JSON.stringify({ id: 'expert-blender', name: '旧版 Blender', skillIds: ['short-drama'] }),
      'utf8',
    )
    fs.writeFileSync(path.join(staleBuiltinDir, 'soul.md'), '旧 soul', 'utf8')
    fs.writeFileSync(path.join(staleBuiltinSkillsDir, '.keep'), 'ok', 'utf8')

    // 首次对账（严格模式：清理所有不存在技能）
    const first = reconcileStoredExpertSkillRefs({ appRoot: ROOT, removeAllMissing: true })
    assert.equal(first.changed, true, '首次对账应报告发生变更')
    assert.deepEqual(first.cleanedBuiltins, ['expert-blender'], '应清理内置专家过期覆盖')
    assert.ok(!fs.existsSync(path.join(staleBuiltinDir, 'manifest.json')), '过期内置 manifest.json 应被移除')
    assert.ok(!fs.existsSync(path.join(staleBuiltinDir, 'soul.md')), '过期内置 soul.md 应被移除')
    assert.ok(fs.existsSync(path.join(staleBuiltinSkillsDir, '.keep')), '不得误删内置专家 skills/ 软链目录')

    const mixed = getExpert('legacy-mixed-bot')
    assert.equal(mixed.name, '存量混合编剧 Bot', '自定义 Bot 名称不得被破坏')
    assert.equal(mixed.soul, '我是用户手工定制的编剧 Bot。', '自定义 Bot SOUL 不得被破坏')
    assert.deepEqual(mixed.toolIds, ['read_shots', 'read_skill'], '自定义 Bot toolIds 不得被破坏')
    assert.deepEqual(
      mixed.skillIds,
      ['addictive-story-hooks', 'my-user-custom-skill'],
      `应精准移除死链并保留有效内置技能与用户安装技能，实际：${JSON.stringify(mixed.skillIds)}`,
    )

    const wild = getExpert('legacy-wildcard-bot')
    assert.deepEqual(wild.skillIds, ['*'], '通配 * 应保留，冗余死链应移除')

    const clean = getExpert('clean-custom-bot')
    assert.deepEqual(clean.skillIds, ['manim-video', 'orchestration'], '纯净自定义 Bot 应原样保留')

    // 第二次对账：严格幂等，零变更、零写盘
    const cleanManifestFile = path.join(tmpState, 'dsh', 'experts', 'legacy-mixed-bot', 'manifest.json')
    const mtimeBefore = fs.statSync(cleanManifestFile).mtimeMs
    const second = reconcileStoredExpertSkillRefs({ appRoot: ROOT, removeAllMissing: true })
    assert.equal(second.changed, false, `第二次对账必须幂等无变更，实际：${JSON.stringify(second)}`)
    assert.deepEqual(second.cleanedBuiltins, [])
    assert.deepEqual(second.updatedExperts, [])
    assert.equal(fs.statSync(cleanManifestFile).mtimeMs, mtimeBefore, '幂等二次对账不得重写文件')
  })

  check('旧设置库 creativeExperts 搬迁时自动清理已删旧技能并保留有效技能', () => {
    setSetting('creativeExpertsMigrated', false)
    setSetting('creativeExperts', [
      {
        id: 'legacy-sqlite-bot',
        name: '旧库编剧',
        description: '来自旧 settings.creativeExperts',
        soul: '旧库 soul',
        skillIds: ['short-drama', 'byted-sol-seedance-prompt', 'shot-by-shot-visualization'],
        toolIds: ['read_shots'],
      },
    ])
    const all = listAllExperts()
    const migrated = all.find((e) => e.id === 'legacy-sqlite-bot')
    assert.ok(migrated, '旧库自定义 Bot 应成功搬迁')
    assert.deepEqual(migrated.skillIds, ['shot-by-shot-visualization'], '搬迁时应清掉已删旧技能并保留有效技能')
  })

  check('syncExpertSkillRoot 与 writeExpertsPatch 自动清理残留死链软链并同步全部有效技能', () => {
    const dshHome = path.join(tmpState, 'dsh-patch-test')
    const blenderSkillsRoot = path.join(dshHome, 'experts', 'expert-blender', 'skills')
    fs.mkdirSync(path.join(blenderSkillsRoot, 'short-drama'), { recursive: true })
    fs.mkdirSync(path.join(blenderSkillsRoot, 'byted-sol-seedance-prompt'), { recursive: true })

    const blender = listBuiltinExperts(ROOT).find((e) => e.id === 'expert-blender')
    const synced = syncExpertSkillRoot({ dshHome, expert: blender, root: ROOT })
    const entries = fs.readdirSync(synced.dir).sort()
    assert.ok(!entries.includes('short-drama'), '残留 short-drama 软链应被清理')
    assert.ok(!entries.includes('byted-sol-seedance-prompt'), '残留 byted-sol-seedance-prompt 软链应被清理')
    assert.deepEqual(entries, [...blender.skillIds].sort(), '专家技能根应与最新 skillIds 完全一致')

    const patchRes = writeExpertsPatch({
      dshHome,
      root: ROOT,
      registeredNames: ['read_shots', 'read_skill', 'read_skill_text', 'read_skill_file', 'list_installed_skills', 'list_experts'],
    })
    const compiledBlender = patchRes.compiled.find((r) => r.id === 'expert-blender')
    assert.ok(compiledBlender, 'compiled 中应含 expert-blender')
    assert.equal(compiledBlender.skills, blender.skillIds.length, '编译出的 expert-blender 技能计数应与最新绑定一致')
  })

  console.log(`\n=== verify-expert-skills.mjs 结果：${passed} 通过，${failed} 失败 ===`)
} finally {
  fs.rmSync(tmpState, { recursive: true, force: true })
  fs.rmSync(tmpProjects, { recursive: true, force: true })
}

process.exit(failed ? 1 : 0)
