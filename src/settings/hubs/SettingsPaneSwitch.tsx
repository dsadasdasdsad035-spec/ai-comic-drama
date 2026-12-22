import type { SettingsHub } from '../settingsNav'
import type { SettingsWorkbench } from '../useSettingsWorkbench'
import { SettingsSectionCard } from '../SettingsPrimitives'
import { ProvidersPane } from './connections/ProvidersPane'
import { ModelsPane } from './connections/ModelsPane'
import { KnowledgePane } from './connections/KnowledgePane'
import { RoutingPane } from './pipeline/RoutingPane'
import { LipSyncPane } from './pipeline/LipSyncPane'
import { VoicesPane } from './pipeline/VoicesPane'
import { AgentPane } from './extensions/AgentPane'
import { StockPane } from './extensions/StockPane'
import { CreativePane } from './extensions/CreativePane'
import { SkillsPane } from './extensions/SkillsPane'
import { ExpertSettingsPanel } from '../ExpertSettingsPanel'
import { McpPane } from './extensions/McpPane'
import { PricingPane } from './billing/PricingPane'
import { DataPane } from './data/DataPane'

type Props = {
  hub: SettingsHub
  wb: SettingsWorkbench
}

export function SettingsPaneSwitch({ hub, wb }: Props) {
  switch (hub) {
    case 'models':
      return (
        <>
          <ProvidersPane wb={wb} />
          <RoutingPane wb={wb} />
          <ModelsPane wb={wb} />
        </>
      )
    case 'media':
      return (
        <>
          <VoicesPane wb={wb} />
          <LipSyncPane wb={wb} />
          <StockPane wb={wb} />
        </>
      )
    case 'extensions':
      return (
        <>
          <AgentPane wb={wb} />
          <CreativePane wb={wb} />
          <SkillsPane wb={wb} />
          <McpPane wb={wb} />
          <SettingsSectionCard
            id="experts"
            dataPane="experts"
            title="创意专家"
            subtitle="管理内置模板与自定义 Bot 的 Soul、专属模型、默认知识库、技能与工具白名单。"
            highlighted={wb.highlightedId === 'experts'}
          >
            <ExpertSettingsPanel
              toast={wb.toast}
              defaultCollapsed
              forceOpen={wb.highlightedId === 'experts'}
            />
          </SettingsSectionCard>
        </>
      )
    case 'knowledge':
      return <KnowledgePane wb={wb} />
    case 'data':
      return (
        <>
          <PricingPane wb={wb} />
          <DataPane wb={wb} />
        </>
      )
    default:
      return null
  }
}
