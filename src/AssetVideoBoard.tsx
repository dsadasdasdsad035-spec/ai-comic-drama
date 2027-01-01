import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Download, Film, Flame, Layers, MoreHorizontal, Play, Plus, ScanEye, Trash2, Upload, X } from 'lucide-react'
import type { AppSettings, ProjectAsset } from './api'
import { getProject, ingestShot3dReference, patchProject } from './api'
import { assetMediaType } from './mediaPick'
import type { AssetKind } from './data'
import { useVideoFirstFrame } from './videoFirstFrame'
import { extractIngestUrl, isPlatformMediaUrl } from './ingestUrl'
import { listCreativeAdapters, type AdapterInfo } from './creative/mediaApi'
import { BoardListToolbar } from './BoardListToolbar'
import { BOARD_LIST_PAGE_SIZE, useBoardListFilter, videoAssetListMatch } from './boardListFilter'
import DepthCapturePanel, { type DepthCaptureProjectVideo } from './assets/DepthCapturePanel'
import PromptLensTab from './promptLens/PromptLensTab'
import HotspotTab from './hotspot/HotspotTab'

type Props = {
  projectName: string
  settings?: AppSettings | null
  disabled?: boolean
  assets: ProjectAsset[]
  projectVideos?: DepthCaptureProjectVideo[]
  ingestOpen?: boolean
  onIngestOpenChange?: (open: boolean) => void
  depthModalOpen?: boolean
  onDepthModalOpenChange?: (open: boolean) => void
  promptLensModalOpen?: boolean
  onPromptLensModalOpenChange?: (open: boolean) => void
  hotspotModalOpen?: boolean
  onHotspotModalOpenChange?: (open: boolean) => void
  onAssetsChange: (next: ProjectAsset[]) => void | Promise<void>
  onAddAssetCard?: (input: { title: string; kind: string; url: string }) => void
  toast: (msg: string) => void
}

function fileNameOf(url: string): string {
  const clean = String(url || '').split('?')[0]
  const part = clean.split('/').pop() || clean
  try {
    return decodeURIComponent(part)
  } catch {
    return part
  }
}

function VideoCard({
  item,
  onPublish,
  onOpenDepth,
  onOpenPromptLens,
  onRemove,
}: {
  item: ProjectAsset
  onPublish: () => void
  onOpenDepth: () => void
  onOpenPromptLens: () => void
  onRemove: () => void
}) {
  const poster = useVideoFirstFrame(item.url)
  const [playing, setPlaying] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [durationLabel, setDurationLabel] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [menuOpen])

  const displayName = item.title || fileNameOf(item.url)

  return (
    <article className="asset-video-card avb-compact-card" data-asset-video-card>
      <div
        className="asset-video-thumb avb-thumb-16x9"
        onMouseEnter={() => setPlaying(true)}
        onMouseLeave={() => setPlaying(false)}
      >
        {playing ? (
          <video
            src={item.url}
            className="asset-video-el"
            muted
            loop
            playsInline
            autoPlay
            preload="metadata"
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration
              if (Number.isFinite(d) && d > 0) setDurationLabel(`${d.toFixed(1)}s`)
            }}
          />
        ) : poster ? (
          <img src={poster} alt="" className="asset-video-poster" />
        ) : (
          <div className="asset-video-ph" aria-hidden>
            <Play size={22} />
          </div>
        )}
        <span className="asset-video-badge mono">{durationLabel ? `${durationLabel} · 视频` : '视频'}</span>
        <div className="avb-hover-overlay">
          <button
            type="button"
            className="avb-hover-btn"
            title="悬停/点击播放预览"
            onClick={() => setPlaying((v) => !v)}
          >
            <Play size={12} />
            <span>{playing ? '暂停' : '播放'}</span>
          </button>
          <button
            type="button"
            className="avb-hover-btn primary"
            title="发布为画布参考视频卡"
            onClick={onPublish}
          >
            <Plus size={12} />
            <span>设为参考</span>
          </button>
        </div>
      </div>
      <div className="asset-video-body avb-compact-body">
        <div className="avb-title-row">
          <h3 className="asset-video-title" title={displayName}>
            {displayName}
          </h3>
          <div className="avb-more-wrap" ref={menuRef}>
            <button
              type="button"
              className="avb-more-btn"
              title="更多操作"
              aria-label="更多操作"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <MoreHorizontal size={14} />
            </button>
            {menuOpen ? (
              <div className="avb-more-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    onPublish()
                  }}
                >
                  <Plus size={12} />
                  <span>发布素材卡</span>
                </button>
                <a
                  role="menuitem"
                  href={item.url}
                  download={fileNameOf(item.url)}
                  onClick={() => setMenuOpen(false)}
                >
                  <Download size={12} />
                  <span>下载视频</span>
                </a>
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    setMenuOpen(false)
                    onRemove()
                  }}
                >
                  <Trash2 size={12} />
                  <span>从库移除</span>
                </button>
              </div>
            ) : null}
          </div>
        </div>
        {item.note ? (
          <p className="asset-video-note" title={item.note}>
            {item.note}
          </p>
        ) : (
          <p className="asset-video-path mono" title={item.url}>
            {fileNameOf(item.url)}
          </p>
        )}
        <div className="avb-card-tools">
          <button
            type="button"
            className="avb-card-tool-btn"
            data-asset-video-depth-btn
            title="深度图 / DWPose 骨骼提取"
            onClick={onOpenDepth}
          >
            <Layers size={12} aria-hidden="true" />
            <span>深度/骨骼</span>
          </button>
          <button
            type="button"
            className="avb-card-tool-btn"
            data-asset-video-promptlens-btn
            title="拉片：参考视频拆解、剪辑与音频分析"
            onClick={onOpenPromptLens}
          >
            <ScanEye size={12} aria-hidden="true" />
            <span>拉片</span>
          </button>
        </div>
      </div>
    </article>
  )
}

