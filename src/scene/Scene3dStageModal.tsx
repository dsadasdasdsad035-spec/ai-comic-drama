import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Box,
  Camera,
  ExternalLink,
  RefreshCw,
  RotateCw,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import {
  saveImageDataUrl,
  uploadSceneModel3d,
  type AppSettings,
  type DesignSheet,
} from '../api'
import { appendImageTake } from '../assets/ImageTakesPills'
import { CapModelSelect, readStoredModelKey } from '../ModelSelect'
import { createScultaTimeoutSignal, formatScultaError } from '../scultaError'
import '../character/character3dStage.css'

const SCULTA_MODEL_STORAGE_KEY = 'sculta-generate-model'

type LightPreset = 'studio' | 'rim' | 'natural'

const LIGHT_PRESETS: Array<{ id: LightPreset; label: string }> = [
  { id: 'studio', label: '摄影棚三点光' },
  { id: 'rim', label: '逆光轮廓' },
  { id: 'natural', label: '柔和自然光' },
]

type Props = {
  open: boolean
  scene: DesignSheet
  hasUsableImage: boolean
  projectName: string
  settings?: AppSettings | null
  onClose: () => void
  onUpdateScene: (patch: Partial<DesignSheet>) => void
  onOpenInMaterial3d?: (scene: { name: string; url: string }) => void
}

type StageController = {
  applyLight: (preset: LightPreset) => void
  setAutoRotate: (on: boolean) => void
  resetView: () => void
  capturePngDataUrl: () => string | null
  dispose: () => void
}

function createRadialGridTexture(
  BABYLON: typeof import('@babylonjs/core'),
  babylonScene: import('@babylonjs/core').Scene,
): import('@babylonjs/core').DynamicTexture {
  const size = 512
  const tex = new BABYLON.DynamicTexture('s3d-stage-grid', size, babylonScene, true)
  const ctx = tex.getContext()
  const half = size / 2
  ctx.clearRect(0, 0, size, size)

  const grad = ctx.createRadialGradient(half, half, 12, half, half, half)
  grad.addColorStop(0, 'rgba(255, 255, 255, 0.14)')
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.05)')
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, size, size)

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)'
  ctx.lineWidth = 1
  for (let r = 48; r < half; r += 48) {
    ctx.beginPath()
    ctx.arc(half, half, r, 0, Math.PI * 2)
    ctx.stroke()
  }
  for (let a = 0; a < 12; a++) {
    const rad = (a * Math.PI) / 6
    ctx.beginPath()
    ctx.moveTo(half, half)
    ctx.lineTo(half + Math.cos(rad) * half, half + Math.sin(rad) * half)
    ctx.stroke()
  }
  tex.hasAlpha = true
  tex.update()
  return tex
}

function buildScultaScenePrompt(scene: DesignSheet): string {
  const parts = [
    `请生成一个 3D 场景模型：${scene.name || '未命名场景'}`,
    scene.summaryCn?.trim() ? `场景描述：${scene.summaryCn.trim()}` : '',
    scene.promptEn?.trim() ? `英文视觉参考：${scene.promptEn.trim()}` : '',
    scene.keywords?.length ? `关键元素：${scene.keywords.join('、')}` : '',
    '要求：结构完整、比例合理、适合作为影视分镜 3D 机位预演的场景白盒/布景模型。',
  ].filter(Boolean)
  return parts.join('\n')
}

