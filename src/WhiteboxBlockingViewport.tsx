import { useEffect, useRef, useState } from 'react'
import { Camera, Move, RotateCw, RotateCcw } from 'lucide-react'
import type { PrevisJson } from './whiteboxPrevis'
import { waitCanvasLayout } from './material3d/createEngine'

type Props = {
  previsJson: PrevisJson
  activeCharIndex: number
  onSelectCharIndex: (idx: number) => void
  onChangePrevisJson: (next: PrevisJson) => void
  disabled?: boolean
}

type TransformMode = 'move' | 'rotate'
type KeyframeTarget = 'start' | 'end'

/** Blender Z-up (x, y, z) -> BabylonJS Y-up (x, z, y) */
function blToBab(v: [number, number, number]): [number, number, number] {
  return [v[0], v[2], v[1]]
}

/** BabylonJS Y-up (x, y, z) -> Blender Z-up (x, z, y) */
function babToBl(x: number, y: number, z: number): [number, number, number] {
  const r = (n: number) => Math.round(n * 100) / 100
  return [r(x), r(z), r(Math.max(0, y))]
}

/** Blender Z-up yawDeg (0=+Y, CCW) -> BabylonJS Y-up rotY (rad, 0=+Z) */
function blYawToBabRotY(yawDeg: number): number {
  return (-yawDeg * Math.PI) / 180
}

/** BabylonJS Y-up rotY (rad) -> Blender Z-up yawDeg */
function babRotYToBlYaw(rotY: number): number {
  let deg = (-rotY * 180) / Math.PI
  deg = ((((deg + 180) % 360) + 360) % 360) - 180
  return Math.round(deg)
}

