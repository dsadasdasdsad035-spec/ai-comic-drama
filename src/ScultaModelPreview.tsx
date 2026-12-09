import React, { useEffect, useRef, useState } from 'react'

type MeshData = {
  positions: Float32Array
  indices: Uint32Array | null
  center: [number, number, number]
  radius: number
}

function parseGlbMeshes(buf: ArrayBuffer): MeshData | null {
  if (buf.byteLength < 20) return null
  const view = new DataView(buf)
  if (view.getUint32(0, true) !== 0x46546c67) return null
  const jsonLen = view.getUint32(12, true)
  if (view.getUint32(16, true) !== 0x4e4f534a) return null
  const gltf = JSON.parse(new TextDecoder('utf-8').decode(new Uint8Array(buf, 20, jsonLen)))

  const binOffset = 20 + jsonLen
  let binStart = 0
  if (binOffset + 8 <= buf.byteLength && view.getUint32(binOffset + 4, true) === 0x004e4942) {
    binStart = binOffset + 8
  }

  const bufferViews = Array.isArray(gltf.bufferViews) ? gltf.bufferViews : []
  const accessors = Array.isArray(gltf.accessors) ? gltf.accessors : []
  const meshes = Array.isArray(gltf.meshes) ? gltf.meshes : []

  const allPos: number[] = []
  const allIdx: number[] = []
  let vertexBase = 0

  for (const mesh of meshes) {
    for (const prim of mesh.primitives || []) {
      const posIdx = prim?.attributes?.POSITION
      if (posIdx == null) continue
      const posAcc = accessors[posIdx]
      const posBv = bufferViews[posAcc?.bufferView]
      if (!posAcc || !posBv) continue
      const offset = binStart + (posBv.byteOffset || 0) + (posAcc.byteOffset || 0)
      const stride = posBv.byteStride || 12
      const count = posAcc.count || 0
      for (let i = 0; i < count; i++) {
        const p = offset + i * stride
        allPos.push(view.getFloat32(p, true), view.getFloat32(p + 4, true), view.getFloat32(p + 8, true))
      }

      if (prim.indices != null) {
        const idxAcc = accessors[prim.indices]
        const idxBv = bufferViews[idxAcc?.bufferView]
        if (idxAcc && idxBv) {
          const iOff = binStart + (idxBv.byteOffset || 0) + (idxAcc.byteOffset || 0)
          const iCount = idxAcc.count || 0
          for (let i = 0; i < iCount; i++) {
            let v = 0
            if (idxAcc.componentType === 5123) v = view.getUint16(iOff + i * 2, true)
            else if (idxAcc.componentType === 5125) v = view.getUint32(iOff + i * 4, true)
            else if (idxAcc.componentType === 5121) v = view.getUint8(iOff + i)
            allIdx.push(vertexBase + v)
          }
        }
      } else {
        for (let i = 0; i < count; i++) allIdx.push(vertexBase + i)
      }
      vertexBase += count
    }
  }

  if (!allPos.length) return null
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < allPos.length; i += 3) {
    const x = allPos[i], y = allPos[i + 1], z = allPos[i + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const cx = (minX + maxX) / 2
  const cy = (minY + maxY) / 2
  const cz = (minZ + maxZ) / 2
  const radius = Math.max(0.01, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) / 2)

  return {
    positions: new Float32Array(allPos),
    indices: allIdx.length ? new Uint32Array(allIdx) : null,
    center: [cx, cy, cz],
    radius,
  }
}

export type ScultaModelPreviewProps = {
  url?: string
  width?: number
  height?: number
  className?: string
}