export function Scene3dStageModal({
  open,
  scene,
  hasUsableImage,
  projectName,
  settings = null,
  onClose,
  onUpdateScene,
  onOpenInMaterial3d,
}: Props) {
  const hasModel = Boolean(scene.model3dUrl)
  const [lightPreset, setLightPreset] = useState<LightPreset>('studio')
  const [autoRotate, setAutoRotate] = useState(false)
  const [loading3d, setLoading3d] = useState(false)
  const [error3d, setError3d] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [scultaBusy, setScultaBusy] = useState(false)
  const [scultaModelKey, setScultaModelKey] = useState<string>(() =>
    readStoredModelKey(SCULTA_MODEL_STORAGE_KEY),
  )
  const [statusMsg, setStatusMsg] = useState('')
  const [dragging, setDragging] = useState(false)
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50 })

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stageWrapRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<StageController | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const flashStatus = useCallback((msg: string) => {
    setStatusMsg(msg)
    window.setTimeout(() => {
      setStatusMsg((cur) => (cur === msg ? '' : cur))
    }, 3000)
  }, [])

  useEffect(() => {
    if (!open) return
    setUploadError('')
    setError3d('')
  }, [open, scene.id, scene.model3dUrl])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // 初始化与清理 BabylonJS 3D 场景展台
  useEffect(() => {
    if (!open || !scene.model3dUrl) return
    const canvas = canvasRef.current
    if (!canvas) return

    let disposed = false
    let localController: StageController | null = null
    setLoading3d(true)
    setError3d('')

    void (async () => {
      try {
        const [BABYLON] = await Promise.all([
          import('@babylonjs/core'),
          import('@babylonjs/loaders/glTF'),
        ])
        if (disposed) return

        const engine = new BABYLON.Engine(canvas, true, {
          preserveDrawingBuffer: true,
          stencil: true,
          antialias: true,
        })
        const babylonScene = new BABYLON.Scene(engine)
        babylonScene.clearColor = new BABYLON.Color4(0, 0, 0, 0)

        const camera = new BABYLON.ArcRotateCamera(
          's3d-cam',
          -Math.PI / 2.4,
          Math.PI / 2.6,
          6.5,
          new BABYLON.Vector3(0, 1.0, 0),
          babylonScene,
        )
        camera.attachControl(canvas, true)
        camera.wheelDeltaPercentage = 0.02
        camera.minZ = 0.05
        camera.lowerRadiusLimit = 0.5
        camera.upperRadiusLimit = 36
        camera.lowerBetaLimit = 0.1
        camera.upperBetaLimit = Math.PI / 1.92
        camera.panningSensibility = 600

        const hemi = new BABYLON.HemisphericLight('s3d-hemi', new BABYLON.Vector3(0, 1, 0), babylonScene)
        const keyLight = new BABYLON.DirectionalLight('s3d-key', new BABYLON.Vector3(-0.6, -1.0, -0.7), babylonScene)
        const fillLight = new BABYLON.DirectionalLight('s3d-fill', new BABYLON.Vector3(0.8, -0.4, -0.5), babylonScene)
        const rimLight = new BABYLON.DirectionalLight('s3d-rim', new BABYLON.Vector3(0.1, -0.4, 1.0), babylonScene)

        const applyLight = (preset: LightPreset) => {
          if (preset === 'studio') {
            hemi.intensity = 0.6
            hemi.diffuse = new BABYLON.Color3(0.95, 0.96, 1.0)
            hemi.groundColor = new BABYLON.Color3(0.2, 0.2, 0.24)
            keyLight.intensity = 1.3
            keyLight.diffuse = new BABYLON.Color3(1.0, 0.97, 0.93)
            fillLight.intensity = 0.55
            fillLight.diffuse = new BABYLON.Color3(0.82, 0.88, 1.0)
            rimLight.intensity = 0.85
            rimLight.diffuse = new BABYLON.Color3(0.85, 0.94, 1.0)
          } else if (preset === 'rim') {
            hemi.intensity = 0.28
            hemi.diffuse = new BABYLON.Color3(0.75, 0.82, 0.95)
            hemi.groundColor = new BABYLON.Color3(0.1, 0.1, 0.14)
            keyLight.intensity = 0.55
            keyLight.diffuse = new BABYLON.Color3(0.92, 0.95, 1.0)
            fillLight.intensity = 0.25
            fillLight.diffuse = new BABYLON.Color3(0.65, 0.78, 1.0)
            rimLight.intensity = 2.0
            rimLight.diffuse = new BABYLON.Color3(0.7, 0.95, 1.0)
          } else {
            hemi.intensity = 1.05
            hemi.diffuse = new BABYLON.Color3(1.0, 0.99, 0.96)
            hemi.groundColor = new BABYLON.Color3(0.32, 0.32, 0.35)
            keyLight.intensity = 0.85
            keyLight.diffuse = new BABYLON.Color3(1.0, 0.98, 0.94)
            fillLight.intensity = 0.45
            fillLight.diffuse = new BABYLON.Color3(0.94, 0.96, 1.0)
            rimLight.intensity = 0.35
            rimLight.diffuse = new BABYLON.Color3(1.0, 1.0, 1.0)
          }
        }
        applyLight(lightPreset)

        const disc = BABYLON.MeshBuilder.CreateDisc('s3d-floor', { radius: 4.5, tessellation: 64 }, babylonScene)
        disc.rotation.x = Math.PI / 2
        disc.position.y = -0.005
        disc.isPickable = false
        const floorMat = new BABYLON.StandardMaterial('s3d-floor-mat', babylonScene)
        floorMat.diffuseTexture = createRadialGridTexture(BABYLON, babylonScene)
        floorMat.emissiveColor = new BABYLON.Color3(0.45, 0.5, 0.55)
        floorMat.specularColor = BABYLON.Color3.Black()
        floorMat.backFaceCulling = false
        disc.material = floorMat

        const modelUrl = scene.model3dUrl!
        const cleanUrl = modelUrl.split('?')[0]
        const slashIdx = cleanUrl.lastIndexOf('/')
        const rootUrl = slashIdx >= 0 ? cleanUrl.slice(0, slashIdx + 1) : '/'
        const fileName = slashIdx >= 0 ? cleanUrl.slice(slashIdx + 1) : cleanUrl

        const result = await BABYLON.SceneLoader.ImportMeshAsync('', rootUrl, fileName, babylonScene)
        if (disposed) {
          engine.dispose()
          return
        }

        const rootNode = new BABYLON.TransformNode('s3d-model-root', babylonScene)
        for (const m of result.meshes) {
          if (!m.parent) m.parent = rootNode
        }

        rootNode.computeWorldMatrix(true)
        let min = new BABYLON.Vector3(Infinity, Infinity, Infinity)
        let max = new BABYLON.Vector3(-Infinity, -Infinity, -Infinity)
        let hasBounds = false
        for (const m of result.meshes) {
          if (m.getTotalVertices() <= 0) continue
          m.computeWorldMatrix(true)
          const b = m.getBoundingInfo().boundingBox
          min = BABYLON.Vector3.Minimize(min, b.minimumWorld)
          max = BABYLON.Vector3.Maximize(max, b.maximumWorld)
          hasBounds = true
        }

        let defaultRadius = 6.5
        let defaultTargetY = 1.0
        if (hasBounds) {
          const size = max.subtract(min)
          const maxDim = Math.max(size.x, size.y, size.z, 0.001)
          const scale = 4.2 / maxDim
          rootNode.scaling.setAll(scale)
          rootNode.computeWorldMatrix(true)

          let sMin = new BABYLON.Vector3(Infinity, Infinity, Infinity)
          let sMax = new BABYLON.Vector3(-Infinity, -Infinity, -Infinity)
          for (const m of result.meshes) {
            if (m.getTotalVertices() <= 0) continue
            m.computeWorldMatrix(true)
            const b = m.getBoundingInfo().boundingBox
            sMin = BABYLON.Vector3.Minimize(sMin, b.minimumWorld)
            sMax = BABYLON.Vector3.Maximize(sMax, b.maximumWorld)
          }
          const centerX = (sMin.x + sMax.x) / 2
          const centerZ = (sMin.z + sMax.z) / 2
          rootNode.position.x -= centerX
          rootNode.position.z -= centerZ
          rootNode.position.y -= sMin.y
          const finalH = Math.max(0.6, sMax.y - sMin.y)
          const finalSpan = Math.max(sMax.x - sMin.x, sMax.z - sMin.z, finalH)
          defaultTargetY = finalH * 0.45
          defaultRadius = Math.max(3.2, finalSpan * 1.45)
        }

        const resetView = () => {
          camera.alpha = -Math.PI / 2.4
          camera.beta = Math.PI / 2.6
          camera.radius = defaultRadius
          camera.target = new BABYLON.Vector3(0, defaultTargetY, 0)
        }
        resetView()

        let rotating = autoRotate
        let userDragging = false
        const onPointerDown = () => {
          userDragging = true
        }
        const onPointerUp = () => {
          userDragging = false
        }
        canvas.addEventListener('pointerdown', onPointerDown)
        window.addEventListener('pointerup', onPointerUp)

        engine.runRenderLoop(() => {
          if (rotating && !userDragging) {
            camera.alpha += 0.0035
          }
          babylonScene.render()
        })

        const onResize = () => engine.resize()
        window.addEventListener('resize', onResize)

        localController = {
          applyLight,
          setAutoRotate: (on: boolean) => {
            rotating = on
          },
          resetView,
          capturePngDataUrl: () => {
            babylonScene.render()
            const w = canvas.width
            const h = canvas.height
            if (!w || !h) return null
            const out = document.createElement('canvas')
            out.width = w
            out.height = h
            const ctx = out.getContext('2d')
            if (!ctx) return canvas.toDataURL('image/png')
            const bgColor = stageWrapRef.current
              ? getComputedStyle(stageWrapRef.current).backgroundColor
              : ''
            if (bgColor && bgColor !== 'rgba(0, 0, 0, 0)' && bgColor !== 'transparent') {
              ctx.fillStyle = bgColor
              ctx.fillRect(0, 0, w, h)
            }
            ctx.drawImage(canvas, 0, 0, w, h)
            return out.toDataURL('image/png')
          },
          dispose: () => {
            window.removeEventListener('resize', onResize)
            canvas.removeEventListener('pointerdown', onPointerDown)
            window.removeEventListener('pointerup', onPointerUp)
            babylonScene.dispose()
            engine.dispose()
          },
        }
        controllerRef.current = localController
        setLoading3d(false)
      } catch (e) {
        if (!disposed) {
          setError3d((e as Error).message || '3D 场景加载失败，请确认文件为有效 .glb / .gltf')
          setLoading3d(false)
        }
      }
    })()

    return () => {
      disposed = true
      controllerRef.current = null
      localController?.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scene.model3dUrl])

  useEffect(() => {
    controllerRef.current?.applyLight(lightPreset)
  }, [lightPreset])

  useEffect(() => {
    controllerRef.current?.setAutoRotate(autoRotate)
  }, [autoRotate])

  const handleModelFile = async (file: File) => {
    if (!projectName) {
      setUploadError('请先选择项目后再上传 3D 场景')
      return
    }
    setUploadError('')
    setUploading(true)
    try {
      const uploaded = await uploadSceneModel3d(file, projectName)
      onUpdateScene({ model3dUrl: uploaded.url })
      flashStatus('已绑定 3D 场景模型，可直接在场景三维导演台使用')
    } catch (e) {
      setUploadError((e as Error).message || '3D 场景上传失败')
    } finally {
      setUploading(false)
    }
  }

  const handleScultaGenerate = async () => {
    if (!projectName) {
      setUploadError('请先选择项目后再生成 3D 场景')
      return
    }
    setUploadError('')
    setScultaBusy(true)
    try {
      const prompt = buildScultaScenePrompt(scene)
      const resp = await fetch('/api/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: createScultaTimeoutSignal(),
        body: JSON.stringify({
          projectName,
          modelKey: scultaModelKey || undefined,
          messages: [{ role: 'user', content: prompt }],
          name: scene.name?.trim() || '3D 场景',
          referenceImageUrl: hasUsableImage && scene.image ? scene.image : undefined,
        }),
      })
      const data = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` }))
      if (!resp.ok || !data?.ok || !data?.url) {
        throw new Error(formatScultaError(data?.message, 'Sculta 生成 3D 场景失败'))
      }
      onUpdateScene({ model3dUrl: String(data.url) })
      flashStatus('Sculta 已生成 3D 场景并自动绑定')
    } catch (e: any) {
      setUploadError(formatScultaError(e, 'Sculta 生成 3D 场景失败'))
    } finally {
      setScultaBusy(false)
    }
  }

  const handleCaptureFrame = async () => {
    if (!controllerRef.current || !projectName) return
    setCapturing(true)
    try {
      const dataUrl = controllerRef.current.capturePngDataUrl()
      if (!dataUrl) throw new Error('未能读取当前 3D 画面')
      const url = await saveImageDataUrl(dataUrl, { project: projectName, prefix: 'scene-3d-frame' })
      const nextTakes = appendImageTake(scene.image, scene.imageTakes, url)
      onUpdateScene({
        image: scene.image || url,
        imageTakes: nextTakes,
      })
      flashStatus('已截帧并存入场景参考图与历史版本')
    } catch (e) {
      flashStatus((e as Error).message || '截帧保存失败')
    } finally {
      setCapturing(false)
    }
  }

  const handleUnbindModel = () => {
    onUpdateScene({ model3dUrl: undefined })
    flashStatus('已解绑 3D 场景模型')
  }

  const handleParallaxMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / Math.max(rect.width, 1)
    const y = (e.clientY - rect.top) / Math.max(rect.height, 1)
    const ry = (x - 0.5) * 16
    const rx = (0.5 - y) * 12
    setTilt({ rx, ry, gx: Math.round(x * 100), gy: Math.round(y * 100) })
  }

  if (!open) return null

  return (
    <div
      className="c3d-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${scene.name} 3D 场景`}
      onClick={onClose}
    >
      <div className="c3d-modal" onClick={(e) => e.stopPropagation()}>
        <header className="c3d-header">
          <div className="c3d-title-group">
            <Box size={15} />
            <span className="c3d-title">{scene.name} · 3D 场景</span>
            {hasModel ? <span className="c3d-badge">3D</span> : null}
          </div>

          <button
            type="button"
            className="c3d-close-btn"
            aria-label="关闭 3D 场景展台"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </header>

        <div className="c3d-body">
          {statusMsg ? <div className="c3d-status-toast">{statusMsg}</div> : null}

          {hasModel ? (
            <div className="c3d-stage-wrap" ref={stageWrapRef}>
              <canvas ref={canvasRef} className="c3d-canvas" />
              {loading3d ? (
                <div className="c3d-overlay-state">
                  <span className="spinner" />
                  <span>正在加载 3D 场景模型…</span>
                </div>
              ) : null}
              {error3d ? (
                <div className="c3d-overlay-state is-error">
                  <span>{error3d}</span>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    重新上传模型
                  </button>
                </div>
              ) : null}

              <div className="c3d-dock" role="toolbar" aria-label="3D 场景控制条">
                <div className="c3d-dock-group" role="group" aria-label="灯光预设">
                  <Sun size={13} />
                  {LIGHT_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`c3d-dock-btn${lightPreset === p.id ? ' is-active' : ''}`}
                      onClick={() => setLightPreset(p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <span className="c3d-dock-sep" />

                <div className="c3d-dock-group">
                  <button
                    type="button"
                    className={`c3d-dock-btn${autoRotate ? ' is-active' : ''}`}
                    onClick={() => setAutoRotate((v) => !v)}
                    title="开关自动旋转"
                  >
                    <RotateCw size={13} />
                    自动旋转
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    onClick={() => controllerRef.current?.resetView()}
                    title="重置相机机位"
                  >
                    <RefreshCw size={13} />
                    重置视角
                  </button>
                </div>

                <span className="c3d-dock-sep" />

                <div className="c3d-dock-group">
                  <button
                    type="button"
                    className="c3d-dock-btn is-primary"
                    disabled={loading3d || capturing}
                    onClick={() => void handleCaptureFrame()}
                    title="截取当前 3D 机位高清 PNG，存入场景参考图与历史版本"
                  >
                    <Camera size={13} />
                    {capturing ? '截帧中…' : '截帧存为场景参考图'}
                  </button>
                  {onOpenInMaterial3d && scene.model3dUrl ? (
                    <button
                      type="button"
                      className="c3d-dock-btn"
                      onClick={() => {
                        onClose()
                        onOpenInMaterial3d({ name: scene.name, url: scene.model3dUrl! })
                      }}
                      title="跳转到场景三维导演台，摆 3D 角色与机位书签"
                    >
                      <ExternalLink size={13} />
                      在场景三维导演台打开
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    title="更换 .glb / .gltf 场景模型"
                  >
                    <Upload size={13} />
                    {uploading ? '上传中…' : '更换模型'}
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    onClick={handleUnbindModel}
                    title="解绑当前 3D 场景模型"
                  >
                    <Trash2 size={13} />
                    解绑
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div
              className={`c3d-parallax-stage${dragging ? ' is-dragging' : ''}`}
              onMouseMove={handleParallaxMove}
              onMouseLeave={() => setTilt({ rx: 0, ry: 0, gx: 50, gy: 50 })}
              onDragOver={(e) => {
                e.preventDefault()
                setDragging(true)
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragging(false)
                const file = e.dataTransfer.files?.[0]
                if (file) void handleModelFile(file)
              }}
            >
              <div className="c3d-parallax-frame">
                {hasUsableImage && scene.image ? (
                  <div
                    className="c3d-parallax-card"
                    style={{
                      transform: `rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg)`,
                    }}
                  >
                    <img src={scene.image} alt={scene.name} />
                    <div
                      className="c3d-parallax-glare"
                      style={{
                        background: `radial-gradient(circle at ${tilt.gx}% ${tilt.gy}%, var(--accent-ink), transparent 62%)`,
                      }}
                    />
                  </div>
                ) : (
                  <div className="c3d-empty">
                    <Box size={32} />
                    <span>尚未绑定 3D 场景模型</span>
                  </div>
                )}
              </div>
              {hasUsableImage && scene.image ? <div className="c3d-parallax-floor" /> : null}

              <div className="c3d-upload-bar">
                <div className="c3d-sculta-row">
                  <div className="c3d-sculta-model">
                    <CapModelSelect
                      cap="text"
                      caps={['text', 'textPro']}
                      label="建模模型"
                      settings={settings}
                      value={scultaModelKey}
                      onChange={setScultaModelKey}
                      storageKey={SCULTA_MODEL_STORAGE_KEY}
                      compact
                    />
                  </div>
                  <button
                    type="button"
                    className="c3d-dock-btn is-primary"
                    disabled={scultaBusy || uploading}
                    onClick={() => void handleScultaGenerate()}
                  >
                    <Sparkles size={14} />
                    {scultaBusy ? 'Sculta 生成中…' : 'Sculta 一键生成 3D 场景'}
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    disabled={uploading || scultaBusy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} />
                    {uploading ? '上传中…' : '+ 上传 3D 场景（.glb / .gltf）'}
                  </button>
                </div>
                <span className="c3d-upload-hint">
                  支持 Sculta 一键生成或拖拽 .glb / .gltf 到此处（≤ 50MB），绑定后可截帧垫图并在「场景三维」导演台继续布景
                </span>
                {uploadError ? <span className="c3d-upload-error">{uploadError}</span> : null}
              </div>
            </div>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".glb,.gltf"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void handleModelFile(file)
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )
}
