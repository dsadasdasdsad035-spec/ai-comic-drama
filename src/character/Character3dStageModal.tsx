import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Box,
  Camera,
  RefreshCw,
  RotateCw,
  Sparkles,
  Sun,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import type { CharacterSheet } from '../characters'
import { saveImageDataUrl, uploadCharacterModel3d, type AppSettings } from '../api'
import { appendImageTake } from '../assets/ImageTakesPills'
import { CapModelSelect, readStoredModelKey } from '../ModelSelect'
import { createScultaTimeoutSignal, formatScultaError } from '../scultaError'
import './character3dStage.css'

const SCULTA_MODEL_STORAGE_KEY = 'sculta-generate-model'

type LightPreset = 'studio' | 'rim' | 'natural'

const LIGHT_PRESETS: Array<{ id: LightPreset; label: string }> = [
  { id: 'studio', label: '摄影棚三点光' },
  { id: 'rim', label: '逆光轮廓' },
  { id: 'natural', label: '柔和自然光' },
]

type Props = {
  open: boolean
  character: CharacterSheet
  hasUsableImage: boolean
  projectName: string
  settings?: AppSettings | null
  onClose: () => void
  onUpdateCharacter: (patch: Partial<CharacterSheet>) => void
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
  scene: import('@babylonjs/core').Scene,
): import('@babylonjs/core').DynamicTexture {
  const size = 512
  const tex = new BABYLON.DynamicTexture('c3d-stage-grid', size, scene, true)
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

function buildScultaCharacterPrompt(character: CharacterSheet): string {
  const parts = [
    `请生成一个站立的 3D 风格化低模角色白模：${character.name || '未命名角色'}`,
    character.role?.trim() ? `角色定位：${character.role.trim()}` : '',
    character.lookCn?.trim() ? `外貌与服装：${character.lookCn.trim()}` : '',
    character.lookEn?.trim() ? `英文视觉描述：${character.lookEn.trim()}` : '',
    character.palette?.trim() ? `主色调配色：${character.palette.trim()}` : '',
    character.keywords?.length ? `标志性特征/配饰：${character.keywords.join('、')}` : '',
  ].filter(Boolean)
  return parts.join('\n')
}

export function Character3dStageModal({
  open,
  character,
  hasUsableImage,
  projectName,
  settings = null,
  onClose,
  onUpdateCharacter,
}: Props) {
  const hasModel = Boolean(character.model3dUrl)
  const [lightPreset, setLightPreset] = useState<LightPreset>('studio')
  const [autoRotate, setAutoRotate] = useState(true)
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

  // 2.5D 视差状态
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50 })

  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const stageWrapRef = useRef<HTMLDivElement | null>(null)
  const controllerRef = useRef<StageController | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const flashStatus = useCallback((msg: string) => {
    setStatusMsg(msg)
    window.setTimeout(() => {
      setStatusMsg((cur) => (cur === msg ? '' : cur))
    }, 2600)
  }, [])

  useEffect(() => {
    if (!open) return
    setUploadError('')
    setError3d('')
  }, [open, character.id, character.model3dUrl])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  // 初始化与清理 BabylonJS 3D 展台
  useEffect(() => {
    if (!open || !character.model3dUrl) return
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
        const scene = new BABYLON.Scene(engine)
        scene.clearColor = new BABYLON.Color4(0, 0, 0, 0)

        const camera = new BABYLON.ArcRotateCamera(
          'c3d-cam',
          -Math.PI / 2,
          Math.PI / 2.35,
          3.2,
          new BABYLON.Vector3(0, 0.9, 0),
          scene,
        )
        camera.attachControl(canvas, true)
        camera.wheelDeltaPercentage = 0.015
        camera.minZ = 0.05
        camera.lowerRadiusLimit = 0.8
        camera.upperRadiusLimit = 12
        camera.lowerBetaLimit = 0.15
        camera.upperBetaLimit = Math.PI / 1.95
        camera.panningSensibility = 1200

        // 三点光源组
        const hemi = new BABYLON.HemisphericLight('c3d-hemi', new BABYLON.Vector3(0, 1, 0), scene)
        const keyLight = new BABYLON.DirectionalLight('c3d-key', new BABYLON.Vector3(-0.6, -1.0, -0.7), scene)
        const fillLight = new BABYLON.DirectionalLight('c3d-fill', new BABYLON.Vector3(0.8, -0.4, -0.5), scene)
        const rimLight = new BABYLON.DirectionalLight('c3d-rim', new BABYLON.Vector3(0.1, -0.4, 1.0), scene)

        const applyLight = (preset: LightPreset) => {
          if (preset === 'studio') {
            hemi.intensity = 0.55
            hemi.diffuse = new BABYLON.Color3(0.95, 0.96, 1.0)
            hemi.groundColor = new BABYLON.Color3(0.18, 0.18, 0.22)
            keyLight.intensity = 1.35
            keyLight.diffuse = new BABYLON.Color3(1.0, 0.97, 0.93)
            fillLight.intensity = 0.55
            fillLight.diffuse = new BABYLON.Color3(0.82, 0.88, 1.0)
            rimLight.intensity = 0.9
            rimLight.diffuse = new BABYLON.Color3(0.85, 0.94, 1.0)
          } else if (preset === 'rim') {
            hemi.intensity = 0.26
            hemi.diffuse = new BABYLON.Color3(0.75, 0.82, 0.95)
            hemi.groundColor = new BABYLON.Color3(0.1, 0.1, 0.14)
            keyLight.intensity = 0.55
            keyLight.diffuse = new BABYLON.Color3(0.92, 0.95, 1.0)
            fillLight.intensity = 0.25
            fillLight.diffuse = new BABYLON.Color3(0.65, 0.78, 1.0)
            rimLight.intensity = 2.1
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

        // 柔和圆形展台地面网格
        const disc = BABYLON.MeshBuilder.CreateDisc('c3d-floor', { radius: 2.2, tessellation: 64 }, scene)
        disc.rotation.x = Math.PI / 2
        disc.position.y = 0
        disc.isPickable = false
        const floorMat = new BABYLON.StandardMaterial('c3d-floor-mat', scene)
        floorMat.diffuseTexture = createRadialGridTexture(BABYLON, scene)
        floorMat.emissiveColor = new BABYLON.Color3(0.45, 0.5, 0.55)
        floorMat.specularColor = BABYLON.Color3.Black()
        floorMat.backFaceCulling = false
        disc.material = floorMat

        const modelUrl = character.model3dUrl!
        const cleanUrl = modelUrl.split('?')[0]
        const slashIdx = cleanUrl.lastIndexOf('/')
        const rootUrl = slashIdx >= 0 ? cleanUrl.slice(0, slashIdx + 1) : '/'
        const fileName = slashIdx >= 0 ? cleanUrl.slice(slashIdx + 1) : cleanUrl
        const isVrm = cleanUrl.toLowerCase().endsWith('.vrm')

        const result = await BABYLON.SceneLoader.ImportMeshAsync(
          '',
          rootUrl,
          fileName,
          scene,
          undefined,
          isVrm ? '.glb' : undefined,
        )
        if (disposed) {
          engine.dispose()
          return
        }

        const rootNode = new BABYLON.TransformNode('c3d-model-root', scene)
        for (const m of result.meshes) {
          if (!m.parent) m.parent = rootNode
        }

        // 计算包围盒并归一化居中贴地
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

        let defaultRadius = 3.2
        let defaultTargetY = 0.9
        if (hasBounds) {
          const size = max.subtract(min)
          const maxDim = Math.max(size.x, size.y, size.z, 0.001)
          const scale = 1.8 / maxDim
          rootNode.scaling.setAll(scale)
          rootNode.computeWorldMatrix(true)

          // 重算缩放后的包围盒，精确居中并贴合 y = 0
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
          const finalHeight = Math.max(0.4, sMax.y - sMin.y)
          defaultTargetY = finalHeight * 0.5
          defaultRadius = Math.max(2.2, finalHeight * 1.75)
        }

        const resetView = () => {
          camera.alpha = -Math.PI / 2
          camera.beta = Math.PI / 2.35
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
            camera.alpha += 0.0045
          }
          scene.render()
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
            scene.render()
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
            scene.dispose()
            engine.dispose()
          },
        }
        controllerRef.current = localController
        setLoading3d(false)
      } catch (e) {
        if (!disposed) {
          setError3d((e as Error).message || '3D 模型加载失败，请确认文件为有效 .glb / .vrm')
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
  }, [open, character.model3dUrl])

  useEffect(() => {
    controllerRef.current?.applyLight(lightPreset)
  }, [lightPreset])

  useEffect(() => {
    controllerRef.current?.setAutoRotate(autoRotate)
  }, [autoRotate])

  const handleModelFile = async (file: File) => {
    if (!projectName) {
      setUploadError('请先选择项目后再上传 3D 模型')
      return
    }
    setUploadError('')
    setUploading(true)
    try {
      const uploaded = await uploadCharacterModel3d(file, projectName)
      onUpdateCharacter({ model3dUrl: uploaded.url })
      flashStatus('已绑定 3D 模型，并同步至场景三维角色库')
    } catch (e) {
      setUploadError((e as Error).message || '3D 模型上传失败')
    } finally {
      setUploading(false)
    }
  }

  const handleScultaGenerate = async () => {
    if (!projectName) {
      setUploadError('请先选择项目后再生成 3D 角色白模')
      return
    }
    setUploadError('')
    setScultaBusy(true)
    try {
      const prompt = buildScultaCharacterPrompt(character)
      const resp = await fetch('/api/sculta/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: createScultaTimeoutSignal(),
        body: JSON.stringify({
          projectName,
          subjectType: 'character',
          modelKey: scultaModelKey || undefined,
          messages: [{ role: 'user', content: prompt }],
          name: character.name?.trim() || '3D 角色白模',
          referenceImageUrl: hasUsableImage && character.image ? character.image : undefined,
        }),
      })
      const data = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` }))
      if (!resp.ok || !data?.ok || !data?.url) {
        throw new Error(formatScultaError(data?.message, 'Sculta 生成 3D 角色白模失败'))
      }
      onUpdateCharacter({ model3dUrl: String(data.url) })
      flashStatus('Sculta 已生成 3D 角色白模并同步至场景三维角色库')
    } catch (e: any) {
      setUploadError(formatScultaError(e, 'Sculta 生成 3D 角色白模失败'))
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
      const url = await saveImageDataUrl(dataUrl, { project: projectName, prefix: 'char-3d-frame' })
      const nextTakes = appendImageTake(character.image, character.imageTakes, url)
      const currentRefs = character.referenceImages ?? []
      const nextRefs = currentRefs.includes(url) ? currentRefs : [...currentRefs, url]
      onUpdateCharacter({
        image: character.image || url,
        imageTakes: nextTakes,
        referenceImages: nextRefs.slice(0, 8),
      })
      flashStatus('已截帧并存入角色参考图与历史版本')
    } catch (e) {
      flashStatus((e as Error).message || '截帧保存失败')
    } finally {
      setCapturing(false)
    }
  }

  const handleUnbindModel = () => {
    onUpdateCharacter({ model3dUrl: undefined })
    flashStatus('已解绑 3D 模型')
  }

  const handleParallaxMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = (e.clientX - rect.left) / Math.max(rect.width, 1)
    const y = (e.clientY - rect.top) / Math.max(rect.height, 1)
    const ry = (x - 0.5) * 18
    const rx = (0.5 - y) * 14
    setTilt({ rx, ry, gx: Math.round(x * 100), gy: Math.round(y * 100) })
  }

  if (!open) return null

  return (
    <div
      className="c3d-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${character.name} 3D 角色`}
      onClick={onClose}
    >
      <div className="c3d-modal" onClick={(e) => e.stopPropagation()}>
        <header className="c3d-header">
          <div className="c3d-title-group">
            <Box size={15} />
            <span className="c3d-title">{character.name} · 3D 角色</span>
            {hasModel ? <span className="c3d-badge">3D</span> : null}
          </div>

          <button
            type="button"
            className="c3d-close-btn"
            aria-label="关闭 3D 角色展台"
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
                  <span>正在加载 3D 角色模型…</span>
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

              <div className="c3d-dock" role="toolbar" aria-label="3D 展台控制条">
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
                    title="开关自动旋转展台"
                  >
                    <RotateCw size={13} />
                    自动旋转
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    onClick={() => controllerRef.current?.resetView()}
                    title="重置相机视角"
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
                    title="截取当前 3D 视角高清 PNG，存入角色参考图与历史版本"
                  >
                    <Camera size={13} />
                    {capturing ? '截帧中…' : '截帧存为参考图'}
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    title="更换 .glb / .vrm 模型"
                  >
                    <Upload size={13} />
                    {uploading ? '上传中…' : '更换模型'}
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    onClick={handleUnbindModel}
                    title="解绑当前 3D 模型"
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
                {hasUsableImage && character.image ? (
                  <div
                    className="c3d-parallax-card"
                    style={{
                      transform: `rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg)`,
                    }}
                  >
                    <img src={character.image} alt={character.name} />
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
                    <span>尚未绑定 3D 模型</span>
                  </div>
                )}
              </div>
              {hasUsableImage && character.image ? <div className="c3d-parallax-floor" /> : null}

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
                    {scultaBusy ? 'Sculta 生成中…' : 'Sculta 生成 3D 角色白模'}
                  </button>
                  <button
                    type="button"
                    className="c3d-dock-btn"
                    disabled={uploading || scultaBusy}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Upload size={14} />
                    {uploading ? '正在上传 3D 模型…' : '+ 上传 3D 模型（.glb / .vrm）'}
                  </button>
                </div>
                <span className="c3d-upload-hint">
                  支持 Sculta 一键生成风格化低模人偶，或拖拽 .glb / .vrm 到此处（≤ 50MB），自动同步到「场景三维」角色库
                </span>
                {uploadError ? <span className="c3d-upload-error">{uploadError}</span> : null}
              </div>
            </div>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".glb,.vrm"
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
