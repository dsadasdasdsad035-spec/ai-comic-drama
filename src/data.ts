import type { Edge, Node } from '@xyflow/react'
import type { Relation, ShotData } from './types'

export type ShotNodeType = Node<ShotData, 'shot'>
export type ShotEdgeDataType = {
  relation: Relation
  /** 只用于画布显示：是否参与成片（真相在源镜头的 transitionOut），决定线条的不透明度 */
  state?: 'ready' | 'inactive'
  /** 只用于画布显示：这条边是不是正在编辑的转场边（替代被关掉的 EdgeProps.selected） */
  active?: boolean
  /** 两端皆为出片镜时顺序边画实线（覆盖 relation 默认虚线） */
  sequenceSolid?: boolean
  /** 转场连线中点标签文案（如「叠化 0.5s」）；非转场边为空 */
  seamLabel?: string
}
export type ShotEdgeType = Edge<ShotEdgeDataType, 'shot'>

/** 画布上的角色节点：数据来自 characters（真相源不在画布），位置单独持久化 */
export type CharNodeType = Node<
  { name: string; role?: string; image?: string; missing?: boolean },
  'char'
>

/**
 * 素材类型：场景图 / 道具图 / 普通参考图 / 视频 / 音频 / 角色表情总图。
 * 音频只做素材管理与预览，不参与画面参考与成片音轨。
 */
export type AssetKind = 'scene' | 'prop' | 'image' | 'video' | 'audio' | 'music' | 'subtitle' | 'expression-sheet'

/** 画布上的素材卡：数据与位置都存画布 localStorage（不属于 project.json 的业务数据） */
export type AssetNodeType = Node<
  {
    title: string
    kind: AssetKind
    url?: string
    /** 生成提示词（图片 Seedream / 音频 TTS 或音乐风格） */
    prompt?: string
    /** 音乐目标时长（秒，Flow Music 支持至 300s / Suno 支持至 360s） */
    musicLength?: number
    /** 音乐可选歌词 */
    musicLyrics?: string
    /** 音乐引擎（flowmusic / suno） */
    musicEngine?: 'flowmusic' | 'suno'
    /** 音乐模型版本（如 lyria-4 / lyria-3.5 / v6.1 / v6） */
    musicVersion?: string
    /** 节拍 BPM */
    musicBpm?: string
    /** 随机种子 seed（Flow Music） */
    musicSeed?: string
    /** 纯音乐模式（Suno 默认开启） */
    musicInstrumental?: boolean
    /** 上游返回的持久化 clip_id / audio_id */
    musicClipId?: string
    /** 音轨分类 */
    musicCategory?: 'bgm' | 'song' | 'ambience' | 'sfx'
    refIds?: string[]
    /** 分镜 → 本卡（音频/音乐/字幕文案来源）；画布 shot 节点 id */
    sourceShotIds?: string[]
    /** 音频卡的时间轴来源字幕卡（画布 asset 节点 id）；与 sourceShotIds 互相独立 */
    srtSourceIds?: string[]
    /** 从分镜取的字段 */
    promptSource?: 'dialogue' | 'video_prompt'
    /** 字幕 SRT 正文（仅 subtitle） */
    srtBody?: string
    /** @deprecated 遗留 cue，加载时迁移为 srtBody */
    cues?: {
      id: string
      text: string
      startMs: number
      endMs: number
      speaker?: string
    }[]
    genState?: 'idle' | 'running' | 'error'
    genError?: string
    /** 音频卡实际使用的音色 id（当前配音模型目录内的一条） */
    voiceId?: string
    /** 音频卡：逐句情绪导演参数（不写回字幕卡 SRT） */
    cuePerformances?: {
      emotion: 'neutral' | 'happy' | 'sad' | 'angry' | 'fearful' | 'disgusted' | 'surprised' | 'calm'
      intensity?: number
      pace: 'slow' | 'normal' | 'fast'
      volume: 'whisper' | 'soft' | 'normal' | 'loud' | 'shout'
      emphasis?: string
    }[]
    /** 音频卡：逐句情绪导演的可选说明 */
    directorNote?: string
    /** 音频卡：按字幕时间码生成的结果元数据（重建报告用） */
    timedVoiceMeta?: {
      cueCount: number
      seconds: number
      sourceSubtitleId: string
      subtitleTitle: string
      modelKey: string
      voice: string
      audioSecs?: number[]
      overflow: {
        index: number
        text: string
        speaker?: string
        startMs: number
        windowSec: number
        audioSec: number
        overSec: number
      }[]
      createdAt: string
    }
    designId?: string
    /** expression-sheet 归属的角色名；普通素材/场景/道具为空 */
    characterName?: string
  },
  'asset'
