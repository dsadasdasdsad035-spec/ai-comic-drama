import type { SettingsHub } from '../settingsNav'
import type { SettingsWorkbench } from '../useSettingsWorkbench'
import { ProvidersPane } from './connections/ProvidersPane'
import { ModelsPane } from './connections/ModelsPane'
import { RoutingPane } from './pipeline/RoutingPane'
import { LipSyncPane } from './pipeline/LipSyncPane'
import { VoicesPane } from './pipeline/VoicesPane'
import { AgentPane } from './extensions/AgentPane'
import { StockPane } from './extensions/StockPane'
import { CreativePane } from './extensions/CreativePane'
import { SkillsPane } from './extensions/SkillsPane'
import { McpPane } from './extensions/McpPane'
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
        </>
      )
    case 'data':
      return <DataPane wb={wb} />
    default:
      return null
  }
}
