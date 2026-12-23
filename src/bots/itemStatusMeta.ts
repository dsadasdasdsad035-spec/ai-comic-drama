import type { BotItemStatus } from './botTaskTypes'

export const ITEM_STATUS_META: Record<
  BotItemStatus,
  { label: string; icon: string; tone: 'warn' | 'accent' | 'muted' | 'ok' | 'cancelled' | 'planned' }
> = {
  planned: { label: '已计划', icon: '◇', tone: 'planned' },
  needs_you: { label: '待你决策', icon: '●', tone: 'warn' },
  in_progress: { label: '进行中', icon: '◌', tone: 'accent' },
  waiting: { label: '等待外部', icon: '○', tone: 'muted' },
  done: { label: '已完成', icon: '✓', tone: 'ok' },
  cancelled: { label: '已取消', icon: '⊘', tone: 'cancelled' },
}
