import type { Camera, Engine, Scene } from '@babylonjs/core'

/** 捕获当前视口为 PNG Blob，供上传登记项目素材 */
export async function captureViewportPng(engine: Engine, camera: Camera): Promise<Blob> {
  const BABYLON = await import('@babylonjs/core')
  const size = engine.getRenderWidth()
  const height = engine.getRenderHeight()
  const dataUrl = await BABYLON.Tools.CreateScreenshotUsingRenderTargetAsync(engine, camera, {
    width: size,
    height,
    precision: 1,
  })
  const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1]! : dataUrl
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: 'image/png' })
}

/** 同步从 WebGL Canvas 截取 16:9 压缩缩略图（先强制 render 避免黑图） */
export function captureViewportThumbnail16x9(
  canvas: HTMLCanvasElement | null,
  scene?: Scene | null,
  targetWidth = 480,
): string | null {
  if (!canvas || canvas.width === 0 || canvas.height === 0) return null
  try {
    scene?.render()
    const targetHeight = Math.round((targetWidth * 9) / 16)
    const out = document.createElement('canvas')
    out.width = targetWidth
    out.height = targetHeight
    const ctx = out.getContext('2d')
    if (!ctx) return null
    const srcW = canvas.width
    const srcH = canvas.height
    const srcRatio = srcW / srcH
    const dstRatio = targetWidth / targetHeight
    let sx = 0
    let sy = 0
    let sw = srcW
    let sh = srcH
    if (srcRatio > dstRatio) {
      sw = srcH * dstRatio
      sx = (srcW - sw) / 2
    } else {
      sh = srcW / dstRatio
      sy = (srcH - sh) / 2
    }
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, targetWidth, targetHeight)
    return out.toDataURL('image/jpeg', 0.82)
  } catch {
    return null
  }
}

export async function blobToDataUrl(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  const bytes = new Uint8Array(buf)
  let bin = ''
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return `data:image/png;base64,${btoa(bin)}`
}