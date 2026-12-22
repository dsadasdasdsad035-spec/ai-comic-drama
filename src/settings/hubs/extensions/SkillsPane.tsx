import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { lockedContractText } from '../../settingsMeta'
import { SkillMarketPanel } from '../../SkillMarketPanel'
import { SkillInstalledCatalog } from '../../SkillInstalledCatalog'
import { SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

export function SkillsPane({ wb }: Props) {
  const [open, setOpen] = useState(false)

  // 从搜索或快捷按钮跳转到技能管理时自动展开
  useEffect(() => {
    if (wb.highlightedId === 'skills') {
      setOpen(true)
    }
  }, [wb.highlightedId])

  const viewSwitch = (
    <div className="mcp-scope-switch st-seg-switch" role="tablist" aria-label="技能视图">
      <button
        type="button"
        role="tab"
        aria-selected={wb.skillsSubview === 'market'}
        className={wb.skillsSubview === 'market' ? 'active' : ''}
        onClick={() => {
          wb.setSkillsSubview('market')
          setOpen(true)
        }}
      >
        SkillHub 市场
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={wb.skillsSubview === 'catalog'}
        className={wb.skillsSubview === 'catalog' ? 'active' : ''}
        onClick={() => {
          wb.setSkillsSubview('catalog')
          setOpen(true)
        }}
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
      <SettingRow
        id="row-skills-catalog"
        className={open ? 'st-collapse-summary-row is-open' : 'st-collapse-summary-row'}
        title={
          <span className="st-row-title-inline">
            <span>技能库与 SkillHub 市场</span>
            <span className="st-count-badge" data-skills-count>
              {wb.skillRows.length}
            </span>
          </span>
        }
        subtitle={`已安装 ${wb.skillRows.length} 个技能（支持 SkillHub 市场、zip 上传与内置覆盖）；默认收起，点击展开浏览与管理。`}
        control={
          <button
            type="button"
            className="st-btn st-btn--compact st-btn--secondary"
            data-skills-toggle
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? (
              <>
                <ChevronUp size={13} aria-hidden />
                <span>收起</span>
              </>
            ) : (
              <>
                <ChevronDown size={13} aria-hidden />
                <span>展开查看</span>
              </>
            )}
          </button>
        }
      />

      {open ? (
        <div className="st-card-pad st-collapse-body">
          <div className="st-collapse-viewport">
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
        </div>
      ) : null}
    </SettingsSectionCard>
  )
}
