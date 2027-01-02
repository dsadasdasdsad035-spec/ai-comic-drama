import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Box } from 'lucide-react'
import { getProject, patchProject, type AppSettings, type DesignSheet, type ProjectAsset, type ProjectData } from '../api'
import { DEFAULT_TRANSFORM, newMaterial3dScene, type Material3dScene } from './material3dTypes'
import './material3dPolish.css'

const LazyMaterial3dWorkbench = lazy(() => import('./Material3dWorkbench'))

type Props = {
  projectName: string
  settings?: AppSettings | null
  designs: DesignSheet[]
  missing: Set<string>
  onScenesCountChange?: (count: number) => void
  toast: (m: string) => void
  pendingScene3d?: { name: string; url: string; nonce: number } | null
  onConsumePendingScene3d?: () => void
}

function formatUpdated(iso: string | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export default function Material3dStudio({
  projectName,
  settings = null,
  designs,
  missing,
  onScenesCountChange,
  toast,
  pendingScene3d = null,
  onConsumePendingScene3d,
}: Props) {
  const [scenes, setScenes] = useState<Material3dScene[]>([])
  const [assets, setAssets] = useState<ProjectAsset[]>([])
  const [ready, setReady] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const savedSig = useRef('')

  const load = useCallback(async () => {
    if (!projectName) {
      setScenes([])
      setAssets([])
      setReady(false)
      return
    }
    try {
      const p: ProjectData = await getProject(projectName)
      const list = (p.material3dScenes ?? []) as Material3dScene[]
      setScenes(list)
      setAssets(p.assets ?? [])
      savedSig.current = JSON.stringify(list)
      onScenesCountChange?.(list.length)
      setReady(true)
    } catch (e) {
      toast((e as Error).message || '读取三维场景失败')
      setReady(false)
    }
  }, [projectName, toast, onScenesCountChange])

  // 只在项目切换时重置打开的 scene 并重读。
  // 不能依赖 load：它带着 toast / onScenesCountChange 的闭包身份，
  // 父组件每次重渲染都会让它换新，effect 跟着重跑就会把刚套用的预设场景踢掉。
  const loadedFor = useRef<string | null>(null)
  useEffect(() => {
    if (loadedFor.current === projectName) return
    loadedFor.current = projectName
    setOpenId(null)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectName])

  useEffect(() => {
    if (!projectName || !ready) return
    const sig = JSON.stringify(scenes)
    if (sig === savedSig.current) return
    const t = window.setTimeout(() => {
      savedSig.current = sig
      patchProject(projectName, { material3dScenes: scenes }).catch((e) => {
        toast((e as Error).message || '保存三维场景失败')
      })
    }, 600)
    return () => window.clearTimeout(t)
  }, [scenes, projectName, ready, toast])

  useEffect(() => {
    onScenesCountChange?.(scenes.length)
  }, [scenes.length, onScenesCountChange])

  const persistScenes = useCallback(
    (next: Material3dScene[]) => {
      if (!projectName) return Promise.resolve()
      savedSig.current = JSON.stringify(next)
      return patchProject(projectName, { material3dScenes: next })
    },
    [projectName],
  )

  const updateScene = (id: string, next: Material3dScene, opts?: { immediate?: boolean }) => {
    setScenes((prev) => {
      const merged = prev.map((s) => (s.id === id ? next : s))
      if (opts?.immediate) {
        void persistScenes(merged).catch((e) => toast((e as Error).message || '保存三维场景失败'))
      }
      return merged
    })
  }

  const openScene = scenes.find((s) => s.id === openId) ?? null

  // 将场景资产库中已绑定 model3dUrl 的场景同步并入项目素材列表，避免数据割裂
  const mergedAssets: ProjectAsset[] = (() => {
    const out = [...assets]
    const seen = new Set(out.map((a) => a.url))
    for (const d of designs) {
      if (d.kind === 'scene' && d.model3dUrl && !seen.has(d.model3dUrl)) {
        seen.add(d.model3dUrl)
        out.push({
          kind: 'model',
          title: `${d.name}（3D 场景）`,
          url: d.model3dUrl,
          note: 'scene-3d',
        })
      }
    }
    return out
  })()

  // 从「场景」卡片一键跳转到「场景三维导演台」并加载对应 3D 场景
  const handledPendingNonce = useRef<number>(0)
  useEffect(() => {
    if (!ready || !pendingScene3d || !pendingScene3d.url) return
    if (handledPendingNonce.current === pendingScene3d.nonce) return
    handledPendingNonce.current = pendingScene3d.nonce

    const targetUrl = pendingScene3d.url
    const existing = scenes.find((s) =>
      s.objects.some((o) => o.kind === 'gltf' && o.assetUrl === targetUrl),
    )
    if (existing) {
      setOpenId(existing.id)
      onConsumePendingScene3d?.()
      return
    }
    const created = newMaterial3dScene(pendingScene3d.name || '3D 场景')
    created.objects.push({
      id: `obj_${Date.now()}_scene`,
      kind: 'gltf',
      label: pendingScene3d.name || '3D 场景',
      assetUrl: targetUrl,
      transform: {
        position: { ...DEFAULT_TRANSFORM.position },
        rotation: { ...DEFAULT_TRANSFORM.rotation },
        scale: { ...DEFAULT_TRANSFORM.scale },
      },
    })
    const next = [...scenes, created]
    setScenes(next)
    setOpenId(created.id)
    void persistScenes(next).catch((e) => toast((e as Error).message || '保存三维场景失败'))
    onConsumePendingScene3d?.()
  }, [ready, pendingScene3d, scenes, persistScenes, toast, onConsumePendingScene3d])

  const createAndOpen = () => {
    const s = newMaterial3dScene()
    const next = [...scenes, s]
    setScenes(next)
    setOpenId(s.id)
    void persistScenes(next).catch((e) => toast((e as Error).message || '保存失败'))
  }

  if (!projectName) {
    return <div className="char-empty-board">先在顶栏选择项目，再使用场景三维工作台。</div>
  }

  if (openScene) {
    return (
      <Suspense fallback={<div className="char-empty-board">正在加载三维工作台…</div>}>
        <LazyMaterial3dWorkbench
          key={openScene.id}
          projectName={projectName}
          settings={settings}
          sceneDoc={openScene}
          designs={designs}
          assets={mergedAssets}
          missing={missing}
          onSceneChange={(next) => updateScene(openScene.id, next, { immediate: true })}
          onClose={() => setOpenId(null)}
          onAssetsAppended={setAssets}
          toast={toast}
        />
      </Suspense>
    )
  }

  return (
    <div className="m3d-studio" data-material3d-studio>
      <header className="m3d-studio-hero">
        <div>
          <h3 className="m3d-studio-title">场景三维</h3>
          <p className="board-hint m3d-studio-lede">
            浏览器内摆放设定立板与 GLB，保存机位书签；导出 PNG 可作分镜参考，成片仍在 Blender 三维专家。
          </p>
          <ol className="m3d-studio-steps">
            <li>① 新建场景</li>
            <li>② 素材库摆放</li>
            <li>③ 分镜机位导出</li>
          </ol>
        </div>
        <div className="m3d-studio-actions">
          <button type="button" className="btn primary" data-m3d-new-scene disabled={!ready} onClick={createAndOpen}>
            新建三维场景
          </button>
        </div>
      </header>

      {scenes.length === 0 ? (
        <div className="m3d-studio-empty-wrap">
          <button type="button" className="m3d-studio-empty" disabled={!ready} onClick={createAndOpen}>
            <strong>还没有三维场景</strong>
            <span>创建后从「素材库」加入立板、Sculta 模型、人形或家具，再在「分镜」保存机位</span>
          </button>
        </div>
      ) : (
        <ul className="m3d-scene-grid">
          {scenes.map((s) => {
            const exportedShot = assets.find(
              (a) => a.note === 'material3d-viewport' && a.title?.includes(s.name) && a.url,
            )?.url
            const previewUrl = s.previewImage || exportedShot || ''
            return (
              <li key={s.id}>
                <article
                  className="m3d-scene-card"
                  data-m3d-scene-card={s.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setOpenId(s.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setOpenId(s.id)
                    }
                  }}
                >
                  <div className="m3d-scene-thumb">
                    {previewUrl ? (
                      <img src={previewUrl} alt="" className="m3d-scene-thumb-img" loading="lazy" />
                    ) : (
                      <div className="m3d-scene-thumb-ph" aria-hidden="true">
                        <div className="m3d-scene-thumb-grid" />
                        <div className="m3d-scene-thumb-badge">
                          <Box size={18} />
                          <span>3D 视口封面</span>
                        </div>
                      </div>
                    )}
                  </div>
                  <div className="m3d-scene-card-body">
                    <div className="m3d-scene-card-top">
                      <input
                        className="m3d-scene-card-name"
                        value={s.name}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) =>
                          updateScene(s.id, { ...s, name: e.target.value, updatedAt: new Date().toISOString() })
                        }
                      />
                      {formatUpdated(s.updatedAt) ? (
                        <time className="m3d-scene-card-time">{formatUpdated(s.updatedAt)}</time>
                      ) : null}
                    </div>
                    <p className="m3d-scene-card-stats">
                      <span>{s.objects.length} 对象</span>
                      <span>{s.cameras.length} 机位</span>
                    </p>
                    <div className="m3d-card-actions" onClick={(e) => e.stopPropagation()}>
                      <button type="button" className="m3d-card-open-btn" onClick={() => setOpenId(s.id)}>
                        打开工作台
                      </button>
                      <button
                        type="button"
                        className="btn-ghost"
                        onClick={() => {
                          if (!window.confirm(`删除「${s.name}」？`)) return
                          setScenes((prev) => prev.filter((x) => x.id !== s.id))
                        }}
                      >
                        删除
                      </button>
                    </div>
                  </div>
                </article>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}