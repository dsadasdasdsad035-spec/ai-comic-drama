import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { lockedContractText } from '../../settingsMeta'
import { SkillMarketPanel } from '../../SkillMarketPanel'
import { SkillInstalledCatalog } from '../../SkillInstalledCatalog'
import { SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function SkillsPane({ wb }: Props) {
  const viewSwitch = (
    <div className="mcp-scope-switch st-seg-switch" role="tablist" aria-label="技能视图">
      <button
        type="button"
        role="tab"
        aria-selected={wb.skillsSubview === 'market'}
        className={wb.skillsSubview === 'market' ? 'active' : ''}
        onClick={() => wb.setSkillsSubview('market')}
      >
        SkillHub 市场
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={wb.skillsSubview === 'catalog'}
        className={wb.skillsSubview === 'catalog' ? 'active' : ''}
        onClick={() => wb.setSkillsSubview('catalog')}
      >
        已安装 ({wb.skillRows.length})
      </button>
    </div>
  )

  return (
    <SettingsSectionCard
      id="skills"
      dataPane="skills"
      dataAttrs={{ 'data-settings-section': 'skills' }}
      title="技能管理"
      subtitle="安装 SkillHub 通用 Agent 包作创意 / 工作台 Pi 宿主；上传与市场来源只读正文，内置 legacy 可覆盖保存。"
      action={viewSwitch}
      highlighted={wb.highlightedId === 'skills'}
    >
      <div className="st-card-pad">
        {wb.skillsSubview === 'market' ? (
          <SkillMarketPanel
            installedIds={wb.installedSkillIds}
            installedSlugs={wb.installedSkillSlugs}
            onInstalled={async (record) => {
              wb.applySkillRecord(record)
              await wb.refreshSkills()
              wb.setSkillsSubview('catalog')
            }}
            toast={wb.toast}
          />
        ) : null}
        {wb.skillsSubview === 'catalog' ? (
          <SkillInstalledCatalog
            rows={wb.skillRows}
            skillEdits={wb.skillEdits}
            skillBusy={wb.skillBusy}
            sourceLabel={wb.skillSourceLabel}
            lockedContract={lockedContractText}
            onPatchEdit={wb.patchSkillEdit}
            onSave={(row) => void wb.saveOneSkill(row)}
            onReset={(row) => void wb.resetOneSkill(row)}
            onUninstall={(row) => void wb.uninstallOneSkill(row)}
          />
        ) : null}
      </div>
    </SettingsSectionCard>
  )
}
