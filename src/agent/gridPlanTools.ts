import { z } from 'zod'
import {
  createGridPromptPlan,
  listGridPromptPlans,
  updateGridPromptPlan,
  type GridAspect,
  type GridLayout,
  type GridPlanSource,
} from '../api'
import { defineTool, type ToolDef } from './tool'

/**
 * 项目级「多宫格提示词方案库」内置工具（创意会话 & Bots 共用）。
 *
 * 职责边界：
 * - 知识库只存给人看的原始剧本与设定集；
 * - 创意会话 / Bots 读剧本并打磨 4/6/9 格分镜提示词后，经本组工具读写项目方案库；
 * - 写入/更新不产生生图费用，也不会误覆盖画布上已做好的分镜节点。
 */

const LayoutEnum = z.enum(['2x2', '2x3', '3x3'])
const AspectEnum = z.enum(['16:9', '9:16'])
const SourceEnum = z.enum(['creative', 'bots', 'manual'])

const CellSchema = z.object({
  index: z.number().int().min(1).max(9).describe('格号（1 起步，2x2 为 1-4，2x3 为 1-6，3x3 为 1-9）'),
  shotSize: z.string().optional().describe('景别，如 远景 / 全景 / 中景 / 近景 / 特写'),
  prompt: z.string().min(1).describe('该格的分镜画面提示词'),
  dialogue: z.string().optional().describe('可选：台词备注（不会画到画面上，用于情绪衔接）'),
})

const PartialCellSchema = z.object({
  index: z.number().int().min(1).max(9).describe('要修改的格号（1 起步）'),
  shotSize: z.string().optional().describe('景别'),
  prompt: z.string().optional().describe('更新后的画面提示词'),
  dialogue: z.string().optional().describe('更新后的台词备注'),
})

type GridPlanToolDeps = {
  projectName: () => string
  sessionId?: () => string
  onChanged?: () => void | Promise<void>
}

function resolveProjectId(deps: GridPlanToolDeps, explicit?: string): string {
  const pid = String(explicit || deps.projectName() || '').trim()
  if (!pid) {
    throw new Error('缺少 projectId：请传入项目目录名，或在顶栏先选择一个项目（可用 list_projects 查看项目列表）')
  }
  return pid
}

function inferDefaultSource(deps: GridPlanToolDeps, explicit?: string): GridPlanSource {
  if (explicit === 'creative' || explicit === 'bots' || explicit === 'manual') return explicit
  const sid = String(deps.sessionId?.() || '').trim()
  if (sid.startsWith('group:') || sid.startsWith('home:')) return 'bots'
  return 'creative'
}

