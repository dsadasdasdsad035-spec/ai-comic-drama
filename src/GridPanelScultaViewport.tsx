import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import {
  ArcRotateCamera,
  Color3,
  Color4,
  DirectionalLight,
  Engine,
  HemisphericLight,
  MeshBuilder,
  Scene,
  SceneLoader,
  Vector3,
} from '@babylonjs/core'
import '@babylonjs/loaders/glTF'

export type GridPanelScultaViewportHandle = {
  captureSnapshot: () => string | null
}

export type GridPanelScultaViewportProps = {
  glbUrl: string
  focalId: string
  pitchDeg: number
  position: 'left' | 'center' | 'right'
  yawOffsetDeg: number
  interactive: boolean
  resetToken: number
  onLoadError?: (msg: string) => void
}

function focalIdToFovAndDistFactor(focalId: string): { fov: number; distFactor: number } {
  switch (focalId) {
    case '24mm':
    case 'wide':
      return { fov: 1.05, distFactor: 1.25 }
    case '50mm':
      return { fov: 0.65, distFactor: 0.92 }
    case '85mm':
      return { fov: 0.46, distFactor: 0.72 }
    case '35mm':
    default:
      return { fov: 0.82, distFactor: 1.05 }
  }
}

function buildDarkGrid(scene: Scene, yLevel: number, extent: number): void {
  const half = Math.max(4, Math.ceil(extent))
  const step = Math.max(0.5, Math.round((half / 8) * 2) / 2)
  const lines: Vector3[][] = []
  for (let i = -half; i <= half + 0.001; i += step) {
    lines.push([new Vector3(i, yLevel, -half), new Vector3(i, yLevel, half)])
    lines.push([new Vector3(-half, yLevel, i), new Vector3(half, yLevel, i)])
  }
  const grid = MeshBuilder.CreateLineSystem('sculta-ground-grid', { lines }, scene)
  grid.color = new Color3(0.22, 0.26, 0.34)
  grid.alpha = 0.45
  grid.isPickable = false
}

export const GridPanelScultaViewport = forwardRef<
  GridPanelScultaViewportHandle,
  GridPanelScultaViewportProps
