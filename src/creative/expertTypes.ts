/** 创意 Bot / 专家定义（与 /api/experts 一致，向后兼容存量自定义专家） */
export type CreativeExpert = {
  id: string
  name: string
  description: string
  /** 卡片头像 URL；内置无此项时由服务端按 experts/<id>/icon.* 解析 */
  iconUrl?: string
  /** 图标无障碍 / 语义说明（图像描述） */
  imageDescription?: string
  soul: string
  skillIds: string[]
  toolIds: string[]
  /** 专属模型 id（留空则沿用当前默认模型） */
  modelId?: string
  /** 默认知识库 id（选中 Bot 时自动同步到当前会话） */
  defaultKbId?: string
  /** 归属自定义 MCP Server id 列表 */
  mcpServerIds?: string[]
  /** 派生自的内置模板 id（仅记录来源） */
  templateId?: string
  /** 允许通过 delegate_to_bot 调度的子 Bot id 列表（留空或含 * 表示不限） */
  canDelegateTo?: string[]
  source: 'builtin' | 'custom'
}

/** Bot 语义别名，与 CreativeExpert 完全等价 */
export type CreativeBot = CreativeExpert

export const EXPERT_NONE = ''

/** skillIds 里的通配项：表示「全部已安装技能」都可读 */
export const EXPERT_SKILL_WILDCARD = '*'

export function expertHasAllSkills(skillIds: string[] | undefined): boolean {
  return Array.isArray(skillIds) && skillIds.includes(EXPERT_SKILL_WILDCARD)
}