function VideoIngestDialog({
  open,
  busy,
  disabled,
  linkUrl,
  adapters,
  onLinkChange,
  onClose,
  onLinkIngest,
  onPickFile,
  onDropFile,
  onOpenParserTip,
}: {
  open: boolean
  busy: boolean
  disabled?: boolean
  linkUrl: string
  adapters: AdapterInfo[]
  onLinkChange: (v: string) => void
  onClose: () => void
  onLinkIngest: () => void
  onPickFile: () => void
  onDropFile: (file: File) => void
  onOpenParserTip: () => void
}) {
  const [dragging, setDragging] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, busy, onClose])

  if (!open) return null

  const dtk = adapters.find((a) => a.id === 'dtk')
  const ytdlp = adapters.find((a) => a.id === 'ytdlp')
  const anyReady = Boolean(dtk?.ok || ytdlp?.ok)
  const statusText = !adapters.length
    ? '加载解析器状态…'
    : `${dtk?.ok ? 'DTK 就绪' : 'DTK 未启用'} · ${ytdlp?.ok ? 'yt-dlp 就绪' : 'yt-dlp 未启用'}`

  return (
    <div
      className="avb-ingest-backdrop"
      data-asset-video-ingest-backdrop
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose()
      }}
    >
      <div
        className="avb-ingest-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="asset-video-ingest-title"
        data-asset-link-ingest
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="avb-ingest-head">
          <h2 id="asset-video-ingest-title">添加视频</h2>
          <button
            type="button"
            className="avb-ingest-close"
            aria-label="关闭"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="avb-ingest-body">
          <div className="avb-ingest-input-slot">
            <input
              type="text"
              className="avb-ingest-url"
              data-asset-ingest-url
              placeholder="粘贴分享链接或整段口令（自动提取 URL）"
              value={linkUrl}
              onChange={(e) => onLinkChange(e.target.value)}
              disabled={disabled || busy}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && extractIngestUrl(linkUrl)) onLinkIngest()
              }}
            />
            <button
              type="button"
              className="avb-ingest-submit"
              data-asset-ingest-submit
              disabled={disabled || busy || !extractIngestUrl(linkUrl)}
              onClick={onLinkIngest}
            >
              {busy ? '处理中…' : '链接下载'}
            </button>
          </div>

          <div className="avb-ingest-divider" aria-hidden="true">
            <span>或</span>
          </div>

          <div
            role="button"
            tabIndex={disabled || busy ? -1 : 0}
            className="avb-ingest-dropzone"
            data-dragging={dragging ? 'true' : 'false'}
            aria-disabled={disabled || busy}
            onClick={() => {
              if (!disabled && !busy) onPickFile()
            }}
            onKeyDown={(e) => {
              if ((e.key === 'Enter' || e.key === ' ') && !disabled && !busy) {
                e.preventDefault()
                onPickFile()
              }
            }}
            onDragOver={(e) => {
              e.preventDefault()
              if (!disabled && !busy) setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault()
              setDragging(false)
              if (disabled || busy) return
              const file = e.dataTransfer.files?.[0]
              if (file) onDropFile(file)
            }}
          >
            <Upload size={18} className="avb-ingest-drop-icon" aria-hidden="true" />
            <span className="avb-ingest-drop-title">拖拽或点击上传本地视频</span>
            <span className="avb-ingest-drop-sub">支持 MP4 · MOV · WebM，自动写入本项目视频库</span>
          </div>

          {disabled ? <p className="avb-ingest-warn">先选择项目后再添加视频</p> : null}
        </div>

        <footer className="avb-ingest-foot" data-asset-ingest-adapters>
          <span className="avb-ingest-status" title={statusText}>
            <i className={`avb-ingest-dot${anyReady ? ' ready' : ''}`} aria-hidden="true" />
            <span>{statusText}</span>
          </span>
          <button type="button" className="avb-ingest-settings-link" onClick={onOpenParserTip}>
            解析器设置 ↗
          </button>
        </footer>
      </div>
    </div>
  )
}

