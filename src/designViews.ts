import type { DesignKind, DesignSheet, DesignSubtype, PropSubtype, SceneSubtype } from './api'

export type DesignViewDef = {
  key: string
  label: string
  hint: string
  ratio: '16:9' | '1:1'
  promptSuffix: string
}

export type DesignSubtypeSpec = {
  subtype: DesignSubtype
  kind: DesignKind
  label: string
  purpose: string
  mainView: {
    label: string
    hint: string
    ratio: '16:9' | '1:1'
    promptSuffix: string
  }
  views: readonly DesignViewDef[]
}

export const SCENE_SUBTYPES: readonly SceneSubtype[] = ['general', 'exterior', 'interior']
export const PROP_SUBTYPES: readonly PropSubtype[] = ['core', 'normal']

export const DESIGN_SUBTYPE_SPECS: Record<DesignSubtype, DesignSubtypeSpec> = {
  general: {
    subtype: 'general',
    kind: 'scene',
    label: '一般大场景',
    purpose: '统一环境氛围、色调与远近景关系',
    mainView: {
      label: '定场全景图',
      hint: '建立环境氛围、色调与远近景关系',
      ratio: '16:9',
      promptSuffix:
        'empty scene plate, no people, no characters, establishing panoramic wide shot, ' +
        'unified atmosphere, color palette, clear foreground midground and background depth, ' +
        'clean architecture and environment, 16:9, no text, no watermark',
    },
    views: [
      {
        key: 'multi-angle',
        label: '多角度空镜组图',
        hint: '同一场景的 4 个不同机位空镜',
        ratio: '16:9',
        promptSuffix:
          '2x2 four-panel multi-angle empty scene sheet of the exact same environment as the reference image, ' +
          'four distinct camera angles (wide view, medium angle, low angle, side perspective), ' +
          'no people, consistent architecture, lighting, color palette and atmosphere across all 4 panels, ' +
          'no borders, no text, no watermark, 16:9',
      },
      {
        key: 'panorama-360',
        label: '360° 全景图',
        hint: '环绕镜头与全景环境参考',
        ratio: '16:9',
        promptSuffix:
          'equirectangular 360-degree panoramic environment view of the exact same scene as the reference image, ' +
          'seamless continuous horizon, no people, consistent architecture, terrain, lighting and mood, ' +
          'no text, no watermark, 16:9',
      },
      {
        key: 'day-night',
        label: '昼夜光影变体',
        hint: '白天 / 黄昏 / 夜晚光影对照',
        ratio: '16:9',
        promptSuffix:
          'split comparison sheet showing the exact same scene and camera angle as the reference image ' +
          'under different times of day (bright daylight, golden hour sunset, moody night lighting), ' +
          'identical layout and architecture, no people, consistent composition, no text, no watermark, 16:9',
      },
    ],
  },
  exterior: {
    subtype: 'exterior',
    kind: 'scene',
    label: '房子（室外）',
    purpose: '外景建立镜头、环绕镜头不崩塌',
    mainView: {
      label: '45° 外观主视图',
      hint: '三点透视外观建立镜头基准',
      ratio: '16:9',
      promptSuffix:
        'architectural exterior 45-degree three-quarter establishing view of the building, ' +
        'empty scene, no people, clear structural geometry, roofline, facade details, materials and surrounding ground, ' +
        'even natural daylight, 16:9, no text, no watermark',
    },
    views: [
      {
        key: 'elevations',
        label: '建筑四立面图（前/后/左/右）',
        hint: '锁定建筑四面结构，环绕镜头不崩塌',
        ratio: '16:9',
        promptSuffix:
          '2x2 four-panel architectural orthographic elevation sheet of the exact same building as the reference image: ' +
          'front elevation, back elevation, left side elevation, right side elevation, ' +
          'consistent proportions, windows, doors, roof and materials across all four views, ' +
          'neutral clean daylight background, no people, no text, no watermark, 16:9',
      },
    ],
  },
  interior: {
    subtype: 'interior',
    kind: 'scene',
    label: '房子（室内）',
    purpose: '锁死家具摆位，解决对话“正反打”背景穿帮',
    mainView: {
      label: '掀顶俯视剖面图',
      hint: '鸟瞰剖面，锁死室内空间与家具摆位',
      ratio: '16:9',
      promptSuffix:
        'cutaway isometric top-down interior view with ceiling removed, empty room, no people, ' +
        'clear spatial layout, exact furniture placement, doors, windows, props and lighting fixtures, ' +
        'consistent architectural style and color palette, 16:9, no text, no watermark',
    },
    views: [
      {
        key: 'walls',
        label: '四面墙视角',
        hint: '东南西北四面墙视角，正反打不穿帮',
        ratio: '16:9',
        promptSuffix:
          '2x2 four-panel interior wall elevation perspective sheet of the exact same room as the reference image, ' +
          'showing all four walls (north wall, south wall, east wall, west wall) from eye-level inside the room, ' +
          'exact same furniture positions, doors, windows, decor and lighting, no people, no text, no watermark, 16:9',
      },
      {
        key: 'floorplan',
        label: '2D 平面布局图',
        hint: '正交俯视 2D 平面图，锁定动线与摆位',
        ratio: '1:1',
        promptSuffix:
          'clean top-down 2D architectural floor plan diagram of the exact same interior room as the reference image, ' +
          'orthographic flat overhead view, clear walls, doors, windows and exact furniture footprint positions, ' +
          'minimalist clean drafting style, no text, no watermark, 1:1',
      },
    ],
  },
  core: {
    subtype: 'core',
    kind: 'prop',
    label: '核心道具',
    purpose: '特写镜头和不同角度下结构一致',
    mainView: {
      label: '道具三视图 / 多角度设定页',
      hint: '正/侧/3/4 视角锁定道具结构与材质',
      ratio: '1:1',
      promptSuffix:
        'prop turnaround design sheet, front view, side view, back view, three-quarter view, ' +
        'isolated on neutral grey seamless background, no hands, no characters, ' +
        'consistent material, scale and fine mechanical/surface details across all views, 1:1, no text, no watermark',
    },
    views: [
      {
        key: 'exploded',
        label: '拆分图',
        hint: '结构分解与内部组件设定',
        ratio: '1:1',
        promptSuffix:
          'exploded structural breakdown view of the exact same prop as the reference image, ' +
          'showing separated components and assembly alignment floating neatly, ' +
          'isolated on neutral grey seamless background, no hands, no characters, consistent material and design, ' +
          'no text, no watermark, 1:1',
      },
      {
        key: 'states',
        label: '状态图（开/关、亮/暗）',
        hint: '道具不同工作状态对照',
        ratio: '16:9',
        promptSuffix:
          'side-by-side state comparison sheet of the exact same prop as the reference image, ' +
          'showing distinct functional states (closed/off/unlit vs open/active/glowing), ' +
          'identical prop geometry and camera angle, isolated on neutral grey seamless background, ' +
          'no hands, no characters, no text, no watermark, 16:9',
      },
    ],
  },
  normal: {
    subtype: 'normal',
    kind: 'prop',
    label: '普通道具',
    purpose: '方便直接作为参考图融入不同场景',
    mainView: {
      label: '纯色底 45° 透视图',
      hint: '单张纯色底 45° 透视图，方便直接融入场景',
      ratio: '1:1',
      promptSuffix:
        'single prop item in 45-degree three-quarter perspective view, ' +
        'isolated on solid plain neutral grey seamless background, clean soft studio lighting, ' +
        'no hands, no characters, sharp silhouette and material texture, 1:1, no text, no watermark',
    },
    views: [],
  },
}