export default function WhiteboxBlockingViewport({
  previsJson,
  activeCharIndex,
  onSelectCharIndex,
  onChangePrevisJson,
  disabled = false,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [gizmoMode, setGizmoMode] = useState<TransformMode>('move')
  const [keyframeTarget, setKeyframeTarget] = useState<KeyframeTarget>('start')
  const [ready, setReady] = useState(false)
  const [statusTip, setStatusTip] = useState('')

  const previsRef = useRef(previsJson)
  previsRef.current = previsJson
  const activeCharRef = useRef(activeCharIndex)
  activeCharRef.current = activeCharIndex
  const keyframeTargetRef = useRef(keyframeTarget)
  keyframeTargetRef.current = keyframeTarget
  const gizmoModeRef = useRef(gizmoMode)
  gizmoModeRef.current = gizmoMode
  const onChangeRef = useRef(onChangePrevisJson)
  onChangeRef.current = onChangePrevisJson
  const onSelectCharRef = useRef(onSelectCharIndex)
  onSelectCharRef.current = onSelectCharIndex

  const hostRef = useRef<{
    BABYLON: typeof import('@babylonjs/core')
    engine: import('@babylonjs/core').Engine
    scene: import('@babylonjs/core').Scene
    camera: import('@babylonjs/core').ArcRotateCamera
    gizmo: import('@babylonjs/core').GizmoManager
    syncScene: () => void
    resetCamera: () => void
    captureCameraPos: () => { pos: [number, number, number]; lookAt: [number, number, number] }
    dispose: () => void
  } | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false

    const boot = async () => {
      await waitCanvasLayout(canvas)
      if (cancelled) return
      const BABYLON = await import('@babylonjs/core')
      if (cancelled) return

      const engine = new BABYLON.Engine(canvas, true, {
        preserveDrawingBuffer: true,
        stencil: false,
        adaptToDeviceRatio: true,
        doNotHandleContextLost: true,
      })
      const scene = new BABYLON.Scene(engine)
      scene.clearColor = new BABYLON.Color4(0.055, 0.062, 0.075, 1)

      const camera = new BABYLON.ArcRotateCamera(
        '__wb_cam',
        -Math.PI / 2,
        Math.PI / 2.6,
        5.8,
        new BABYLON.Vector3(0, 1.25, 0.4),
        scene,
      )
      camera.attachControl(canvas, true)
      camera.minZ = 0.05
      camera.maxZ = 120
      camera.lowerRadiusLimit = 1.0
      camera.upperRadiusLimit = 32
      camera.wheelPrecision = 24
      camera.panningSensibility = 240

      const hemi = new BABYLON.HemisphericLight('__wb_hemi', new BABYLON.Vector3(0.3, 1, -0.4), scene)
      hemi.intensity = 0.85
      const dir = new BABYLON.DirectionalLight('__wb_dir', new BABYLON.Vector3(-0.6, -1, 0.5), scene)
      dir.intensity = 0.75

      // 地面 + 1m 网格
      const floor = BABYLON.MeshBuilder.CreateGround('__wb_floor', { width: 22, height: 22 }, scene)
      const floorMat = new BABYLON.StandardMaterial('__wb_floor_mat', scene)
      floorMat.diffuseColor = new BABYLON.Color3(0.09, 0.1, 0.12)
      floorMat.specularColor = new BABYLON.Color3(0.02, 0.02, 0.02)
      floor.material = floorMat
      floor.isPickable = false

      const gridLines: import('@babylonjs/core').Vector3[][] = []
      for (let i = -8; i <= 8; i++) {
        gridLines.push([new BABYLON.Vector3(-8, 0.005, i), new BABYLON.Vector3(8, 0.005, i)])
        gridLines.push([new BABYLON.Vector3(i, 0.005, -8), new BABYLON.Vector3(i, 0.005, 8)])
      }
      const grid = BABYLON.MeshBuilder.CreateLineSystem('__wb_grid', { lines: gridLines }, scene)
      grid.color = new BABYLON.Color3(0.22, 0.25, 0.3)
      grid.isPickable = false

      const utilityLayer = new BABYLON.UtilityLayerRenderer(scene)
      const keepDepthLayer = new BABYLON.UtilityLayerRenderer(scene)
      const gizmo = new BABYLON.GizmoManager(scene, 1, utilityLayer, keepDepthLayer)
      gizmo.usePointerToAttachGizmos = false
      gizmo.positionGizmoEnabled = true
      gizmo.rotationGizmoEnabled = false
      gizmo.scaleGizmoEnabled = false

      let dynamicRoot = new BABYLON.TransformNode('__wb_dynamic', scene)
      let charNodes: import('@babylonjs/core').TransformNode[] = []

      const attachGizmoToActive = () => {
        const idx = activeCharRef.current
        const targetNode = charNodes[idx] || null
        const mode = gizmoModeRef.current
        gizmo.positionGizmoEnabled = mode === 'move'
        gizmo.rotationGizmoEnabled = mode === 'rotate'
        gizmo.scaleGizmoEnabled = false
        if (gizmo.gizmos.positionGizmo) {
          gizmo.gizmos.positionGizmo.yGizmo.isEnabled = false
        }
        if (gizmo.gizmos.rotationGizmo) {
          gizmo.gizmos.rotationGizmo.xGizmo.isEnabled = false
          gizmo.gizmos.rotationGizmo.zGizmo.isEnabled = false
        }
        gizmo.attachToNode(targetNode)
      }

      const commitNodeTransform = (node: import('@babylonjs/core').TransformNode) => {
        const idx = Number(node.metadata?.charIndex)
        if (!Number.isFinite(idx)) return
        const cur = previsRef.current
        if (!cur.characters[idx]) return
        const next: PrevisJson = JSON.parse(JSON.stringify(cur))
        const c = next.characters[idx]
        const blPos = babToBl(node.position.x, 0, node.position.z)
        const yaw = babRotYToBlYaw(node.rotation.y)
        if (keyframeTargetRef.current === 'start') {
          c.startPos = blPos
          c.startYawDeg = yaw
        } else {
          c.endPos = blPos
          c.endYawDeg = yaw
        }
        onChangeRef.current(next)
      }

      const wireGizmoDragEnd = () => {
        const posG = gizmo.gizmos.positionGizmo
        if (posG && !(posG as any).__wbWired) {
          ;(posG as any).__wbWired = true
          posG.onDragEndObservable.add(() => {
            const attached = gizmo.attachedNode as import('@babylonjs/core').TransformNode | null
            if (attached) commitNodeTransform(attached)
          })
        }
        const rotG = gizmo.gizmos.rotationGizmo
        if (rotG && !(rotG as any).__wbWired) {
          ;(rotG as any).__wbWired = true
          rotG.onDragEndObservable.add(() => {
            const attached = gizmo.attachedNode as import('@babylonjs/core').TransformNode | null
            if (attached) commitNodeTransform(attached)
          })
        }
      }

      const makeMat = (name: string, r: number, g: number, b: number, alpha = 1) => {
        const m = new BABYLON.StandardMaterial(name, scene)
        m.diffuseColor = new BABYLON.Color3(r, g, b)
        m.specularColor = new BABYLON.Color3(0.08, 0.08, 0.08)
        m.alpha = alpha
        return m
      }

      const addBox = (
        name: string,
        size: [number, number, number],
        blLoc: [number, number, number],
        mat: import('@babylonjs/core').StandardMaterial,
        parent: import('@babylonjs/core').TransformNode,
      ) => {
        const box = BABYLON.MeshBuilder.CreateBox(
          name,
          { width: size[0], depth: size[1], height: size[2] },
          scene,
        )
        const [bx, by, bz] = blToBab(blLoc)
        box.position.set(bx, by, bz)
        box.material = mat
        box.parent = parent
        box.isPickable = false
        return box
      }

      const syncScene = () => {
        gizmo.attachToNode(null)
        dynamicRoot.dispose()
        dynamicRoot = new BABYLON.TransformNode('__wb_dynamic', scene)
        charNodes = []

        const p = previsRef.current
        const wallMat = makeMat('__wb_wall', 0.2, 0.22, 0.26, 0.55)
        const propMat = makeMat('__wb_prop', 0.34, 0.37, 0.43, 0.85)
        const preset = p.scene?.preset || 'corridor'
        const props = p.scene?.props || []

        if (preset === 'corridor') {
          addBox('w_l', [0.2, 12, 3.0], [-2.6, 2.0, 1.5], wallMat, dynamicRoot)
          addBox('w_r', [0.2, 12, 3.0], [2.6, 2.0, 1.5], wallMat, dynamicRoot)
        } else if (preset === 'interior_rain' || preset === 'interior') {
          addBox('w_b', [9.5, 0.2, 3.2], [0, 4.8, 1.6], wallMat, dynamicRoot)
          addBox('w_l', [0.2, 8.5, 3.2], [-4.6, 0.5, 1.6], wallMat, dynamicRoot)
          addBox('c_bar', [2.8, 0.72, 1.05], [2.2, 2.5, 0.525], propMat, dynamicRoot)
        } else if (preset === 'street') {
          addBox('b_l', [2.4, 6.0, 5.0], [-4.2, 2.5, 2.5], wallMat, dynamicRoot)
          addBox('b_r', [2.4, 6.0, 4.5], [4.2, 2.5, 2.25], wallMat, dynamicRoot)
        } else if (preset === 'rooftop') {
          addBox('r_b', [9.4, 0.24, 1.1], [0, 4.2, 0.55], propMat, dynamicRoot)
        }

        if (props.includes('table')) addBox('p_table', [1.3, 0.75, 0.75], [-1.4, 1.2, 0.38], propMat, dynamicRoot)
        if (props.includes('chair')) addBox('p_chair', [0.46, 0.46, 0.85], [-1.4, 0.45, 0.42], propMat, dynamicRoot)
        if (props.includes('desk')) addBox('p_desk', [1.5, 0.72, 0.76], [0, 1.6, 0.38], propMat, dynamicRoot)
        if (props.includes('doorway') && preset !== 'corridor') {
          addBox('p_door_l', [0.18, 0.22, 2.2], [-0.55, 3.6, 1.1], propMat, dynamicRoot)
          addBox('p_door_r', [0.18, 0.22, 2.2], [0.55, 3.6, 1.1], propMat, dynamicRoot)
        }

        // 角色占位
        const chars = p.characters || []
        chars.forEach((c, idx) => {
          const isSelected = idx === activeCharRef.current
          const h = Math.max(1.35, Math.min(2.05, Number(c.height) || 1.72))
          const scale = h / 1.72
          const node = new BABYLON.TransformNode(`__wb_char_${idx}`, scene)
          node.parent = dynamicRoot
          node.metadata = { charIndex: idx }
          const pos = keyframeTargetRef.current === 'start' ? c.startPos : c.endPos
          const yaw = keyframeTargetRef.current === 'start' ? c.startYawDeg : c.endYawDeg
          const [bx, by, bz] = blToBab(pos)
          node.position.set(bx, by, bz)
          node.rotation.y = blYawToBabRotY(yaw)

          const bodyMat = makeMat(
            `__wb_cmat_${idx}`,
            isSelected ? 0.86 : 0.62,
            isSelected ? 0.9 : 0.66,
            isSelected ? 0.94 : 0.72,
          )
          const visorMat = makeMat(
            `__wb_vmat_${idx}`,
            idx % 2 === 0 ? 0.14 : 0.88,
            idx % 2 === 0 ? 0.78 : 0.62,
            idx % 2 === 0 ? 0.62 : 0.22,
          )
          visorMat.emissiveColor = visorMat.diffuseColor.scale(0.55)

          const body = BABYLON.MeshBuilder.CreateCylinder(
            `__wb_cbody_${idx}`,
            { diameterTop: 0.36 * scale, diameterBottom: 0.32 * scale, height: 1.32 * scale },
            scene,
          )
          body.position.y = 0.66 * scale
          body.material = bodyMat
          body.parent = node
          body.metadata = { charIndex: idx }

          const head = BABYLON.MeshBuilder.CreateSphere(
            `__wb_chead_${idx}`,
            { diameter: 0.24 * scale },
            scene,
          )
          head.position.y = 1.54 * scale
          head.material = bodyMat
          head.parent = node
          head.metadata = { charIndex: idx }

          // 朝向指示条（+Z 方向对应 Blender +Y）
          const visor = BABYLON.MeshBuilder.CreateBox(
            `__wb_cvisor_${idx}`,
            { width: 0.16 * scale, height: 0.04 * scale, depth: 0.08 * scale },
            scene,
          )
          visor.position.set(0, 1.55 * scale, 0.12 * scale)
          visor.material = visorMat
          visor.parent = node
          visor.metadata = { charIndex: idx }

          // 绘制角色起止位移虚线
          const [sx, sy, sz] = blToBab(c.startPos)
          const [ex, ey, ez] = blToBab(c.endPos)
          if (Math.hypot(ex - sx, ez - sz) > 0.05) {
            const pathLine = BABYLON.MeshBuilder.CreateLines(
              `__wb_cpath_${idx}`,
              { points: [new BABYLON.Vector3(sx, sy + 0.06, sz), new BABYLON.Vector3(ex, ey + 0.06, ez)] },
              scene,
            )
            pathLine.color = new BABYLON.Color3(0.35, 0.8, 0.7)
            pathLine.parent = dynamicRoot
            pathLine.isPickable = false
          }

          charNodes.push(node)
        })

        // 摄影机起止位置可视化
        const cam = p.camera || ({} as PrevisJson['camera'])
        const c0 = chars[0]
        const defaultLook: [number, number, number] = c0
          ? [(c0.startPos[0] + c0.endPos[0]) * 0.5, (c0.startPos[1] + c0.endPos[1]) * 0.5, 1.32]
          : [0, 0.4, 1.32]
        const lookAt = cam.lookAt || defaultLook
        const camStart = cam.startPos || [lookAt[0], lookAt[1] - 4.2, 1.5]
        const camEnd = cam.endPos || [lookAt[0], lookAt[1] - 2.6, 1.48]

        const makeCamMarker = (name: string, blPos: [number, number, number], r: number, g: number, b: number) => {
          const cone = BABYLON.MeshBuilder.CreateCylinder(
            name,
            { diameterTop: 0.04, diameterBottom: 0.34, height: 0.42, tessellation: 4 },
            scene,
          )
          const [cx, cy, cz] = blToBab(blPos)
          const [lx, ly, lz] = blToBab(lookAt)
          cone.position.set(cx, cy, cz)
          cone.lookAt(new BABYLON.Vector3(lx, ly, lz))
          cone.rotation.x += Math.PI / 2
          const m = makeMat(`${name}_mat`, r, g, b, 0.85)
          m.emissiveColor = new BABYLON.Color3(r * 0.4, g * 0.4, b * 0.4)
          cone.material = m
          cone.parent = dynamicRoot
          cone.isPickable = false
        }

        makeCamMarker('__wb_cam_start', camStart, 0.16, 0.78, 0.55)
        makeCamMarker('__wb_cam_end', camEnd, 0.92, 0.62, 0.2)

        const [csx, csy, csz] = blToBab(camStart)
        const [cex, cey, cez] = blToBab(camEnd)
        const camLine = BABYLON.MeshBuilder.CreateLines(
          '__wb_cam_path',
          { points: [new BABYLON.Vector3(csx, csy, csz), new BABYLON.Vector3(cex, cey, cez)] },
          scene,
        )
        camLine.color = new BABYLON.Color3(0.92, 0.72, 0.3)
        camLine.parent = dynamicRoot
        camLine.isPickable = false

        attachGizmoToActive()
        wireGizmoDragEnd()
      }

      const pointerObs = scene.onPointerObservable.add((pi) => {
        if (pi.type !== BABYLON.PointerEventTypes.POINTERDOWN) return
        const pick = scene.pick(scene.pointerX, scene.pointerY, (m) => m.metadata?.charIndex !== undefined)
        if (pick?.hit && pick.pickedMesh?.metadata?.charIndex !== undefined) {
          const idx = Number(pick.pickedMesh.metadata.charIndex)
          if (Number.isFinite(idx)) onSelectCharRef.current(idx)
        }
      })

      const resetCamera = () => {
        camera.alpha = -Math.PI / 2
        camera.beta = Math.PI / 2.6
        camera.radius = 5.8
        camera.target = new BABYLON.Vector3(0, 1.25, 0.4)
      }

      const captureCameraPos = () => {
        const p = camera.position
        const t = camera.target
        return {
          pos: babToBl(p.x, Math.max(0.25, p.y), p.z),
          lookAt: babToBl(t.x, Math.max(0.2, t.y), t.z),
        }
      }

      syncScene()
      engine.runRenderLoop(() => scene.render())
      const onResize = () => engine.resize()
      window.addEventListener('resize', onResize)

      hostRef.current = {
        BABYLON,
        engine,
        scene,
        camera,
        gizmo,
        syncScene,
        resetCamera,
        captureCameraPos,
        dispose: () => {
          window.removeEventListener('resize', onResize)
          scene.onPointerObservable.remove(pointerObs)
          gizmo.dispose()
          utilityLayer.dispose()
          keepDepthLayer.dispose()
          scene.dispose()
          engine.dispose()
        },
      }
      setReady(true)
    }

    void boot()
    return () => {
      cancelled = true
      hostRef.current?.dispose()
      hostRef.current = null
      setReady(false)
    }
  }, [])

  useEffect(() => {
    hostRef.current?.syncScene()
  }, [previsJson, activeCharIndex, gizmoMode, keyframeTarget])

  const handleSetCamPos = (which: 'start' | 'end') => {
    const h = hostRef.current
    if (!h) return
    const { pos, lookAt } = h.captureCameraPos()
    const next: PrevisJson = JSON.parse(JSON.stringify(previsJson))
    next.camera = {
      ...next.camera,
      lookAt,
      ...(which === 'start' ? { startPos: pos } : { endPos: pos }),
    }
    if (which === 'start' && !next.camera.endPos) {
      next.camera.endPos = [...pos]
    } else if (which === 'end' && !next.camera.startPos) {
      next.camera.startPos = [...pos]
    }
    onChangePrevisJson(next)
    setStatusTip(which === 'start' ? '已记录起始机位' : '已记录结束机位')
    window.setTimeout(() => setStatusTip(''), 1800)
  }

  return (
    <div className="wba-3d-wrap" data-wba-blocking-3d>
      <canvas ref={canvasRef} className="wba-3d-canvas" />

      {!ready ? <div className="wba-3d-loading">正在初始化 3D 交互摆位视口…</div> : null}

      <div className="wba-3d-hud-top">
        <span className="wba-3d-badge">
          {keyframeTarget === 'start' ? '编辑起位' : '编辑止位'} · 角色 #{activeCharIndex + 1}
        </span>
        {statusTip ? <span className="wba-3d-tip">{statusTip}</span> : null}
      </div>

      <div className="wba-3d-toolbar">
        <div className="wba-3d-seg">
          <button
            type="button"
            className={`wba-3d-btn ${keyframeTarget === 'start' ? 'is-on' : ''}`}
            disabled={disabled}
            onClick={() => setKeyframeTarget('start')}
          >
            起位
          </button>
          <button
            type="button"
            className={`wba-3d-btn ${keyframeTarget === 'end' ? 'is-on' : ''}`}
            disabled={disabled}
            onClick={() => setKeyframeTarget('end')}
          >
            止位
          </button>
        </div>

        <div className="wba-3d-seg">
          <button
            type="button"
            className={`wba-3d-btn ${gizmoMode === 'move' ? 'is-on' : ''}`}
            disabled={disabled}
            onClick={() => setGizmoMode('move')}
            title="拖拽移动角色站位"
          >
            <Move size={12} aria-hidden="true" />
            移动
          </button>
          <button
            type="button"
            className={`wba-3d-btn ${gizmoMode === 'rotate' ? 'is-on' : ''}`}
            disabled={disabled}
            onClick={() => setGizmoMode('rotate')}
            title="拖拽旋转角色朝向"
          >
            <RotateCw size={12} aria-hidden="true" />
            朝向
          </button>
        </div>

        <div className="wba-3d-actions">
          <button
            type="button"
            className="wba-3d-action-btn"
            disabled={disabled}
            onClick={() => handleSetCamPos('start')}
            data-wba-set-cam-start
          >
            <Camera size={12} aria-hidden="true" />
            设为起始机位
          </button>
          <button
            type="button"
            className="wba-3d-action-btn"
            disabled={disabled}
            onClick={() => handleSetCamPos('end')}
            data-wba-set-cam-end
          >
            <Camera size={12} aria-hidden="true" />
            设为结束机位
          </button>
          <button
            type="button"
            className="wba-3d-action-btn"
            disabled={disabled}
            onClick={() => hostRef.current?.resetCamera()}
            title="重置 3D 观察视角"
          >
            <RotateCcw size={12} aria-hidden="true" />
            重置视角
          </button>
        </div>
      </div>
    </div>
  )
}