function VideoToolModal({
  open,
  title,
  subtitle,
  icon,
  testAttr,
  onClose,
  children,
}: {
  open: boolean
  title: string
  subtitle?: string
  icon: React.ReactNode
  testAttr: string
  onClose: () => void
  children: React.ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open || typeof document === 'undefined') return null

  return createPortal(
    <div
      className="avb-tool-modal-backdrop"
      data-video-tool-modal={testAttr}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="avb-tool-modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="avb-tool-modal-head">
          <div className="avb-tool-modal-title-wrap">
            {icon}
            <h2>{title}</h2>
            {subtitle ? <span className="avb-tool-modal-sub">{subtitle}</span> : null}
          </div>
          <button
            type="button"
            className="avb-ingest-close"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </header>
        <div className="avb-tool-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

export default function AssetVideoBoard({
  projectName,
  settings = null,
  disabled,
  assets,
  projectVideos: projectVideosProp,
  ingestOpen: ingestOpenProp,
  onIngestOpenChange,
  depthModalOpen: depthModalOpenProp,
  onDepthModalOpenChange,
  promptLensModalOpen: promptLensModalOpenProp,
  onPromptLensModalOpenChange,
  hotspotModalOpen: hotspotModalOpenProp,
  onHotspotModalOpenChange,
  onAssetsChange,
  onAddAssetCard,
  toast,
}: Props) {
  const [linkUrl, setLinkUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [adapters, setAdapters] = useState<AdapterInfo[]>([])
  const [ingestOpenLocal, setIngestOpenLocal] = useState(false)
  const [depthOpenLocal, setDepthOpenLocal] = useState(false)
  const [depthInitialUrl, setDepthInitialUrl] = useState('')
  const [promptLensOpenLocal, setPromptLensOpenLocal] = useState(false)
  const [promptLensInitialUrl, setPromptLensInitialUrl] = useState('')
  const [hotspotOpenLocal, setHotspotOpenLocal] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  const ingestOpen = ingestOpenProp ?? ingestOpenLocal
  const setIngestOpen = useCallback(
    (open: boolean) => {
      onIngestOpenChange?.(open)
      setIngestOpenLocal(open)
      if (!open) setLinkUrl('')
    },
    [onIngestOpenChange],
  )

  const depthOpen = depthModalOpenProp ?? depthOpenLocal
  const setDepthOpen = useCallback(
    (open: boolean, initialUrl = '') => {
      setDepthInitialUrl(open ? initialUrl : '')
      onDepthModalOpenChange?.(open)
      setDepthOpenLocal(open)
    },
    [onDepthModalOpenChange],
  )

  const promptLensOpen = promptLensModalOpenProp ?? promptLensOpenLocal
  const setPromptLensOpen = useCallback(
    (open: boolean, initialUrl = '') => {
      setPromptLensInitialUrl(open ? initialUrl : '')
      onPromptLensModalOpenChange?.(open)
      setPromptLensOpenLocal(open)
    },
    [onPromptLensModalOpenChange],
  )

  const hotspotOpen = hotspotModalOpenProp ?? hotspotOpenLocal
  const setHotspotOpen = useCallback(
    (open: boolean) => {
      onHotspotModalOpenChange?.(open)
      setHotspotOpenLocal(open)
    },
    [onHotspotModalOpenChange],
  )

  useEffect(() => {
    let alive = true
    listCreativeAdapters()
      .then((r) => {
        if (alive) setAdapters(r.adapters || [])
      })
      .catch(() => {
        if (alive) setAdapters([])
      })
    return () => {
      alive = false
    }
  }, [])

  const videos = useMemo(
    () =>
      assets.filter((a) => assetMediaType(String(a.kind) as AssetKind, a.url) === 'video'),
    [assets],
  )
  const resolvedProjectVideos = useMemo<DepthCaptureProjectVideo[]>(() => {
    if (projectVideosProp) return projectVideosProp
    return videos.map((v, i) => ({
      id: `asset-${i}-${v.url}`,
      title: v.title?.trim() || fileNameOf(v.url) || '项目视频',
      url: v.url,
      source: 'asset',
      note: v.note,
    }))
  }, [projectVideosProp, videos])
  const refreshProjectAssets = useCallback(async () => {
    if (!projectName) return
    try {
      const p = await getProject(projectName)
      await onAssetsChange(p.assets || [])
    } catch {
      /* ignore transient refresh failure */
    }
  }, [projectName, onAssetsChange])
  const videoList = useBoardListFilter(videos, videoAssetListMatch)

  const ingest = useCallback(
    async (body: { url?: string; adapter?: string; name?: string; data?: string }) => {
      if (!projectName) {
        toast('请先选择项目')
        return
      }
      let url = body.url
      if (url) {
        url = extractIngestUrl(url)
        if (!/^https?:\/\//i.test(url)) {
          toast('未识别到有效链接，请粘贴抖音/B 站分享链接或整段口令')
          return
        }
        if (isPlatformMediaUrl(url)) {
          const ytdlpOk = adapters.find((a) => a.id === 'ytdlp')?.ok
          const dtkOk = adapters.find((a) => a.id === 'dtk')?.ok
          if (!ytdlpOk && !dtkOk) {
            toast('平台链接需要解析器：请到 设置 → 素材库 → 平台链接下载，启用 yt-dlp（B 站）或 DTK（抖音）')
            return
          }
        }
      }
      setBusy(true)
      try {
        const r = await ingestShot3dReference({ projectName, ...body, url })
        const p = await getProject(projectName)
        await onAssetsChange(p.assets || [])
        setLinkUrl('')
        setIngestOpen(false)
        toast(`已加入视频库：${r.adapterLabel || r.adapter || '视频'}`)
      } catch (e) {
        toast((e as Error).message || '下载失败')
      } finally {
        setBusy(false)
      }
    },
    [projectName, onAssetsChange, toast, adapters, setIngestOpen],
  )

  const onFile = useCallback(
    async (file: File | undefined) => {
      if (!file) return
      const data = await new Promise<string>((resolve, reject) => {
        const r = new FileReader()
        r.onload = () => resolve(String(r.result || ''))
        r.onerror = () => reject(new Error('读取文件失败'))
        r.readAsDataURL(file)
      })
      await ingest({ adapter: 'upload', name: file.name, data })
    },
    [ingest, toast],
  )

  const remove = useCallback(
    async (url: string) => {
      if (!projectName) return
      const title = videos.find((v) => v.url === url)?.title || fileNameOf(url)
      if (!window.confirm(`从项目视频库移除「${title}」？画布上已发布的素材卡不会自动删除。`)) return
      const next = assets.filter((a) => a.url !== url)
      await patchProject(projectName, { assets: next })
      await onAssetsChange(next)
      toast('已从视频库移除')
    },
    [projectName, assets, videos, onAssetsChange, toast],
  )

  return (
    <div className="asset-video-board" data-asset-video-board>
      <div className="asset-section-bar" data-video-section-bar>
        <div className="asset-section-bar-left">
          <Film size={15} aria-hidden="true" />
          <span className="asset-section-bar-title">视频资产库</span>
          <span className="asset-section-bar-count">{videos.length} 条</span>
        </div>
        <div className="asset-section-bar-right">
          <div className="avb-tool-capsule" role="group" aria-label="视频工具">
            <button
              type="button"
              className="avb-tool-capsule-btn"
              data-asset-video-depth-open
              onClick={() => setDepthOpen(true)}
              title="上传本地视频或挑选项目视频，进行深度图 / DWPose 骨骼提取"
            >
              <Layers size={13} aria-hidden="true" />
              <span>深度/骨骼</span>
            </button>
            <span className="avb-tool-capsule-sep" aria-hidden="true" />
            <button
              type="button"
              className="avb-tool-capsule-btn"
              data-asset-video-promptlens-open
              onClick={() => setPromptLensOpen(true)}
              title="拉片：参考视频分镜拆解、视频剪辑与音频分析"
            >
              <ScanEye size={13} aria-hidden="true" />
              <span>拉片</span>
            </button>
            <span className="avb-tool-capsule-sep" aria-hidden="true" />
            <button
              type="button"
              className="avb-tool-capsule-btn"
              data-asset-video-hotspot-open
              onClick={() => setHotspotOpen(true)}
              title="热点发现：按平台与关键词抓取热门视频与文案"
            >
              <Flame size={13} aria-hidden="true" />
              <span>热点发现</span>
            </button>
          </div>
          <button
            type="button"
            className="ab-btn-primary-sm"
            data-asset-video-add
            disabled={disabled}
            onClick={() => setIngestOpen(true)}
            title="链接下载或上传本地 MP4 进视频库"
          >
            + 添加视频
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
        hidden
        onChange={(e) => {
          void onFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      <VideoIngestDialog
        open={ingestOpen}
        busy={busy}
        disabled={disabled}
        linkUrl={linkUrl}
        adapters={adapters}
        onLinkChange={setLinkUrl}
        onClose={() => setIngestOpen(false)}
        onLinkIngest={() => void ingest({ url: extractIngestUrl(linkUrl) })}
        onPickFile={() => fileRef.current?.click()}
        onDropFile={(file) => void onFile(file)}
        onOpenParserTip={() => toast('请前往「设置 → 素材库 → 平台链接下载」配置 DTK / yt-dlp')}
      />

      {videos.length > 0 ? (
        <BoardListToolbar
          query={videoList.query}
          onQueryChange={videoList.setQuery}
          placeholder="搜索标题、文件名、备注…"
          ariaLabel="搜索视频库"
          filteredCount={videoList.filteredCount}
          totalCount={videoList.totalCount}
          page={videoList.page}
          totalPages={videoList.totalPages}
          onPageChange={videoList.setPage}
          pageSize={BOARD_LIST_PAGE_SIZE}
        />
      ) : null}

      <div className="asset-video-grid" data-asset-ingest-video-list>
        {!projectName ? (
          <div className="char-empty-board">先选择项目，再管理视频素材。</div>
        ) : videos.length === 0 ? (
          <div className="char-empty-board asset-video-empty">
            <p>视频库还是空的。</p>
            <p className="board-hint">点右上角「+ 添加视频」下载链接或上传本地参考片。</p>
            <button
              type="button"
              className="btn primary"
              data-asset-video-add-inline
              disabled={disabled}
              onClick={() => setIngestOpen(true)}
            >
              添加视频
            </button>
          </div>
        ) : videoList.filteredCount === 0 ? (
          <div className="char-empty-board">没有匹配的视频，换个关键词试试。</div>
        ) : (
          videoList.slice.map((v) => (
            <VideoCard
              key={v.url}
              item={v}
              onPublish={() => {
                onAddAssetCard?.({
                  title: v.title || fileNameOf(v.url),
                  kind: 'video',
                  url: v.url,
                })
                toast('已发布视频素材卡到画布')
              }}
              onOpenDepth={() => setDepthOpen(true, v.url)}
              onOpenPromptLens={() => setPromptLensOpen(true, v.url)}
              onRemove={() => void remove(v.url)}
            />
          ))
        )}
      </div>

      <VideoToolModal
        open={depthOpen}
        title="深度 / 骨骼提取"
        subtitle="Depth Anything V2 · DWPose 骨骼双模式 · 双屏对比与一键入库"
        icon={<Layers size={15} aria-hidden="true" />}
        testAttr="depth-capture"
        onClose={() => setDepthOpen(false)}
      >
        <DepthCapturePanel
          projectName={projectName}
          projectVideos={resolvedProjectVideos}
          initialVideoUrl={depthInitialUrl}
          onLibrarySaved={refreshProjectAssets}
          onAddAssetCard={onAddAssetCard}
          toast={toast}
        />
      </VideoToolModal>

      <VideoToolModal
        open={promptLensOpen}
        title="拉片"
        subtitle="参考视频分镜拆解 · 视频剪辑 · 音频分析"
        icon={<ScanEye size={15} aria-hidden="true" />}
        testAttr="prompt-lens"
        onClose={() => setPromptLensOpen(false)}
      >
        <PromptLensTab
          projectName={projectName}
          settings={settings}
          initialVideoUrl={promptLensInitialUrl}
          toast={toast}
        />
      </VideoToolModal>

      <VideoToolModal
        open={hotspotOpen}
        title="热点发现"
        subtitle="基于 MediaCrawler 按平台与关键词抓取热门视频与文案"
        icon={<Flame size={15} aria-hidden="true" />}
        testAttr="hotspot"
        onClose={() => setHotspotOpen(false)}
      >
        <HotspotTab projectName={projectName} toast={toast} />
      </VideoToolModal>
    </div>
  )
}