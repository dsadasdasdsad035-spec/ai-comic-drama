import { useCallback, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronUp, Copy } from 'lucide-react'
import {
  deleteProjects,
  listProjects,
  previewProjectDeletes,
  type ProjectSummary,
} from '../../../api'
import type { SettingsWorkbench } from '../../useSettingsWorkbench'
import { ConfirmModal, SettingRow, SettingsSectionCard } from '../../SettingsPrimitives'

type Props = { wb: SettingsWorkbench }

/** 字节转可读体积；0 直接说 0，避免显示成 0.0 MB */
function fmtBytes(n: number): string {
  const v = Number(n) || 0
  if (v <= 0) return '0'
  if (v < 1024) return `${v} B`
  if (v < 1024 * 1024) return `${(v / 1024).toFixed(0)} KB`
  if (v < 1024 * 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`
  return `${(v / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** 时间只留到分钟 */
function fmtTime(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 数据设置页：数据库路径 + 独立危险操作区（项目清理 + 站内二次确认弹窗）。
 */
export function DataPane({ wb }: Props) {
  const [root, setRoot] = useState('')
  const [projects, setProjects] = useState<ProjectSummary[]>([])
  const [bytes, setBytes] = useState<Record<string, number>>({})
  const [picked, setPicked] = useState<string[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [listOpen, setListOpen] = useState(false)

  useEffect(() => {
    if (wb.highlightedId === 'row-data-cleanup') {
      setListOpen(true)
    }
  }, [wb.highlightedId])

  const current = wb.currentProjectName || ''

  const reload = useCallback(async () => {
    setBusy('reload')
    setError('')
    try {
      const r = await listProjects()
      setRoot(r.root)
      setProjects(r.projects)
      setPicked((cur) => cur.filter((n) => r.projects.some((p) => p.name === n)))
      if (r.projects.length) {
        try {
          const items = await previewProjectDeletes(r.projects.map((p) => p.name))
          const next: Record<string, number> = {}
          for (const it of items) next[it.name] = Number(it.mediaBytes) || 0
          setBytes(next)
        } catch {
          setBytes({})
        }
      } else {
        setBytes({})
      }
    } catch (e) {
      setError((e as Error).message || '读取项目列表失败')
      setProjects([])
    } finally {
      setBusy('')
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const pickedNames = useMemo(() => picked.filter((n) => n !== current), [picked, current])

  const pickedBytes = useMemo(
    () => pickedNames.reduce((sum, n) => sum + (bytes[n] || 0), 0),
    [pickedNames, bytes],
  )

  const deletableCount = useMemo(
    () => projects.filter((p) => p.name !== current).length,
    [projects, current],
  )

  const allChecked = deletableCount > 0 && pickedNames.length === deletableCount

  const toggle = (name: string, on: boolean) => {
    if (name === current) return
    setPicked((cur) => (on ? [...cur, name] : cur.filter((n) => n !== name)))
  }

  const executeDelete = async () => {
    if (!pickedNames.length) return
    setBusy('delete')
    setError('')
    try {
      const r = await deleteProjects(pickedNames)
      const done = r.deleted || []
      const failed = (r.results || []).filter((x) => !x.ok)
      if (failed.length) {
        const why = failed.map((f) => `${f.name}：${f.message || f.code || '失败'}`).join('；')
        setError(`${failed.length} 个项目没删成 —— ${why}`)
      }
      if (done.length) {
        setPicked((cur) => cur.filter((n) => !done.includes(n)))
        await wb.onProjectsDeleted?.(done)
        wb.toast(`已删除 ${done.length} 个项目`)
      }
      setConfirmOpen(false)
      await reload()
    } catch (e) {
      setError((e as Error).message || '删除项目失败')
    } finally {
      setBusy('')
    }
  }

  const copyPath = async (val: string, label: string) => {
    if (!val) return
    try {
      await navigator.clipboard.writeText(val)
      wb.toast(`已复制${label}`)
    } catch {
      /* 忽略 */
    }
  }

  const totalBytes = useMemo(
    () => projects.reduce((sum, p) => sum + (bytes[p.name] || 0), 0),
    [projects, bytes],
  )

  const dbPath = root ? `${root}/storyboard.sqlite` : ''

  return (
    <>
      <SettingsSectionCard
        id="data"
        dataPane="data"
        title="数据库与存储路径"
        subtitle="项目库与 SQLite 单文件位置；更换存储目录需修改启动参数，备份时请一并拷贝。"
        action={
          <button
            type="button"
            className="st-btn st-btn--secondary"
            data-data-refresh
            disabled={busy === 'reload'}
            onClick={() => void reload()}
          >
            {busy === 'reload' ? '读取中…' : '刷新'}
          </button>
        }
        highlighted={wb.highlightedId === 'data'}
      >
        <SettingRow
          id="row-data-root"
          highlighted={wb.highlightedId === 'row-data-root'}
          title="存储目录"
          subtitle="项目库与本地媒体产物均存放于此目录下。"
          control={
            <div className="st-copy-field st-control-w">
              <input className="st-input" readOnly value={root} placeholder="（读取中）" data-data-root />
              <button
                type="button"
                className="st-secret-btn"
                disabled={!root}
                title="复制存储目录"
                aria-label="复制存储目录"
                onClick={() => void copyPath(root, '存储目录')}
              >
                <Copy size={14} aria-hidden />
              </button>
            </div>
          }
        />

        <SettingRow
          id="row-data-db"
          highlighted={wb.highlightedId === 'row-data-db'}
          title="数据库文件"
          subtitle="SQLite 单文件，包含全局设置与项目元数据。"
          control={
            <div className="st-copy-field st-control-w">
              <input className="st-input" readOnly value={dbPath} placeholder="（读取中）" data-data-db />
              <button
                type="button"
                className="st-secret-btn"
                disabled={!dbPath}
                title="复制数据库路径"
                aria-label="复制数据库路径"
                onClick={() => void copyPath(dbPath, '数据库路径')}
              >
                <Copy size={14} aria-hidden />
              </button>
            </div>
          }
        />
      </SettingsSectionCard>

      {/* 独立底部危险操作卡片：左侧 3px solid var(--danger) + 红色描边按钮 + 站内二次确认弹窗 */}
      <SettingsSectionCard
        id="row-data-cleanup"
        danger
        title="项目清理（危险区）"
        subtitle="删除所选项目及其全部关联媒体文件，操作不可撤销。"
        action={
          <div className="st-inline-actions">
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--secondary"
              data-data-clear-pick
              disabled={!pickedNames.length}
              onClick={() => setPicked([])}
            >
              清空选择
            </button>
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--danger"
              data-data-delete
              disabled={!pickedNames.length || busy === 'delete'}
              onClick={() => setConfirmOpen(true)}
            >
              {busy === 'delete' ? '删除中…' : `删除所选${pickedNames.length ? ` (${pickedNames.length})` : ''}`}
            </button>
          </div>
        }
        highlighted={wb.highlightedId === 'row-data-cleanup'}
      >
        <SettingRow
          id="row-data-projects-summary"
          className={listOpen ? 'st-collapse-summary-row is-open' : 'st-collapse-summary-row'}
          title={
            <span className="st-row-title-inline">
              <span>本地项目列表</span>
              <span className="st-count-badge" data-data-project-count>
                {projects.length}
              </span>
            </span>
          }
          subtitle={
            <span data-data-summary>
              共 {projects.length} 个项目 · 媒体合计 {fmtBytes(totalBytes)}
              {pickedNames.length ? ` · 已选 ${pickedNames.length} 个（约释放 ${fmtBytes(pickedBytes)}）` : ''}
            </span>
          }
          control={
            <button
              type="button"
              className="st-btn st-btn--compact st-btn--secondary"
              data-data-projects-toggle
              aria-expanded={listOpen}
              onClick={() => setListOpen((v) => !v)}
            >
              {listOpen ? (
                <>
                  <ChevronUp size={13} aria-hidden />
                  <span>收起</span>
                </>
              ) : (
                <>
                  <ChevronDown size={13} aria-hidden />
                  <span>展开管理</span>
                </>
              )}
            </button>
          }
        />

        {listOpen || error ? (
          <div className="st-card-pad st-collapse-body">
            {error ? (
              <p className="st-err-banner" data-data-error style={{ marginTop: 0, marginBottom: 12 }}>
                {error}
              </p>
            ) : null}

            {projects.length === 0 ? (
              <p className="st-hint" data-data-empty style={{ margin: 0 }}>
                {busy === 'reload' ? '正在读取项目…' : '还没有项目。回到大厅新建一个就会出现在这里。'}
              </p>
            ) : (
              <div className="data-pane-wrap st-collapse-viewport">
                <table className="data-pane-table">
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          aria-label="全选项目"
                          checked={allChecked}
                          onChange={(e) =>
                            setPicked(
                              e.target.checked
                                ? projects.filter((p) => p.name !== current).map((p) => p.name)
                                : [],
                            )
                          }
                        />
                      </th>
                      <th>项目</th>
                      <th>镜头</th>
                      <th>时长</th>
                      <th>占用</th>
                      <th>最后修改</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projects.map((p) => {
                      const isCurrent = p.name === current
                      return (
                        <tr key={p.name} data-data-project={p.name} className={isCurrent ? 'on' : ''}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={`选择 ${p.name}`}
                              checked={picked.includes(p.name)}
                              disabled={isCurrent}
                              title={isCurrent ? '当前打开的项目不能删除' : ''}
                              onChange={(e) => toggle(p.name, e.target.checked)}
                            />
                          </td>
                          <td>
                            <div className="data-pane-name">{p.title || p.name}</div>
                            <div className="data-pane-sub">
                              {p.name}
                              {isCurrent ? <span className="data-pane-tag">当前</span> : null}
                              {p.broken ? <span className="data-pane-tag bad">损坏</span> : null}
                            </div>
                          </td>
                          <td>{p.shots || 0}</td>
                          <td>{Math.round(Number(p.seconds) || 0)} 秒</td>
                          <td>{fmtBytes(bytes[p.name] || 0)}</td>
                          <td>{fmtTime(p.updated_at)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        ) : null}
      </SettingsSectionCard>

      <ConfirmModal
        open={confirmOpen}
        danger
        busy={busy === 'delete'}
        title={`确认永久删除 ${pickedNames.length} 个项目？`}
        confirmLabel="永久删除"
        cancelLabel="取消"
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => void executeDelete()}
        description={
          <>
            <p style={{ margin: '0 0 8px' }}>
              将永久删除所选的 <strong>{pickedNames.length}</strong> 个项目及其全部关联媒体，预计释放{' '}
              <strong>{fmtBytes(pickedBytes)}</strong> 磁盘空间。此操作<strong>无法撤销</strong>。
            </p>
            <div className="st-confirm-list">
              {pickedNames.map((n) => (
                <code key={n}>{n}</code>
              ))}
            </div>
          </>
        }
      />
    </>
  )
}