export function defaultSubtypeFor(kind: DesignKind): DesignSubtype {
  return kind === 'prop' ? 'normal' : 'general'
}

export function subtypesForKind(kind: DesignKind): readonly DesignSubtype[] {
  return kind === 'prop' ? PROP_SUBTYPES : SCENE_SUBTYPES
}

export function resolveDesignSubtype(d: Pick<DesignSheet, 'kind' | 'subtype'>): DesignSubtype {
  const allowed = subtypesForKind(d.kind)
  if (d.subtype && (allowed as readonly string[]).includes(d.subtype)) {
    return d.subtype
  }
  return defaultSubtypeFor(d.kind)
}

export function designSubtypeSpec(d: Pick<DesignSheet, 'kind' | 'subtype'>): DesignSubtypeSpec {
  return DESIGN_SUBTYPE_SPECS[resolveDesignSubtype(d)]
}

export function designViewDef(
  d: Pick<DesignSheet, 'kind' | 'subtype'>,
  viewKey: string,
): DesignViewDef | undefined {
  return designSubtypeSpec(d).views.find((v) => v.key === viewKey)
}

export function designViewRatio(
  d: Pick<DesignSheet, 'kind' | 'subtype'>,
  viewKey: 'main' | string = 'main',
): '16:9' | '1:1' {
  const spec = designSubtypeSpec(d)
  if (viewKey === 'main') return spec.mainView.ratio
  return spec.views.find((v) => v.key === viewKey)?.ratio ?? spec.mainView.ratio
}

export function buildDesignViewPrompt(
  d: Pick<DesignSheet, 'kind' | 'subtype' | 'promptEn'>,
  viewKey: 'main' | string = 'main',
  projectStyle?: string,
): string {
  const spec = designSubtypeSpec(d)
  const suffix =
    viewKey === 'main'
      ? spec.mainView.promptSuffix
      : (spec.views.find((v) => v.key === viewKey)?.promptSuffix ?? spec.mainView.promptSuffix)
  return [projectStyle?.trim(), d.promptEn.trim(), suffix].filter(Boolean).join(', ')
}