>(function GridPanelScultaViewport(
  { glbUrl, focalId, pitchDeg, position, yawOffsetDeg, interactive, resetToken, onLoadError },
  ref,
) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const engineRef = useRef<Engine | null>(null)
  const sceneRef = useRef<Scene | null>(null)
  const cameraRef = useRef<ArcRotateCamera | null>(null)
  const boundsRef = useRef<{ center: Vector3; radius: number }>({
    center: new Vector3(0, 0.8, 0),
    radius: 3.5,
  })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  useImperativeHandle(ref, () => ({
    captureSnapshot: () => {
      const canvas = canvasRef.current
      const scene = sceneRef.current
      const engine = engineRef.current
      if (!canvas || !scene || !engine) return null
      try {
        scene.render()
        return canvas.toDataURL('image/png')
      } catch {
        return null
      }
    },
  }))

  // 初始化 Babylon 引擎、场景与加载 GLB 模型
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !glbUrl) return

    let disposed = false
    setLoading(true)
    setLoadError('')

    const engine = new Engine(canvas, true, {
      preserveDrawingBuffer: true,
      stencil: true,
      antialias: true,
    })
    engineRef.current = engine

    const scene = new Scene(engine)
    scene.clearColor = new Color4(0.06, 0.07, 0.09, 1)
    sceneRef.current = scene

    const camera = new ArcRotateCamera(
      'sculta-camera',
      -Math.PI / 2,
      Math.PI / 2.25,
      6,
      new Vector3(0, 0.8, 0),
      scene,
    )
    camera.minZ = 0.05
    camera.maxZ = 500
    camera.wheelPrecision = 24
    camera.panningSensibility = 450
    camera.lowerBetaLimit = 0.12
    camera.upperBetaLimit = Math.PI - 0.12
    camera.lowerRadiusLimit = 0.4
    cameraRef.current = camera

    const hemi = new HemisphericLight('sculta-hemi', new Vector3(0, 1, 0.2), scene)
    hemi.intensity = 0.85
    hemi.groundColor = new Color3(0.14, 0.16, 0.2)

    const dir = new DirectionalLight('sculta-dir', new Vector3(-0.6, -1.0, -0.5).normalize(), scene)
    dir.position = new Vector3(6, 10, 6)
    dir.intensity = 1.15

    const fill = new DirectionalLight('sculta-fill', new Vector3(0.7, -0.4, 0.6).normalize(), scene)
    fill.intensity = 0.4

    engine.runRenderLoop(() => {
      if (!disposed) {
        scene.render()
      }
    })

    const onResize = () => engine.resize()
    window.addEventListener('resize', onResize)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => engine.resize()) : null
    ro?.observe(canvas)

    SceneLoader.ImportMeshAsync('', '', glbUrl, scene, undefined, '.glb')
      .then((result) => {
        if (disposed) return
        let minVec = new Vector3(Infinity, Infinity, Infinity)
        let maxVec = new Vector3(-Infinity, -Infinity, -Infinity)
        let hasMesh = false

        for (const m of result.meshes) {
          m.computeWorldMatrix(true)
          const bi = m.getBoundingInfo()
          if (!bi || !m.getTotalVertices()) continue
          hasMesh = true
          minVec = Vector3.Minimize(minVec, bi.boundingBox.minimumWorld)
          maxVec = Vector3.Maximize(maxVec, bi.boundingBox.maximumWorld)
        }

        if (hasMesh) {
          const center = minVec.add(maxVec).scale(0.5)
          const size = maxVec.subtract(minVec)
          const radius = Math.max(0.5, size.length() * 0.65)
          boundsRef.current = { center, radius }
          buildDarkGrid(scene, minVec.y - 0.01, Math.max(size.x, size.z, 4))

          const { fov, distFactor } = focalIdToFovAndDistFactor(focalId)
          camera.fov = fov
          const posOffset = position === 'left' ? radius * 0.25 : position === 'right' ? -radius * 0.25 : 0
          camera.setTarget(new Vector3(center.x + posOffset, center.y, center.z))
          camera.alpha = -Math.PI / 2 + (yawOffsetDeg * Math.PI) / 180
          camera.beta = Math.max(0.18, Math.min(Math.PI - 0.18, Math.PI / 2 - (pitchDeg * Math.PI) / 180))
          camera.radius = Math.max(0.8, radius * 2.1 * distFactor)
        } else {
          buildDarkGrid(scene, 0, 6)
        }
        setLoading(false)
      })
      .catch((err: unknown) => {
        if (disposed) return
        const msg = err instanceof Error ? err.message : String(err || '加载 3D GLB 模型失败')
        setLoadError(msg)
        setLoading(false)
        onLoadError?.(msg)
      })

    return () => {
      disposed = true
      window.removeEventListener('resize', onResize)
      ro?.disconnect()
      camera.detachControl()
      scene.dispose()
      engine.dispose()
      engineRef.current = null
      sceneRef.current = null
      cameraRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glbUrl])

  // 鼠标自由机位交互开关（标注/框选工具时不抢占指针）
  useEffect(() => {
    const canvas = canvasRef.current
    const camera = cameraRef.current
    if (!canvas || !camera) return
    if (interactive) {
      camera.attachControl(canvas, true)
    } else {
      camera.detachControl()
    }
  }, [interactive, glbUrl])

  // 右侧「景别与焦段」「仰俯机位微调」「人物站位」「重置视角」实时联动 3D 摄像机
  useEffect(() => {
    const camera = cameraRef.current
    if (!camera) return
    const { center, radius } = boundsRef.current
    const { fov, distFactor } = focalIdToFovAndDistFactor(focalId)
    camera.fov = fov
    const posOffset = position === 'left' ? radius * 0.25 : position === 'right' ? -radius * 0.25 : 0
    camera.setTarget(new Vector3(center.x + posOffset, center.y, center.z))
    camera.alpha = -Math.PI / 2 + (yawOffsetDeg * Math.PI) / 180
    camera.beta = Math.max(0.18, Math.min(Math.PI - 0.18, Math.PI / 2 - (pitchDeg * Math.PI) / 180))
    camera.radius = Math.max(0.8, radius * 2.1 * distFactor)
  }, [focalId, pitchDeg, position, yawOffsetDeg, resetToken])

  return (
    <div
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 1,
        pointerEvents: interactive ? 'auto' : 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          outline: 'none',
          cursor: interactive ? 'grab' : 'default',
        }}
      />
      {loading && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'var(--bg-overlay)',
            color: 'var(--text-secondary)',
            fontSize: 12,
            pointerEvents: 'none',
          }}
        >
          正在加载 3D GLB 模型…
        </div>
      )}
      {loadError && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 16,
            background: 'var(--bg-overlay)',
            color: 'var(--danger)',
            fontSize: 12,
            textAlign: 'center',
            pointerEvents: 'none',
          }}
        >
          3D 模型加载失败：{loadError}
        </div>
      )}
    </div>
  )
})