export const ScultaModelPreview: React.FC<ScultaModelPreviewProps> = ({
  url,
  width = 360,
  height = 240,
  className = '',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [mesh, setMesh] = useState<MeshData | null>(null)
  const [error, setError] = useState<string>('')
  const [yaw, setYaw] = useState<number>(0.65)
  const [pitch, setPitch] = useState<number>(0.42)
  const [zoom, setZoom] = useState<number>(1.0)
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null)

  useEffect(() => {
    if (!url) {
      setMesh(null)
      setError('')
      return
    }
    let cancelled = false
    setError('')
    fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`加载模型失败 (${r.status})`)
        return r.arrayBuffer()
      })
      .then((buf) => {
        if (cancelled) return
        const parsed = parseGlbMeshes(buf)
        if (!parsed) throw new Error('无法解析 .glb 几何数据')
        setMesh(parsed)
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || '预览失败')
      })
    return () => {
      cancelled = true
    }
  }, [url])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    ctx.fillStyle = '#181a20'
    ctx.fillRect(0, 0, width, height)

    if (!mesh) return

    const { positions, indices, center, radius } = mesh
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
    const cosP = Math.cos(pitch), sinP = Math.sin(pitch)
    const scale = (Math.min(width, height) * 0.42 * zoom) / radius
    const halfW = width / 2
    const halfH = height / 2

    const project = (idx: number): [number, number, number] => {
      const x0 = positions[idx * 3] - center[0]
      const y0 = positions[idx * 3 + 1] - center[1]
      const z0 = positions[idx * 3 + 2] - center[2]
      const x1 = x0 * cosY + z0 * sinY
      const z1 = -x0 * sinY + z0 * cosY
      const y2 = y0 * cosP - z1 * sinP
      const z2 = y0 * sinP + z1 * cosP
      return [halfW + x1 * scale, halfH - y2 * scale, z2]
    }

    const triCount = indices ? Math.floor(indices.length / 3) : Math.floor(positions.length / 9)
    const tris: { p0: [number, number, number]; p1: [number, number, number]; p2: [number, number, number]; depth: number; shade: number }[] = []

    for (let t = 0; t < triCount; t++) {
      const i0 = indices ? indices[t * 3] : t * 3
      const i1 = indices ? indices[t * 3 + 1] : t * 3 + 1
      const i2 = indices ? indices[t * 3 + 2] : t * 3 + 2
      const p0 = project(i0)
      const p1 = project(i1)
      const p2 = project(i2)
      const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2]
      const bx = p2[0] - p0[0], by = p2[1] - p0[1], bz = p2[2] - p0[2]
      const nz = ax * by - ay * bx
      if (nz > 0) continue // backface cull
      const nx = ay * bz - az * by
      const ny = az * bx - ax * bz
      const len = Math.hypot(nx, ny, nz) || 1
      const shade = Math.max(0.22, Math.min(1, (-nz / len) * 0.75 + 0.25))
      tris.push({ p0, p1, p2, depth: (p0[2] + p1[2] + p2[2]) / 3, shade })
    }

    tris.sort((a, b) => a.depth - b.depth)
    for (const tri of tris) {
      const g = Math.round(90 + tri.shade * 130)
      ctx.fillStyle = `rgb(${g}, ${Math.min(255, g + 8)}, ${Math.min(255, g + 18)})`
      ctx.strokeStyle = 'rgba(20, 24, 32, 0.35)'
      ctx.lineWidth = 0.6
      ctx.beginPath()
      ctx.moveTo(tri.p0[0], tri.p0[1])
      ctx.lineTo(tri.p1[0], tri.p1[1])
      ctx.lineTo(tri.p2[0], tri.p2[1])
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
    }
  }, [mesh, yaw, pitch, zoom, width, height])

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { x: e.clientX, y: e.clientY, yaw, pitch }
  }
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragRef.current) return
    const dx = e.clientX - dragRef.current.x
    const dy = e.clientY - dragRef.current.y
    setYaw(dragRef.current.yaw + dx * 0.01)
    setPitch(Math.max(-1.4, Math.min(1.4, dragRef.current.pitch + dy * 0.01)))
  }
  const onPointerUp = () => {
    dragRef.current = null
  }
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault()
    setZoom((z) => Math.max(0.3, Math.min(4.0, z * (e.deltaY > 0 ? 0.92 : 1.08))))
  }

  return (
    <div className={`relative select-none rounded overflow-hidden border border-white/10 ${className}`} style={{ width, height }}>
      <canvas
        ref={canvasRef}
        width={width}
        height={height}
        className="block cursor-grab active:cursor-grabbing"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onWheel={onWheel}
      />
      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-xs text-red-300 px-3 text-center">
          {error}
        </div>
      )}
      {!url && !error && (
        <div className="absolute inset-0 flex items-center justify-center text-xs text-white/50">
          编译后在此交互预览 3D 模型
        </div>
      )}
      <button
        type="button"
        onClick={() => {
          setYaw(0.65)
          setPitch(0.42)
          setZoom(1.0)
        }}
        className="absolute right-2 bottom-2 px-2 py-0.5 text-[11px] rounded bg-black/60 text-white/80 hover:bg-black/80"
      >
        重置视角
      </button>
    </div>
  )
}