>

/** 用纯 SVG 生成一张「参考图占位」，避免依赖外网图片 */
function refArt(a: string, b: string, seed: number) {
  const bars: string[] = []
  for (let i = 0; i < 14; i++) {
    const w = 9 + ((i * 37 + seed * 13) % 22)
    const h = 22 + ((i * 53 + seed * 7) % 86)
    bars.push(
      `<rect x="${i * 24}" y="${180 - h}" width="${w}" height="${h}" fill="rgba(3,10,18,.62)"/>`,
    )
  }
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">` +
    `<defs>` +
    `<linearGradient id="g" x1="0" y1="0" x2="0.4" y2="1">` +
    `<stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>` +
    `<radialGradient id="r"><stop offset="0" stop-color="rgba(255,255,255,.42)"/>` +
    `<stop offset="1" stop-color="rgba(255,255,255,0)"/></radialGradient>` +
    `</defs>` +
    `<rect width="320" height="180" fill="url(#g)"/>` +
    `<circle cx="${70 + seed * 26}" cy="62" r="78" fill="url(#r)"/>` +
    bars.join('') +
    `</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const shot = (
  no: string,
  x: number,
  y: number,
  seconds: number,
  size: string,
  move: string,
  dialogue: string,
  prompt: string,
  art: string,
): ShotNodeType => ({
  id: no,
  type: 'shot',
  position: { x, y },
  data: { no, seconds, size, move, dialogue, prompt, refImage: art, marks: [] },
})

export const initialNodes: ShotNodeType[] = [
  shot(
    'S01', 0, 0, 3.0, '远景', '固定',
    '',
    '近未来废土城市天际线，巨型广告牌残骸，橙紫色暮光，空气中悬浮尘埃，电影感广角',
    refArt('#f59e0b', '#7c2d12', 1),
  ),
  shot(
    'S02', 340, 96, 4.5, '全景', '跟',
    '（环境音）',
    '回收人推着满载义体的推车穿过夜市，霓虹灯牌反光，人群剪影，低机位跟拍',
    refArt('#0ea5e9', '#1e1b4b', 2),
  ),
  shot(
    'S03', 680, 0, 3.2, '中景', '推',
    '摊主：这个月就这一只，成色你还挑？',
    '摊主把一只义体手臂推过桌面，金属反光，暖色顶光，浅景深',
    refArt('#f97316', '#450a0a', 3),
  ),
  shot(
    'S04', 1020, 96, 2.8, '近景', '固定',
    '',
    '回收人低头端详义体，手指擦过序列号，眼神微动，侧逆光勾勒轮廓',
    refArt('#22d3ee', '#0f172a', 4),
  ),
  shot(
    'S05', 1360, 0, 2.0, '大特写', '摇',
    '回收人（气声）：……是她的。',
    '义体关节内侧的序列号特写，锈迹与划痕，镜头缓慢下摇，冷蓝光',
    refArt('#a78bfa', '#111827', 5),
  ),
]

export const initialEdges: ShotEdgeType[] = [
  { id: 'e1', source: 'S01', target: 'S02', type: 'shot', data: { relation: 'cut' } },
  { id: 'e2', source: 'S02', target: 'S03', type: 'shot', data: { relation: 'cut' } },
  { id: 'e3', source: 'S03', target: 'S04', type: 'shot', data: { relation: 'transition' } },
  { id: 'e4', source: 'S04', target: 'S05', type: 'shot', data: { relation: 'flashback' } },
]