export function createGridPlanTools(deps: GridPlanToolDeps): ToolDef[] {
  return [
    defineTool({
      name: 'list_grid_prompt_plans',
      description:
        '【平台内置】列出指定项目已保存的多宫格提示词方案库（ID、方案名、版式 2x2/2x3/3x3、来源、格数与更新时间）。' +
        '只读、免费；在迭代已有方案前先调用它拿到 planId。',
      schema: z.object({
        projectId: z.string().optional().describe('项目目录名；留空时默认使用当前选中的项目'),
      }),
      run: async (args) => {
        try {
          const projectId = resolveProjectId(deps, args.projectId)
          const plans = await listGridPromptPlans(projectId)
          return {
            ok: true,
            projectId,
            total: plans.length,
            summary: plans.length
              ? `项目「${projectId}」共有 ${plans.length} 份多宫格方案`
              : `项目「${projectId}」暂无多宫格方案`,
            plans: plans.map((p) => ({
              id: p.id,
              title: p.title,
              layout: p.layout,
              aspect: p.aspect,
              source: p.source,
              globalStyle: p.globalStyle,
              cellCount: p.cells.length,
              filledCount: p.cells.filter((c) => Boolean(c.prompt?.trim())).length,
              updatedAt: p.updatedAt,
            })),
          }
        } catch (e) {
          return { ok: false, error: (e as Error)?.message || String(e) }
        }
      },
    }),

    defineTool({
      name: 'save_grid_prompt_plan',
      description:
        '【平台内置】将打磨好的 4/6/9 格分镜多宫格提示词方案持久化存入当前项目的「多宫格提示词方案库」。' +
        '只落方案库，不消耗生图积分，也不会覆盖画布已有分镜；返回 planId 供前端渲染「在画布多宫格中打开」直达卡片。',
      schema: z.object({
        projectId: z.string().optional().describe('项目目录名；留空时默认使用当前选中的项目'),
        title: z.string().min(1).describe('方案名称，如「E01-猫咖潜入 4宫格」'),
        layout: LayoutEnum.default('2x2').describe('宫格版式：2x2（4格，默认）/ 2x3（6格）/ 3x3（9格）'),
        aspect: AspectEnum.optional().describe('画幅：16:9（横屏，默认）或 9:16（竖屏）'),
        globalStyle: z.string().optional().describe('全局画风、光影与角色服装一致性说明'),
        cells: z.array(CellSchema).min(1).max(9).describe('第 1–N 格分镜画面提示词列表'),
        source: SourceEnum.optional().describe('方案来源：creative / bots / manual'),
      }),
      run: async (args) => {
        try {
          const projectId = resolveProjectId(deps, args.projectId)
          const source = inferDefaultSource(deps, args.source)
          const plan = await createGridPromptPlan(projectId, {
            title: args.title,
            layout: args.layout as GridLayout,
            aspect: (args.aspect || '16:9') as GridAspect,
            globalStyle: args.globalStyle || '',
            cells: args.cells,
            source,
          })
          await deps.onChanged?.()
          return {
            ok: true,
            planId: plan.id,
            projectId: plan.projectId,
            title: plan.title,
            layout: plan.layout,
            aspect: plan.aspect,
            source: plan.source,
            cellCount: plan.cells.length,
            summary: `已保存多宫格方案「${plan.title}」（${plan.layout.replace('x', '×')} · ${plan.cells.length} 格）`,
            plan,
          }
        } catch (e) {
          return { ok: false, error: (e as Error)?.message || String(e) }
        }
      },
    }),

    defineTool({
      name: 'update_grid_prompt_plan',
      description:
        '【平台内置】原地更新项目多宫格提示词方案库中的指定方案（可改标题、版式、全局画风或只修改任意几格的提示词/景别），' +
        '适合多轮对话中动态迭代（如“把第 3 格改成特写、加上雨滴”）。',
      schema: z.object({
        projectId: z.string().optional().describe('项目目录名；留空时默认使用当前选中的项目'),
        planId: z.string().min(1).describe('要更新的方案 ID（可先用 list_grid_prompt_plans 查询）'),
        title: z.string().optional().describe('新的方案标题'),
        layout: LayoutEnum.optional().describe('新的版式：2x2 / 2x3 / 3x3'),
        aspect: AspectEnum.optional().describe('新的画幅：16:9 / 9:16'),
        globalStyle: z.string().optional().describe('新的全局画风与光影一致性说明'),
        cells: z
          .array(PartialCellSchema)
          .min(1)
          .max(9)
          .optional()
          .describe('需要更新的格列表（按 index 增量合并，未传入的格保持原样）'),
      }),
      run: async (args) => {
        try {
          const projectId = resolveProjectId(deps, args.projectId)
          const plan = await updateGridPromptPlan(projectId, args.planId, {
            ...(args.title !== undefined ? { title: args.title } : {}),
            ...(args.layout !== undefined ? { layout: args.layout as GridLayout } : {}),
            ...(args.aspect !== undefined ? { aspect: args.aspect as GridAspect } : {}),
            ...(args.globalStyle !== undefined ? { globalStyle: args.globalStyle } : {}),
            ...(args.cells !== undefined ? { cells: args.cells, mergeCells: true } : {}),
          })
          await deps.onChanged?.()
          return {
            ok: true,
            planId: plan.id,
            projectId: plan.projectId,
            title: plan.title,
            layout: plan.layout,
            aspect: plan.aspect,
            source: plan.source,
            cellCount: plan.cells.length,
            summary: `已更新多宫格方案「${plan.title}」（${plan.layout.replace('x', '×')} · ${plan.cells.length} 格）`,
            plan,
          }
        } catch (e) {
          return { ok: false, error: (e as Error)?.message || String(e) }
        }
      },
    }),
  ]
}

export const GRID_PLAN_TOOL_NAMES = [
  'list_grid_prompt_plans',
  'save_grid_prompt_plan',
  'update_grid_prompt_plan',
] as const
