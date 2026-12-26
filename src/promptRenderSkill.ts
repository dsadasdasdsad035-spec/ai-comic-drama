import { buildSkillPrompt } from './skills/render'
import { getSkill } from './skills/registry'
import type { Skill, SkillInputs, SkillSource } from './skills/types'
import { shortHash } from './hash'

/** 与 server/promptRender.mjs 及 skills/hell-grind-ai-cinema-suite（CINEDANCE V4）对齐的默认视频提示词技能 ID */
export const PROMPT_RENDER_SKILL_ID = 'hell-grind-ai-cinema-suite'
export const PROMPT_RENDER_REFINE_SKILL_ID = 'hell-grind-ai-cinema-suite'

/** 与旧常量兼容；运行时应优先用 getPromptRenderTemplateVersion() */
export const PROMPT_RENDER_TEMPLATE_VERSION_LEGACY = 'seedance-2.5-cn-9'

let cachedTemplateVersion = `${PROMPT_RENDER_SKILL_ID}@0#pending`

export function getPromptRenderTemplateVersion(): string {
  return cachedTemplateVersion
}

export function computePromptTemplateDigest(skill: Skill): string {
  return shortHash(`${skill.manifest.version}|${skill.source}|${skill.role || skill.text}|${skill.task}`)
}

export function formatPromptRenderTemplateVersion(skill: Skill): string {
  return `${PROMPT_RENDER_SKILL_ID}@${skill.manifest.version}#${computePromptTemplateDigest(skill).slice(0, 12)}`
}

export type ResolvedVideoPromptRenderPrompt = {
  system: string
  userPrompt: string
  templateVersion: string
  templateDigest: string
  source: SkillSource
  skillId: string
  role: string
  taskRendered: string
}

const RENDER_OUTPUT_FOOTER =
  '输出：先写完整中文正文，再在 ```json 围栏内给出 {"rendered_prompt":"与正文相同","warnings":[]}。'

/**
 * 从已安装技能（默认 hell-grind-ai-cinema-suite / CINEDANCE V4）解析单镜/转场共用的渲染 system + task。
 * bundle 以 JSON 附在 user 侧，避免改技能 task 占位符；兼容 Agent 包与旧工作台技能。
 */
export async function resolveVideoPromptRenderPrompt(
  inputs: SkillInputs = {},
  skillId = PROMPT_RENDER_SKILL_ID,
): Promise<ResolvedVideoPromptRenderPrompt> {
  const skill = await getSkill(skillId)
  const built = buildSkillPrompt(
    skill,
    inputs,
    'inline',
    Infinity,
    skill.profile === 'agent-pack' ? { systemMode: 'full-guidance' } : undefined,
  )
  const templateVersion = formatPromptRenderTemplateVersion(skill)
  if (skillId === PROMPT_RENDER_SKILL_ID) {
    cachedTemplateVersion = templateVersion
  }
  const userPrompt = built.task ? `${built.task}\n\n${RENDER_OUTPUT_FOOTER}` : RENDER_OUTPUT_FOOTER
  return {
    system: built.system,
    userPrompt,
    templateVersion,
    templateDigest: computePromptTemplateDigest(skill),
    source: skill.source,
    skillId: skill.id,
    role: skill.role || built.system,
    taskRendered: built.task,
  }
}

/** 应用启动或设置保存技能后调用，刷新同步 stale 判定用的版本号 */
export async function refreshPromptRenderTemplateVersion(): Promise<string> {
  const r = await resolveVideoPromptRenderPrompt({})
  return r.templateVersion
}
