import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { REMOTE_MODEL_ROUTES } from './server/remote-billing.mjs'

const root = path.dirname(fileURLToPath(import.meta.url))

// 1. 验证桌面端远程计费中转路由包含 /api/skills/compose-prompt
assert.ok(
  REMOTE_MODEL_ROUTES.includes('/api/skills/compose-prompt'),
  'REMOTE_MODEL_ROUTES 必须包含 /api/skills/compose-prompt',
)

// 2. 验证服务端路由与统一 billing guard 接入
const appTs = fs.readFileSync(path.join(root, 'server/app.ts'), 'utf8')
const composeStart = appTs.indexOf("if (url === '/api/skills/compose-prompt')")
assert.ok(composeStart > 0, 'server/app.ts 缺少 /api/skills/compose-prompt 路由')
const composeEnd = appTs.indexOf("if (url === '/api/skills' || url.startsWith('/api/skills/'))", composeStart)
assert.ok(composeEnd > composeStart, '/api/skills/compose-prompt 必须位于 /api/skills/ 通配路由之前')
const composeBlock = appTs.slice(composeStart, composeEnd)
assert.ok(composeBlock.includes('guardApimartText('), '/api/skills/compose-prompt 必须接入 guardApimartText 预扣')
assert.ok(composeBlock.includes('finalizeApimartText('), '/api/skills/compose-prompt 必须接入 finalizeApimartText 实扣')
assert.ok(composeBlock.includes('releaseApimartHold('), '/api/skills/compose-prompt 异常或 mock 时必须释放 hold')
assert.ok(composeBlock.includes('pickTextModelByRequest('), '/api/skills/compose-prompt 必须调用默认文本模型')
assert.ok(composeBlock.includes('readSkillSubFile('), '/api/skills/compose-prompt 应支持读取技能 references 参考规范')

// 3. 验证 SkillSelect 推荐排序与零硬编码色值
const skillSelectTsx = fs.readFileSync(path.join(root, 'src/SkillSelect.tsx'), 'utf8')
assert.ok(
  skillSelectTsx.includes("character: ['character-refs', 'hell-grind-ai-cinema-suite', 'short-drama-assets']"),
  'character 推荐技能置顶顺序不符合要求',
)
assert.ok(
  skillSelectTsx.includes("scene: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite']"),
  'scene 推荐技能置顶顺序不符合要求',
)
assert.ok(
  skillSelectTsx.includes("prop: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite']"),
  'prop 推荐技能置顶顺序不符合要求',
)
assert.ok(skillSelectTsx.includes('不使用技能（原文直出）'), 'SkillSelect 必须提供「不使用技能（原文直出）」选项')

const skillSelectCss = fs.readFileSync(path.join(root, 'src/skillSelect.css'), 'utf8')
assert.ok(
  !/(#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\()/i.test(skillSelectCss),
  'src/skillSelect.css 存在硬编码色值，必须 100% 使用语义 Token',
)

// 4. 验证推荐排序纯函数行为（与 src/SkillSelect.tsx 同构逻辑校验）
const RECOMMENDED = {
  character: ['character-refs', 'hell-grind-ai-cinema-suite', 'short-drama-assets'],
  scene: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite'],
  prop: ['novel-art', 'short-drama-assets', 'hell-grind-ai-cinema-suite'],
}
function sortSkillsForKind(ids, kind) {
  const rec = RECOMMENDED[kind]
  const rank = new Map(rec.map((id, i) => [id, i]))
  return [...ids].sort((a, b) => {
    const ra = rank.has(a) ? rank.get(a) : Infinity
    const rb = rank.has(b) ? rank.get(b) : Infinity
    if (ra !== rb) return ra - rb
    return a.localeCompare(b)
  })
}

const sampleIds = [
  'zeta-skill',
  'short-drama-assets',
  'alpha-skill',
  'hell-grind-ai-cinema-suite',
  'novel-art',
  'character-refs',
]
assert.deepEqual(sortSkillsForKind(sampleIds, 'character').slice(0, 3), [
  'character-refs',
  'hell-grind-ai-cinema-suite',
  'short-drama-assets',
])
assert.deepEqual(sortSkillsForKind(sampleIds, 'scene').slice(0, 3), [
  'novel-art',
  'short-drama-assets',
  'hell-grind-ai-cinema-suite',
])
assert.deepEqual(sortSkillsForKind(sampleIds, 'prop').slice(0, 3), [
  'novel-art',
  'short-drama-assets',
  'hell-grind-ai-cinema-suite',
])

// 5. 验证 CharacterCard 与 AssetBoard 接入与解除写死后缀
const charCard = fs.readFileSync(path.join(root, 'src/CharacterCard.tsx'), 'utf8')
assert.ok(!charCard.includes('TURNAROUND_SUFFIX'), 'CharacterCard.tsx 不应再强绑 TURNAROUND_SUFFIX')
assert.ok(charCard.includes('composeSkillPrompt'), 'CharacterCard.tsx 必须接入 composeSkillPrompt')
assert.ok(charCard.includes('仅按技能润色'), 'CharacterCard.tsx 必须提供「✨ 仅按技能润色」按钮')

const assetBoard = fs.readFileSync(path.join(root, 'src/AssetBoard.tsx'), 'utf8')
assert.ok(assetBoard.includes('<SkillSelect'), 'AssetBoard.tsx 必须挂载 SkillSelect')
assert.ok(assetBoard.includes('composeSkillPrompt'), 'AssetBoard.tsx 必须接入 composeSkillPrompt')
assert.ok(assetBoard.includes('仅按技能润色'), 'AssetBoard.tsx 必须提供「✨ 仅按技能润色」按钮')
assert.ok(!assetBoard.includes('buildDesignPrompt('), 'AssetBoard.tsx 不应再在生成主图时强绑 buildDesignPrompt 旧静态后缀')

console.log('verify-skill-compose: all assertions passed')
