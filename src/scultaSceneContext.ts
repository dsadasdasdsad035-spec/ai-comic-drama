export type ScultaPartMeta = {
  name: string
  bbox: { min: number[]; max: number[]; size: number[] }
  center: number[]
}

export type ScultaGeometryMeta = {
  coordSystem: string
  bbox: { min: number[]; max: number[]; size: number[] }
  center: number[]
  parts: ScultaPartMeta[]
  codeHash: string
  byteLength?: number
  engine?: 'cli' | 'wasm'
  engineVersion?: string | null
}

export type ScultaModelAssetInput = {
  key: string
  label?: string
  url: string
  meta?: ScultaGeometryMeta
}

export type CharacterPlaceholderInput = {
  key: string
  label?: string
  url?: string
  height?: number
}

/**
 * 拼装注入给 Blender 运镜代码生成 / 聊天改写的静态 3D 模型与角色占位上下文。
 */
export function buildScultaCameraPromptContext(
  models: ScultaModelAssetInput[],
  characters: CharacterPlaceholderInput[] = [],
): string {
  const validModels = (models || []).filter((m) => m && m.key && m.url)
  const validChars = (characters || []).filter((c) => c && c.key)
  if (!validModels.length && !validChars.length) return ''

  const lines: string[] = [
    '## 已选 3D 静态模型与角色占位（统一坐标系：1 unit = 1m，Z=0 为地面）',
    '请直接调用 ctx.load_model(key, ...) 与 ctx.place_character(key, ...) 复用以下资产，专注编写角色站位/走位、灯光与相机运镜，不要从零手写已有场景几何体。',
  ]

  if (validModels.length) {
    lines.push('', '### 静态模型资产（Sculta .glb）')
    for (const m of validModels) {
      const label = m.label ? `（${m.label}）` : ''
      const bbox = m.meta?.bbox
      const center = m.meta?.center
      const sizeStr = bbox ? `尺寸 ${bbox.size.join(' × ')}m，范围 min=${JSON.stringify(bbox.min)} max=${JSON.stringify(bbox.max)}` : '尺寸未知'
      const centerStr = center ? `，中心 ${JSON.stringify(center)}` : ''
      lines.push(`- key=\`${m.key}\`${label}：${sizeStr}${centerStr}`)
      const parts = m.meta?.parts || []
      if (parts.length) {
        const partSummary = parts
          .slice(0, 12)
          .map((p) => `${p.name}(center=${JSON.stringify(p.center)}, size=${JSON.stringify(p.bbox.size)})`)
          .join('；')
        lines.push(`  - 部件：${partSummary}`)
      }
    }
  }

  if (validChars.length) {
    lines.push('', '### 角色占位体')
    for (const c of validChars) {
      const label = c.label ? `（${c.label}）` : ''
      const h = Number(c.height) > 0 ? Number(c.height) : 1.7
      const source = c.url ? 'CC0 人形库' : '默认身高占位体'
      lines.push(`- key=\`${c.key}\`${label}：身高 ${h}m，来源=${source}，调用 ctx.place_character("${c.key}", location=(x, y, 0), rotation_z=rad)`)
    }
  }

  return lines.join('\n')
}

/**
 * 将已选 Sculta 静态模型与角色占位转为可参与 sceneCodeFingerprint 的资产摘要。
 * 当项目级静态模型重新编译（codeHash 变化）时，依赖它的镜头指纹会自动变化并标为过期。
 */
export function scultaInputsToFingerprintAssets(
  models: ScultaModelAssetInput[],
  characters: CharacterPlaceholderInput[] = [],
): { key: string; kind: 'model' | 'character-rig'; contentHash: string }[] {
  const out: { key: string; kind: 'model' | 'character-rig'; contentHash: string }[] = []
  for (const m of models || []) {
    if (!m?.key) continue
    out.push({
      key: m.key,
      kind: 'model',
      contentHash: String(m.meta?.codeHash || m.url || ''),
    })
  }
  for (const c of characters || []) {
    if (!c?.key) continue
    const h = Number(c.height) > 0 ? Number(c.height) : 1.7
    out.push({
      key: c.key,
      kind: 'character-rig',
      contentHash: `${c.url || 'placeholder'}:${h.toFixed(2)}`,
    })
  }
  return out
}
