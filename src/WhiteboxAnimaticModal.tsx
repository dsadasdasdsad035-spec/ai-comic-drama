import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Download,
  Film,
  Loader2,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Sparkles,
  Star,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react'
import { getSettings, type AppSettings } from './api'
import type { ShotNodeType } from './data'
import { CapModelSelect, readStoredModelKey } from './ModelSelect'
import SkillSelect, { readStoredSkillId, SKILL_STORAGE_KEYS } from './SkillSelect'
import WhiteboxBlockingViewport from './WhiteboxBlockingViewport'
import {
  buildEpisodeWhiteboxAnimatic,
  createDefaultPrevisJson,
  generateShotWhiteboxPrevis,
  PREVIS_ACTION_OPTIONS,
  PREVIS_ANGLE_OPTIONS,
  PREVIS_EASING_OPTIONS,
  PREVIS_FOCAL_QUICK_STOPS,
  PREVIS_LIGHTING_OPTIONS,
  PREVIS_MOVE_OPTIONS,
  PREVIS_PROP_OPTIONS,
  PREVIS_SCENE_OPTIONS,
  PREVIS_SHOT_SIZE_OPTIONS,
  previsMoveLabel,
  rerenderShotWhiteboxPrevis,
  type PrevisActionPose,
  type PrevisAnglePreset,
  type PrevisCameraMove,
  type PrevisEasing,
  type PrevisJson,
  type PrevisLightingPreset,
  type PrevisScenePreset,
  type PrevisShotSize,
  type ShotWhiteboxPrevis,
  type WhiteboxAnimaticResult,
} from './whiteboxPrevis'
import {
  CAMERA_LEXICON_META,
  type CameraLexiconGroupId,
  type CameraLexiconItemMeta,
} from './components/CameraLexiconIcons'
import { CameraLexiconPicker, DEFAULT_CAMERA_LEXICON_GROUPS } from './components/CameraLexiconPicker'
import './whiteboxPrevis.css'

const PREVIS_TEXT_MODEL_STORAGE_KEY = 'storyboard-whitebox-previs-text-model'

type Props = {
  open: boolean
  projectName: string
  epNo: number
  aspect: string
  shotNodes: ShotNodeType[]
  initialShotId?: string | null
  settings?: AppSettings | null
  onClose: () => void
  onShotPrevisUpdated: (nodeId: string, previs: ShotWhiteboxPrevis) => void
  onBindReferenceVideo?: (nodeId: string, videoUrl: string, title: string) => void
  onReloadProject?: () => Promise<void> | void
  toast?: (msg: string) => void
}

type TimelineItem = {
  nodeId: string
  shotId: string
  no: string
  size: string
  move: string
  dialogue: string
  defaultPrompt: string
  seconds: number
  videoUrl: string
  thumbUrl: string
  voiceUrl: string
  ready: boolean
  startSec: number
  endSec: number
  previs: ShotWhiteboxPrevis | null
}

function shotNoOrder(no: string): number {
  const m = String(no || '').match(/(\d+)(?!.*\d)/)
  return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER
}

function formatClock(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0)
  const mm = String(Math.floor(safe / 60)).padStart(2, '0')
  const ss = String(Math.floor(safe % 60)).padStart(2, '0')
  const tenth = Math.floor((safe % 1) * 10)
  return `${mm}:${ss}.${tenth}`
}

export default function WhiteboxAnimaticModal({
  open,
  projectName,
  epNo,
  aspect,
  shotNodes,
  initialShotId = null,
  settings: propSettings = null,
  onClose,
  onShotPrevisUpdated,
  onBindReferenceVideo,
  onReloadProject,
  toast,
}: Props) {
  const [loadedSettings, setLoadedSettings] = useState<AppSettings | null>(propSettings)
  const [modelKey, setModelKey] = useState<string>(() =>
    readStoredModelKey(PREVIS_TEXT_MODEL_STORAGE_KEY),
  )
  const [skillId, setSkillId] = useState<string>(() =>
    readStoredSkillId(SKILL_STORAGE_KEYS.whitebox, 'scenario-blender-previs-storyboard'),
  )
  const [animatic, setAnimatic] = useState<WhiteboxAnimaticResult | null>(null)
  const [busyAll, setBusyAll] = useState(false)
  const [busyShotId, setBusyShotId] = useState<string | null>(null)
  const [includeAudio, setIncludeAudio] = useState(false)
  const [loopPlay, setLoopPlay] = useState(false)
  const [isPlaying, setIsPlaying] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const [playTime, setPlayTime] = useState(0)
  const [error, setError] = useState('')

  // 右侧单镜编辑状态：按 shotId 保留当前弹窗内改过的导演走位提示词草稿
  const [promptDrafts, setPromptDrafts] = useState<Record<string, string>>({})
  const [draftPrevis, setDraftPrevis] = useState<PrevisJson>(() => createDefaultPrevisJson(aspect || '16:9', 5))
  const [viewportMode, setViewportMode] = useState<'video' | '3d'>('video')
  const [activeCueGroup, setActiveCueGroup] = useState<CameraLexiconGroupId>('camera')
  const [activeCharIdx, setActiveCharIdx] = useState(0)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({
    lens: true,
    camera: false,
    motion: true,
    staging: false,
  })
  const [boundShotIds, setBoundShotIds] = useState<Record<string, boolean>>({})

  const videoRef = useRef<HTMLVideoElement | null>(null)
  const playerWrapRef = useRef<HTMLDivElement | null>(null)
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null)
  const activeBlockRef = useRef<HTMLDivElement | null>(null)

  const settings = propSettings ?? loadedSettings

  useEffect(() => {
    if (!open || propSettings || loadedSettings) return
    let alive = true
    getSettings()
      .then((res) => {
        if (alive && res?.settings) setLoadedSettings(res.settings)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [open, propSettings, loadedSettings])

  const items = useMemo<TimelineItem[]>(() => {
    const sorted = shotNodes
      .filter((n) => (Number(n.data?.episode) || 1) === epNo)
      .slice()
      .sort(
        (a, b) =>
          shotNoOrder(a.data.no) - shotNoOrder(b.data.no) ||
          String(a.data.no || '').localeCompare(String(b.data.no || ''), 'zh'),
      )

    let cursor = 0
    return sorted.map((n) => {
      const p = n.data.whiteboxPrevis ?? null
      const dur = Math.max(1, Number(p?.duration || n.data.seconds) || 4)
      const ready = Boolean(p?.videoUrl)
      const startSec = cursor
      const endSec = cursor + dur
      if (ready) cursor = endSec
      const defaultPrompt =
        [
          String(n.data.videoPrompt || '').trim(),
          String(n.data.prompt || '').trim(),
          String(n.data.motionNote || '').trim(),
        ].filter(Boolean)[0] || ''
      return {
        nodeId: n.id,
        shotId: String(n.data.shotId || n.data.no || n.id),
        no: String(n.data.no || n.id),
        size: String(n.data.size || '中景'),
        move: p?.previsJson?.camera?.moveType
          ? previsMoveLabel(p.previsJson.camera.moveType)
          : String(n.data.move || '推进'),
        dialogue: String(n.data.dialogue || '').replace(/\s+/g, ' ').trim(),
        defaultPrompt,
        seconds: dur,
        videoUrl: p?.videoUrl || '',
        thumbUrl: p?.thumbUrl || '',
        voiceUrl: String(n.data.voiceUrl || n.data.voiceMeta?.url || ''),
        ready,
        startSec,
        endSec,
        previs: p,
      }
    })
  }, [shotNodes, epNo])

  const readyItems = useMemo(() => items.filter((it) => it.ready), [items])
  const totalShots = items.length
  const readyCount = readyItems.length
  const missingCount = totalShots - readyCount
  const totalDuration = useMemo(
    () => items.reduce((acc, it) => acc + it.seconds, 0),
    [items],
  )
  const readyDuration = useMemo(
    () => readyItems.reduce((acc, it) => acc + it.seconds, 0),
    [readyItems],
  )

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [open, onClose])

  useEffect(() => {
    if (!open) return
    setError('')
    if (initialShotId) {
      const targetIdx = items.findIndex(
        (it) => it.shotId === initialShotId || it.nodeId === initialShotId || it.no === initialShotId,
      )
      if (targetIdx >= 0) {
        setActiveIndex(targetIdx)
        return
      }
    }
    const firstReady = items.findIndex((it) => it.ready)
    setActiveIndex(firstReady >= 0 ? firstReady : 0)
  }, [open, epNo, initialShotId])

  useEffect(() => {
    if (!open) return
    activeBlockRef.current?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
  }, [open, activeIndex])

  const usingStitched = Boolean(animatic?.videoUrl)
  const activeItem = items[activeIndex] ?? items[0] ?? null

  // 切换选中分镜时，同步右侧结构化 PrevisJson 草稿
  useEffect(() => {
    const base = activeItem?.previs?.previsJson
      ? (JSON.parse(JSON.stringify(activeItem.previs.previsJson)) as PrevisJson)
      : createDefaultPrevisJson(aspect || '16:9', activeItem?.seconds || 5)
    setDraftPrevis(base)
    setActiveCharIdx(0)
  }, [activeItem?.shotId, activeItem?.previs?.updatedAt, activeItem?.previs?.videoUrl, aspect])

  const activePrompt = activeItem
    ? promptDrafts[activeItem.shotId] ?? activeItem.defaultPrompt
    : ''

  const controlsDirty = useMemo(() => {
    if (!activeItem?.previs?.previsJson) return false
    return JSON.stringify(draftPrevis) !== JSON.stringify(activeItem.previs.previsJson)
  }, [activeItem?.previs?.previsJson, draftPrevis])

  const promptDirty = useMemo(() => {
    if (!activeItem) return false
    return activePrompt.trim() !== activeItem.defaultPrompt.trim()
  }, [activeItem, activePrompt])

  const updateDraftPrevis = (updater: (prev: PrevisJson) => PrevisJson) => {
    setDraftPrevis((prev) => updater(JSON.parse(JSON.stringify(prev)) as PrevisJson))
  }

  const toggleGroup = (key: string) => {
    setOpenGroups((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const selectedLexiconIds = useMemo(() => {
    const set = new Set<string>()
    const text = activePrompt.trim()
    for (const meta of Object.values(CAMERA_LEXICON_META)) {
      if (text && (text.includes(meta.cueText) || text.includes(meta.shortLabel))) {
        set.add(meta.id)
      }
    }
    return set
  }, [activePrompt])

  const removeDirectorCue = (text: string, cue: string, fallbackLabel?: string): string => {
    const escapeReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    let next = text
    if (cue && next.includes(cue)) {
      next = next.replace(new RegExp(escapeReg(cue), 'g'), '')
    } else if (fallbackLabel && next.includes(fallbackLabel)) {
      next = next.replace(new RegExp(escapeReg(fallbackLabel), 'g'), '')
    }
    return next
      .replace(/[，,、；;]+/g, '，')
      .replace(/\s*，\s*/g, '，')
      .replace(/，{2,}/g, '，')
      .replace(/^[，\s]+|[，\s]+$/g, '')
      .trim()
  }

  const applyDirectorLexicon = (item: CameraLexiconItemMeta) => {
    if (!activeItem) return
    const wasSelected = selectedLexiconIds.has(item.id)

    // 若词汇对应明确的白模镜头/机位/灯光参数，联动更新或复位草稿参数
    const shotSizeMap: Record<string, PrevisShotSize> = {
      extreme_closeup: 'extreme_close_up',
      medium_closeup: 'medium_close_up',
      wide_shot: 'wide_shot',
      extreme_wide_shot: 'extreme_wide',
    }
    const moveMap: Record<string, PrevisCameraMove> = {
      dolly_in: 'dolly_in',
      dolly_out: 'dolly_out',
      orbit: 'dolly_orbit',
    }
    const angleMap: Record<string, PrevisAnglePreset> = {
      low_angle_up: 'low_angle',
      worms_eye: 'low_angle',
      high_angle_down: 'high_angle',
      ots: 'ots',
    }
    const lightMap: Record<string, PrevisLightingPreset> = {
      silhouette_backlight: 'backlight_rim',
      chiaroscuro: 'side_dramatic',
    }
    const hasLinkedParam = Boolean(
      shotSizeMap[item.id] ||
        moveMap[item.id] ||
        angleMap[item.id] ||
        lightMap[item.id] ||
        item.id === 'dutch_angle',
    )

    if (wasSelected) {
      setPromptDrafts((prev) => {
        const cur = (prev[activeItem.shotId] ?? activeItem.defaultPrompt).trim()
        const next = removeDirectorCue(cur, item.cueText, item.shortLabel)
        return { ...prev, [activeItem.shotId]: next }
      })
      if (hasLinkedParam) {
        updateDraftPrevis((p) => {
          if (shotSizeMap[item.id] && p.camera.shotSize === shotSizeMap[item.id]) {
            p.camera.shotSize = 'medium_shot'
          }
          if (moveMap[item.id] && p.camera.moveType === moveMap[item.id]) {
            p.camera.moveType = 'static'
          }
          if (angleMap[item.id] && p.camera.anglePreset === angleMap[item.id]) {
            p.camera.anglePreset = 'eye_level'
          }
          if (item.id === 'dutch_angle') {
            p.camera.rollDeg = 0
          }
          if (lightMap[item.id] && p.scene.lightingPreset === lightMap[item.id]) {
            p.scene.lightingPreset = 'three_point'
          }
          return p
        })
      }
      return
    }

    insertDirectorCue(item.cueText)
    if (hasLinkedParam) {
      updateDraftPrevis((p) => {
        if (shotSizeMap[item.id]) p.camera.shotSize = shotSizeMap[item.id]
        if (moveMap[item.id]) p.camera.moveType = moveMap[item.id]
        if (angleMap[item.id]) p.camera.anglePreset = angleMap[item.id]
        if (item.id === 'dutch_angle') p.camera.rollDeg = 14
        if (lightMap[item.id]) p.scene.lightingPreset = lightMap[item.id]
        return p
      })
    }
  }

  const insertDirectorCue = (cue: string) => {
    if (!activeItem) return
    setPromptDrafts((prev) => {
      const cur = (prev[activeItem.shotId] ?? activeItem.defaultPrompt).trim()
      const next = cur ? (cur.includes(cue) ? cur : `${cur}，${cue}`) : cue
      return { ...prev, [activeItem.shotId]: next }
    })
  }

  const syncVoiceForItem = useCallback(
    (item: TimelineItem | null) => {
      const audio = voiceAudioRef.current
      if (!audio) return
      audio.pause()
      if (!includeAudio || usingStitched || !item?.voiceUrl) {
        audio.removeAttribute('src')
        return
      }
      audio.src = item.voiceUrl
      audio.currentTime = 0
      void audio.play().catch(() => {})
    },
    [includeAudio, usingStitched],
  )

  const jumpToShot = (idx: number) => {
    const target = items[idx]
    if (!target) return
    setActiveIndex(idx)
    if (usingStitched && animatic && videoRef.current) {
      const seg = animatic.segments.find((s) => s.shotId === target.shotId && s.ready)
      if (seg && seg.startSec != null) {
        videoRef.current.currentTime = seg.startSec
        setPlayTime(seg.startSec)
        void videoRef.current.play().catch(() => {})
      }
      return
    }
    if (target.ready) {
      setPlayTime(target.startSec)
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.currentTime = 0
          void videoRef.current.play().catch(() => {})
        }
        syncVoiceForItem(target)
      })
    }
  }

  const handleVideoTimeUpdate = () => {
    const v = videoRef.current
    if (!v) return
    if (usingStitched && animatic) {
      const t = v.currentTime
      setPlayTime(t)
      const hitSeg = animatic.segments.find(
        (s) => s.ready && s.startSec != null && s.endSec != null && t >= s.startSec && t < s.endSec + 0.08,
      )
      if (hitSeg) {
        const idx = items.findIndex((it) => it.shotId === hitSeg.shotId)
        if (idx >= 0 && idx !== activeIndex) setActiveIndex(idx)
      }
    } else if (activeItem) {
      setPlayTime(activeItem.startSec + v.currentTime)
    }
  }

  const handleSingleEnded = () => {
    if (usingStitched) {
      if (loopPlay && videoRef.current) {
        videoRef.current.currentTime = 0
        void videoRef.current.play().catch(() => {})
      } else {
        setIsPlaying(false)
      }
      return
    }
    const nextIdx = items.findIndex((it, idx) => idx > activeIndex && it.ready)
    if (nextIdx >= 0) {
      jumpToShot(nextIdx)
    } else if (loopPlay) {
      const firstReady = items.findIndex((it) => it.ready)
      if (firstReady >= 0) jumpToShot(firstReady)
    } else {
      setIsPlaying(false)
    }
  }

  const handleTogglePlay = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) {
      void v.play().catch(() => {})
    } else {
      v.pause()
      voiceAudioRef.current?.pause()
    }
  }

  const handleSeekBarClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const v = videoRef.current
    const dur = usingStitched ? animatic?.duration || 0 : readyDuration || totalDuration
    if (!v || dur <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const targetSec = ratio * dur
    if (usingStitched) {
      v.currentTime = targetSec
      setPlayTime(targetSec)
      return
    }
    const hitIdx = items.findIndex((it) => it.ready && targetSec >= it.startSec && targetSec <= it.endSec)
    if (hitIdx >= 0) {
      const target = items[hitIdx]
      setActiveIndex(hitIdx)
      setPlayTime(targetSec)
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.currentTime = Math.max(0, targetSec - target.startSec)
        }
      })
    }
  }

  const handleFullscreen = () => {
    const el = playerWrapRef.current
    if (!el) return
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    } else {
      void el.requestFullscreen?.().catch(() => {})
    }
  }

  const handleGenerateOne = async (item: TimelineItem, customPromptOverride?: string) => {
    if (!projectName || busyShotId || busyAll) return
    const node = shotNodes.find((n) => n.id === item.nodeId)
    if (!node) return
    setBusyShotId(item.shotId)
    setError('')
    try {
      const trimmedPrompt = (customPromptOverride ?? promptDrafts[item.shotId] ?? item.defaultPrompt).trim()
      const res = await generateShotWhiteboxPrevis({
        projectName,
        shotId: item.shotId,
        aspect: aspect || '16:9',
        modelKey: modelKey || undefined,
        skillId,
        customPrompt: trimmedPrompt || undefined,
        shot: {
          id: item.shotId,
          no: node.data.no,
          seconds: node.data.seconds,
          size: node.data.size,
          move: node.data.move,
          prompt: node.data.prompt,
          video_prompt: node.data.videoPrompt,
          dialogue: node.data.dialogue,
          cast: node.data.cast,
          performance: node.data.performance,
          scene_slug: node.data.sceneSlug,
          motion_note: node.data.motionNote,
        },
      })
      onShotPrevisUpdated(node.id, {
        previsJson: res.previsJson,
        videoUrl: res.videoUrl,
        thumbUrl: res.thumbUrl,
        duration: res.duration,
        width: res.width,
        height: res.height,
        fps: res.fps,
        source: res.source,
        updatedAt: res.updatedAt,
      })
      setAnimatic(null)
      toast?.(`已完成 ${item.no} 白模动作预演`)
    } catch (e) {
      setError((e as Error).message || `生成 ${item.no} 白模预演失败`)
    } finally {
      setBusyShotId(null)
    }
  }

  const handleRerenderActive = async () => {
    if (!activeItem || !projectName || busyShotId || busyAll) return
    // 若尚未生成白模，或用户修改了导演走位提示词，先走 AI 编排；若同时改了结构化参数，再合并覆写避免丢失
    if (!activeItem.previs?.previsJson || promptDirty) {
      if (!controlsDirty) {
        await handleGenerateOne(activeItem, activePrompt)
        setViewportMode('video')
        return
      }
      setBusyShotId(activeItem.shotId)
      setError('')
      try {
        const node = shotNodes.find((n) => n.id === activeItem.nodeId)
        const gen = await generateShotWhiteboxPrevis({
          projectName,
          shotId: activeItem.shotId,
          aspect: draftPrevis.aspect || aspect || '16:9',
          modelKey: modelKey || undefined,
          skillId,
          customPrompt: activePrompt.trim() || undefined,
          shot: node
            ? {
                id: activeItem.shotId,
                no: node.data.no,
                seconds: draftPrevis.duration || node.data.seconds,
                size: node.data.size,
                move: node.data.move,
                prompt: node.data.prompt,
                video_prompt: node.data.videoPrompt,
                dialogue: node.data.dialogue,
                cast: node.data.cast,
                performance: node.data.performance,
                scene_slug: node.data.sceneSlug,
                motion_note: node.data.motionNote,
              }
            : undefined,
        })
        // 保留用户手动调整过的结构化参数覆写
        const merged: PrevisJson = {
          ...gen.previsJson,
          duration: draftPrevis.duration,
          scene: { ...gen.previsJson.scene, ...draftPrevis.scene },
          camera: { ...gen.previsJson.camera, ...draftPrevis.camera },
          characters: draftPrevis.characters?.length ? draftPrevis.characters : gen.previsJson.characters,
        }
        const res = await rerenderShotWhiteboxPrevis({
          projectName,
          shotId: activeItem.shotId,
          aspect: merged.aspect || aspect || '16:9',
          previsJson: merged,
        })
        onShotPrevisUpdated(activeItem.nodeId, {
          previsJson: res.previsJson,
          videoUrl: res.videoUrl,
          thumbUrl: res.thumbUrl,
          duration: res.duration,
          width: res.width,
          height: res.height,
          fps: res.fps,
          source: res.source,
          updatedAt: res.updatedAt,
        })
        setAnimatic(null)
        setViewportMode('video')
        toast?.(`已完成 ${activeItem.no} 提示词编排并应用结构化参数重渲`)
      } catch (e) {
        setError((e as Error).message || `重渲 ${activeItem.no} 失败`)
      } finally {
        setBusyShotId(null)
      }
      return
    }
    setBusyShotId(activeItem.shotId)
    setError('')
    try {
      const res = await rerenderShotWhiteboxPrevis({
        projectName,
        shotId: activeItem.shotId,
        aspect: draftPrevis.aspect || aspect || '16:9',
        previsJson: draftPrevis,
      })
      onShotPrevisUpdated(activeItem.nodeId, {
        previsJson: res.previsJson,
        videoUrl: res.videoUrl,
        thumbUrl: res.thumbUrl,
        duration: res.duration,
        width: res.width,
        height: res.height,
        fps: res.fps,
        source: res.source,
        updatedAt: res.updatedAt,
      })
      setAnimatic(null)
      setViewportMode('video')
      toast?.(`已 0 积分重渲 ${activeItem.no}`)
    } catch (e) {
      setError((e as Error).message || `重渲 ${activeItem.no} 失败`)
    } finally {
      setBusyShotId(null)
    }
  }

  const handleBindRefActive = () => {
    if (!activeItem?.videoUrl) return
    if (onBindReferenceVideo) {
      onBindReferenceVideo(activeItem.nodeId, activeItem.videoUrl, `白模预演 · ${activeItem.no}`)
      setBoundShotIds((prev) => ({ ...prev, [activeItem.shotId]: true }))
      toast?.(`已将 ${activeItem.no} 白模设为参考视频`)
    } else {
      toast?.(`请在 ${activeItem.no} 分镜检查器中点击「设为参考视频」完成绑定`)
    }
  }

  const handleBuildAnimatic = async (fillMissing: boolean) => {
    if (!projectName || busyAll) return
    setBusyAll(true)
    setError('')
    try {
      const res = await buildEpisodeWhiteboxAnimatic({
        projectName,
        epNo,
        fillMissing,
        includeAudio,
        aspect: aspect || '16:9',
        modelKey: modelKey || undefined,
        skillId,
      })
      setAnimatic(res)
      if (onReloadProject) await onReloadProject()
      toast?.(
        res.generatedShotIds.length
          ? `已补齐 ${res.generatedShotIds.length} 镜并拼接整集白模 Animatic`
          : `已拼接整集白模 Animatic（${res.readyCount} 镜 · ${res.duration.toFixed(1)}s）`,
      )
    } catch (e) {
      setError((e as Error).message || '整集白模预演拼接失败')
    } finally {
      setBusyAll(false)
    }
  }

  if (!open) return null

  const currentSrc = usingStitched ? animatic!.videoUrl : activeItem?.ready ? activeItem.videoUrl : ''
  const isBusyActive = Boolean(activeItem && busyShotId === activeItem.shotId)
  const isBoundActive = Boolean(activeItem && boundShotIds[activeItem.shotId])
  const effectiveDuration = usingStitched ? animatic!.duration : readyDuration || totalDuration
  const progressPct = effectiveDuration > 0 ? Math.min(100, Math.max(0, (playTime / effectiveDuration) * 100)) : 0
  const epLabel = `EP${String(epNo).padStart(2, '0')}`

  return (
    <div
      className="wba-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`第 ${epNo} 集整集白模预演`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      data-whitebox-animatic-modal
    >
      <div className="wba-modal">
        {/* ---------- 顶部 52px 极简毛玻璃全局栏 ---------- */}
        <header className="wba-header">
          <div className="wba-header-left">
            <Clapperboard size={15} aria-hidden="true" />
            <h2 className="wba-title">整集白模预演</h2>
            <span className="wba-spec-mono">
              {epLabel} · {totalShots} 镜 · {totalDuration.toFixed(1)}s
            </span>
          </div>

          <div className="wba-header-center">
            <CapModelSelect
              cap="text"
              label=""
              settings={settings}
              value={modelKey}
              onChange={setModelKey}
              storageKey={PREVIS_TEXT_MODEL_STORAGE_KEY}
              className="wba-header-select"
              compact
              disabled={busyAll}
            />
            <SkillSelect
              kind="whitebox"
              label=""
              value={skillId}
              onChange={setSkillId}
              storageKey={SKILL_STORAGE_KEYS.whitebox}
              className="wba-header-select"
              ariaLabel="选择全局白模技能"
              compact
              disabled={busyAll}
            />
          </div>

          <div className="wba-header-right">
            <span className="wba-free-dot-pill">
              <span className="wba-free-dot" aria-hidden="true" />
              0 积分免费彩排
            </span>
            <button
              type="button"
              className="wba-fill-btn"
              disabled={busyAll || totalShots === 0}
              onClick={() => void handleBuildAnimatic(true)}
              data-wba-fill-missing
            >
              {busyAll ? (
                <>
                  <Loader2 size={13} className="spin" aria-hidden="true" />
                  处理中…
                </>
              ) : missingCount > 0 ? (
                <>
                  <Sparkles size={13} aria-hidden="true" />
                  批量补齐缺失镜
                </>
              ) : (
                <>
                  <Play size={13} aria-hidden="true" />
                  重新拼接
                </>
              )}
            </button>
            <button
              type="button"
              className="wba-close-btn"
              onClick={onClose}
              aria-label="关闭整集白模预演弹窗"
            >
              <X size={15} />
            </button>
          </div>
        </header>

        {/* ---------- 主视口 (68%) + 杂志风精修栏 (356px) ---------- */}
        <div className="wba-body">
          <div className="wba-stage-col">
            <div className="wba-stage-modebar">
              <div className="wba-mode-seg" role="tablist" aria-label="主视口模式">
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewportMode === 'video'}
                  className={`wba-mode-btn ${viewportMode === 'video' ? 'is-active' : ''}`}
                  onClick={() => setViewportMode('video')}
                  data-wba-mode-video
                >
                  <Film size={12} aria-hidden="true" />
                  成片预览
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={viewportMode === '3d'}
                  className={`wba-mode-btn ${viewportMode === '3d' ? 'is-active' : ''}`}
                  onClick={() => setViewportMode('3d')}
                  data-wba-mode-3d
                >
                  <Box size={12} aria-hidden="true" />
                  3D 交互摆位
                </button>
              </div>
              {viewportMode === '3d' ? (
                <span className="wba-mode-hint">拖拽角色调站位/朝向 · 旋转视口定起止机位 · 0 积分重渲</span>
              ) : null}
            </div>
            <div className="wba-stage">
              <div className="wba-player-wrap" ref={playerWrapRef}>
                {/* 极微弱电影安全框四角标 */}
                <span className="wba-safe-corner is-tl" aria-hidden="true" />
                <span className="wba-safe-corner is-tr" aria-hidden="true" />
                <span className="wba-safe-corner is-bl" aria-hidden="true" />
                <span className="wba-safe-corner is-br" aria-hidden="true" />

                {viewportMode === '3d' ? (
                  <WhiteboxBlockingViewport
                    previsJson={draftPrevis}
                    activeCharIndex={Math.min(activeCharIdx, Math.max(0, draftPrevis.characters.length - 1))}
                    onSelectCharIndex={setActiveCharIdx}
                    onChangePrevisJson={setDraftPrevis}
                    disabled={busyAll || isBusyActive}
                  />
                ) : currentSrc ? (
                  <>
                    <video
                      ref={videoRef}
                      key={currentSrc}
                      src={currentSrc}
                      autoPlay
                      playsInline
                      muted={!usingStitched}
                      onClick={handleTogglePlay}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onTimeUpdate={handleVideoTimeUpdate}
                      onEnded={handleSingleEnded}
                    />
                    {activeItem ? (
                      <div className="wba-monitor-badge" data-wba-caption>
                        <span className="wba-monitor-shot">
                          镜 {String(activeIndex + 1).padStart(2, '0')} / {String(totalShots).padStart(2, '0')}
                        </span>
                        <span className="wba-monitor-sep">·</span>
                        <span>{activeItem.move}</span>
                        <span className="wba-monitor-sep">·</span>
                        <span className="wba-monitor-free">0 积分</span>
                      </div>
                    ) : null}

                    {/* 底部悬浮磨砂播控条 */}
                    <div className="wba-monitor-controls">
                      <div
                        className="wba-progress-track"
                        role="slider"
                        aria-label="播放进度"
                        aria-valuemin={0}
                        aria-valuemax={Math.round(effectiveDuration)}
                        aria-valuenow={Math.round(playTime)}
                        tabIndex={0}
                        onClick={handleSeekBarClick}
                      >
                        <div className="wba-progress-fill" style={{ width: `${progressPct}%` }} />
                      </div>
                      <div className="wba-controls-row">
                        <div className="wba-controls-left">
                          <button
                            type="button"
                            className="wba-ctrl-ico"
                            onClick={handleTogglePlay}
                            aria-label={isPlaying ? '暂停' : '播放'}
                          >
                            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
                          </button>
                          <span className="wba-time-readout">
                            {formatClock(playTime)} / {formatClock(effectiveDuration)}
                          </span>
                        </div>
                        <div className="wba-controls-right">
                          <button
                            type="button"
                            className={`wba-ctrl-pill ${includeAudio ? 'is-on' : ''}`}
                            onClick={() => {
                              setIncludeAudio((v) => !v)
                              setAnimatic(null)
                            }}
                            title="拼接或连播时叠加各分镜已生成的台词配音轨"
                          >
                            {includeAudio ? <Volume2 size={12} /> : <VolumeX size={12} />}
                            <span>配音</span>
                          </button>
                          <button
                            type="button"
                            className={`wba-ctrl-ico ${loopPlay ? 'is-on' : ''}`}
                            onClick={() => setLoopPlay((v) => !v)}
                            title="循环播放"
                            aria-label="循环播放"
                          >
                            <Repeat size={13} />
                          </button>
                          <button
                            type="button"
                            className="wba-ctrl-ico"
                            onClick={handleFullscreen}
                            title="全屏"
                            aria-label="全屏"
                          >
                            <Maximize2 size={13} />
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="wbp-empty">
                    <p className="wbp-empty-hint">
                      {activeItem
                        ? `${activeItem.no} 尚未生成白模预演，可在右侧微调提示词后点击重渲，或点击顶栏「批量补齐缺失镜」一键生成整集。`
                        : `当前第 ${epNo} 集暂无分镜。`}
                    </p>
                    <button
                      type="button"
                      className="wba-fill-btn"
                      disabled={busyAll || totalShots === 0}
                      onClick={() => void handleBuildAnimatic(true)}
                    >
                      <Sparkles size={13} aria-hidden="true" />
                      批量补齐缺失镜
                    </button>
                  </div>
                )}
              </div>
              <audio ref={voiceAudioRef} hidden />
            </div>

            {/* 监视器底角操作栏：左下导出整集 Animatic + 右下纯白胶囊「设为参考视频」 */}
            <div className="wba-stage-bar">
              <div className="wba-stage-bar-left">
                {animatic?.videoUrl ? (
                  <a
                    className="wba-ghost-btn"
                    href={animatic.videoUrl}
                    download={`whitebox-animatic-E${String(epNo).padStart(2, '0')}.mp4`}
                    data-wba-export
                  >
                    <Download size={13} aria-hidden="true" />
                    导出整集 Animatic
                  </a>
                ) : (
                  <button
                    type="button"
                    className="wba-ghost-btn"
                    disabled={busyAll || readyCount === 0}
                    onClick={() => void handleBuildAnimatic(false)}
                    title="把当前已就绪的白模分镜拼接导出为连续 MP4"
                  >
                    <Download size={13} aria-hidden="true" />
                    导出整集 Animatic
                  </button>
                )}
                {activeItem?.dialogue ? (
                  <span className="wba-stage-dialogue" title={activeItem.dialogue}>
                    “{activeItem.dialogue.slice(0, 44)}”
                  </span>
                ) : null}
              </div>

              <button
                type="button"
                className={`wba-ref-capsule ${isBoundActive ? 'is-bound' : ''}`}
                disabled={busyAll || isBusyActive || !activeItem?.ready}
                onClick={handleBindRefActive}
                data-wba-bind-ref
              >
                {isBoundActive ? (
                  <>
                    <Check size={13} aria-hidden="true" />
                    已设为参考视频
                  </>
                ) : (
                  <>
                    <Star size={13} aria-hidden="true" />
                    设为参考视频
                  </>
                )}
              </button>
            </div>
          </div>

          {/* 右侧 356px：杂志风单镜走位精修栏 */}
          <aside className="wba-editor" aria-label="当前分镜精修" data-wba-editor>
            {activeItem ? (
              <>
                <div className="wba-editor-head">
                  <div className="wba-editor-title-wrap">
                    <span className="wba-editor-shot">{activeItem.no}</span>
                    <span className="wba-editor-meta">
                      {activeItem.size} · {activeItem.move}
                    </span>
                  </div>
                  <span className="wba-editor-dur">{activeItem.seconds.toFixed(1)}s</span>
                </div>

                <div className="wba-editor-scroll">
                  <label className="wba-editor-field">
                    <span className="wba-editor-label">导演走位提示词</span>
                    <textarea
                      className="wba-editor-textarea"
                      rows={4}
                      value={activePrompt}
                      disabled={busyAll || isBusyActive}
                      onChange={(e) =>
                        setPromptDrafts((prev) => ({
                          ...prev,
                          [activeItem.shotId]: e.target.value,
                        }))
                      }
                      placeholder="输入或修改人物走位、动作与运镜节奏…"
                      data-wba-director-prompt
                    />
                  </label>

                  {/* P1：电影取景器微图导演专业词快捷区 */}
                  <div className="wba-cue-bar" data-wba-cue-bar>
                    <CameraLexiconPicker
                      groups={DEFAULT_CAMERA_LEXICON_GROUPS}
                      activeGroup={activeCueGroup}
                      onGroupChange={setActiveCueGroup}
                      selectedIds={selectedLexiconIds}
                      disabled={busyAll || isBusyActive}
                      compact
                      emptyHint="悬停取景器微图查看释义，点击一键插入提示词并联动参数"
                      onSelect={applyDirectorLexicon}
                    />
                  </div>

                  {/* P0：可折叠结构化镜头与调度参数 */}
                  <div className="wba-groups-list">
                  {/* 1. 景别与焦段 */}
                  <section className="wba-group">
                    <button type="button" className="wba-group-head" onClick={() => toggleGroup('lens')}>
                      <span>景别与焦段</span>
                      <span className="wba-group-summary">
                        {PREVIS_SHOT_SIZE_OPTIONS.find((o) => o.value === draftPrevis.camera.shotSize)?.short || 'MS'} ·{' '}
                        {draftPrevis.camera.focalLengthMm}mm
                        {openGroups.lens ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                    </button>
                    {openGroups.lens ? (
                      <div className="wba-group-body">
                        <div className="wba-chip-row">
                          {PREVIS_SHOT_SIZE_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              className={`wba-chip ${draftPrevis.camera.shotSize === opt.value ? 'is-on' : ''}`}
                              disabled={busyAll || isBusyActive}
                              onClick={() =>
                                updateDraftPrevis((p) => {
                                  p.camera.shotSize = opt.value as PrevisShotSize
                                  p.camera.focalLengthMm = opt.defaultLens
                                  delete p.camera.startPos
                                  delete p.camera.endPos
                                  return p
                                })
                              }
                            >
                              {opt.short}
                            </button>
                          ))}
                        </div>
                        <div className="wba-slider-row">
                          <span className="wba-tweak-label">焦段</span>
                          <input
                            type="range"
                            min={18}
                            max={135}
                            step={1}
                            value={draftPrevis.camera.focalLengthMm || 35}
                            disabled={busyAll || isBusyActive}
                            onChange={(e) => {
                              const v = Number(e.target.value)
                              updateDraftPrevis((p) => {
                                p.camera.focalLengthMm = v
                                return p
                              })
                            }}
                          />
                          <span className="wba-slider-val">{draftPrevis.camera.focalLengthMm || 35}mm</span>
                        </div>
                        <div className="wba-chip-row">
                          {PREVIS_FOCAL_QUICK_STOPS.map((mm) => (
                            <button
                              key={mm}
                              type="button"
                              className={`wba-chip ${draftPrevis.camera.focalLengthMm === mm ? 'is-on' : ''}`}
                              disabled={busyAll || isBusyActive}
                              onClick={() =>
                                updateDraftPrevis((p) => {
                                  p.camera.focalLengthMm = mm
                                  return p
                                })
                              }
                            >
                              {mm}mm
                            </button>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </section>

                  {/* 2. 机位与构图 */}
                  <section className="wba-group">
                    <button type="button" className="wba-group-head" onClick={() => toggleGroup('camera')}>
                      <span>机位与构图</span>
                      <span className="wba-group-summary">
                        {PREVIS_ANGLE_OPTIONS.find((o) => o.value === (draftPrevis.camera.anglePreset || 'eye_level'))?.label} ·{' '}
                        {draftPrevis.camera.rollDeg || 0}°
                        {openGroups.camera ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                    </button>
                    {openGroups.camera ? (
                      <div className="wba-group-body">
                        <div className="wba-chip-row">
                          {PREVIS_ANGLE_OPTIONS.map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              className={`wba-chip ${(draftPrevis.camera.anglePreset || 'eye_level') === opt.value ? 'is-on' : ''}`}
                              disabled={busyAll || isBusyActive}
                              onClick={() =>
                                updateDraftPrevis((p) => {
                                  p.camera.anglePreset = opt.value as PrevisAnglePreset
                                  delete p.camera.startPos
                                  delete p.camera.endPos
                                  return p
                                })
                              }
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                        <div className="wba-slider-row">
                          <span className="wba-tweak-label">荷兰斜角</span>
                          <input
                            type="range"
                            min={-30}
                            max={30}
                            step={1}
                            value={draftPrevis.camera.rollDeg ?? 0}
                            disabled={busyAll || isBusyActive}
                            onChange={(e) => {
                              const v = Number(e.target.value)
                              updateDraftPrevis((p) => {
                                p.camera.rollDeg = v
                                return p
                              })
                            }}
                          />
                          <span className="wba-slider-val">{draftPrevis.camera.rollDeg ?? 0}°</span>
                        </div>
                      </div>
                    ) : null}
                  </section>

                  {/* 3. 运镜与节奏 */}
                  <section className="wba-group">
                    <button type="button" className="wba-group-head" onClick={() => toggleGroup('motion')}>
                      <span>运镜与节奏</span>
                      <span className="wba-group-summary">
                        {previsMoveLabel(draftPrevis.camera.moveType)} · {draftPrevis.duration}s
                        {openGroups.motion ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                    </button>
                    {openGroups.motion ? (
                      <div className="wba-group-body">
                        <div className="wba-tweaks-grid">
                          <label className="wba-tweak-pill">
                            <span className="wba-tweak-label">运镜方式</span>
                            <select
                              aria-label="摄像机运镜"
                              value={draftPrevis.camera.moveType}
                              disabled={busyAll || isBusyActive}
                              onChange={(e) => {
                                const moveType = e.target.value as PrevisCameraMove
                                updateDraftPrevis((p) => {
                                  p.camera.moveType = moveType
                                  delete p.camera.startPos
                                  delete p.camera.endPos
                                  return p
                                })
                              }}
                            >
                              {PREVIS_MOVE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="wba-tweak-pill">
                            <span className="wba-tweak-label">运镜缓动</span>
                            <select
                              aria-label="运镜缓动"
                              value={draftPrevis.camera.easing || 'smoothstep'}
                              disabled={busyAll || isBusyActive}
                              onChange={(e) => {
                                const easing = e.target.value as PrevisEasing
                                updateDraftPrevis((p) => {
                                  p.camera.easing = easing
                                  return p
                                })
                              }}
                            >
                              {PREVIS_EASING_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                        <div className="wba-slider-row">
                          <span className="wba-tweak-label">运镜幅度</span>
                          <input
                            type="range"
                            min={0.3}
                            max={2.0}
                            step={0.1}
                            value={draftPrevis.camera.moveScale ?? 1}
                            disabled={busyAll || isBusyActive}
                            onChange={(e) => {
                              const v = Number(e.target.value)
                              updateDraftPrevis((p) => {
                                p.camera.moveScale = v
                                delete p.camera.startPos
                                delete p.camera.endPos
                                return p
                              })
                            }}
                          />
                          <span className="wba-slider-val">{(draftPrevis.camera.moveScale ?? 1).toFixed(1)}x</span>
                        </div>
                        <div className="wba-slider-row">
                          <span className="wba-tweak-label">动作速率</span>
                          <input
                            type="range"
                            min={0.4}
                            max={2.2}
                            step={0.1}
                            value={draftPrevis.characters[0]?.actionSpeed ?? 1}
                            disabled={busyAll || isBusyActive}
                            onChange={(e) => {
                              const v = Number(e.target.value)
                              updateDraftPrevis((p) => {
                                p.characters.forEach((c) => {
                                  c.actionSpeed = v
                                })
                                return p
                              })
                            }}
                          />
                          <span className="wba-slider-val">{(draftPrevis.characters[0]?.actionSpeed ?? 1).toFixed(1)}x</span>
                        </div>
                        <div className="wba-slider-row">
                          <span className="wba-tweak-label">时长</span>
                          <input
                            type="range"
                            min={2}
                            max={12}
                            step={1}
                            value={draftPrevis.duration || 5}
                            disabled={busyAll || isBusyActive}
                            onChange={(e) => {
                              const v = Number(e.target.value)
                              updateDraftPrevis((p) => {
                                p.duration = v
                                return p
                              })
                            }}
                          />
                          <span className="wba-slider-val">{draftPrevis.duration || 5}s</span>
                        </div>
                      </div>
                    ) : null}
                  </section>

                  {/* 4. 角色调度与场景道具 */}
                  <section className="wba-group">
                    <button type="button" className="wba-group-head" onClick={() => toggleGroup('staging')}>
                      <span>角色与场景道具</span>
                      <span className="wba-group-summary">
                        {draftPrevis.characters.length} 人 ·{' '}
                        {PREVIS_SCENE_OPTIONS.find((o) => o.value === draftPrevis.scene.preset)?.label || '室内'}
                        {openGroups.staging ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                    </button>
                    {openGroups.staging ? (
                      <div className="wba-group-body">
                        <div className="wba-tweaks-grid">
                          <label className="wba-tweak-pill">
                            <span className="wba-tweak-label">场景</span>
                            <select
                              aria-label="场景模板"
                              value={draftPrevis.scene.preset}
                              disabled={busyAll || isBusyActive}
                              onChange={(e) => {
                                const preset = e.target.value as PrevisScenePreset
                                updateDraftPrevis((p) => {
                                  p.scene.preset = preset
                                  return p
                                })
                              }}
                            >
                              {PREVIS_SCENE_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="wba-tweak-pill">
                            <span className="wba-tweak-label">白模布光</span>
                            <select
                              aria-label="白模布光"
                              value={draftPrevis.scene.lightingPreset || 'three_point'}
                              disabled={busyAll || isBusyActive}
                              onChange={(e) => {
                                const lp = e.target.value as PrevisLightingPreset
                                updateDraftPrevis((p) => {
                                  p.scene.lightingPreset = lp
                                  return p
                                })
                              }}
                            >
                              {PREVIS_LIGHTING_OPTIONS.map((opt) => (
                                <option key={opt.value} value={opt.value}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>

                        <div className="wba-chip-row">
                          {PREVIS_PROP_OPTIONS.map((prop) => {
                            const has = (draftPrevis.scene.props || []).includes(prop.value)
                            return (
                              <button
                                key={prop.value}
                                type="button"
                                className={`wba-chip ${has ? 'is-on' : ''}`}
                                disabled={busyAll || isBusyActive}
                                onClick={() =>
                                  updateDraftPrevis((p) => {
                                    const list = new Set(p.scene.props || [])
                                    if (list.has(prop.value)) list.delete(prop.value)
                                    else list.add(prop.value)
                                    p.scene.props = Array.from(list)
                                    return p
                                  })
                                }
                              >
                                {prop.label}
                              </button>
                            )
                          })}
                        </div>

                        {/* 角色切换与单角调度 */}
                        {(() => {
                          const cIdx = Math.min(activeCharIdx, Math.max(0, draftPrevis.characters.length - 1))
                          const c = draftPrevis.characters[cIdx]
                          if (!c) return null
                          const curPose = c.actions?.[c.actions.length - 1]?.pose || 'stand_idle'
                          return (
                            <div className="wba-char-box">
                              <div className="wba-chip-row">
                                {draftPrevis.characters.map((ch, idx) => (
                                  <button
                                    key={ch.id || idx}
                                    type="button"
                                    className={`wba-chip ${cIdx === idx ? 'is-on' : ''}`}
                                    onClick={() => setActiveCharIdx(idx)}
                                  >
                                    {ch.name || `角色${idx + 1}`}
                                  </button>
                                ))}
                              </div>
                              <label className="wba-tweak-pill">
                                <span className="wba-tweak-label">姿态动作</span>
                                <select
                                  aria-label="角色姿态"
                                  value={curPose === 'stand_back' ? 'turn_around' : curPose}
                                  disabled={busyAll || isBusyActive}
                                  onChange={(e) => {
                                    const pose = e.target.value as PrevisActionPose
                                    updateDraftPrevis((p) => {
                                      const target = p.characters[cIdx]
                                      if (target) target.actions = [{ t: 0, pose }]
                                      return p
                                    })
                                  }}
                                >
                                  {PREVIS_ACTION_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {opt.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div className="wba-slider-row">
                                <span className="wba-tweak-label">身高</span>
                                <input
                                  type="range"
                                  min={1.35}
                                  max={2.05}
                                  step={0.01}
                                  value={c.height ?? 1.72}
                                  disabled={busyAll || isBusyActive}
                                  onChange={(e) => {
                                    const h = Number(e.target.value)
                                    updateDraftPrevis((p) => {
                                      if (p.characters[cIdx]) p.characters[cIdx].height = h
                                      return p
                                    })
                                  }}
                                />
                                <span className="wba-slider-val">{(c.height ?? 1.72).toFixed(2)}m</span>
                              </div>
                              <div className="wba-slider-row">
                                <span className="wba-tweak-label">起/止朝向</span>
                                <input
                                  type="range"
                                  min={-180}
                                  max={180}
                                  step={5}
                                  value={c.startYawDeg}
                                  disabled={busyAll || isBusyActive}
                                  onChange={(e) => {
                                    const yaw = Number(e.target.value)
                                    updateDraftPrevis((p) => {
                                      if (p.characters[cIdx]) {
                                        p.characters[cIdx].startYawDeg = yaw
                                        p.characters[cIdx].endYawDeg = yaw
                                      }
                                      return p
                                    })
                                  }}
                                />
                                <span className="wba-slider-val">{Math.round(c.startYawDeg)}°</span>
                              </div>
                              <div className="wba-num-grid">
                                <label className="wba-num-cell">
                                  <span>起位 X</span>
                                  <input
                                    type="number"
                                    step={0.1}
                                    value={c.startPos[0]}
                                    disabled={busyAll || isBusyActive}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0
                                      updateDraftPrevis((p) => {
                                        if (p.characters[cIdx]) p.characters[cIdx].startPos[0] = v
                                        return p
                                      })
                                    }}
                                  />
                                </label>
                                <label className="wba-num-cell">
                                  <span>起位 Y</span>
                                  <input
                                    type="number"
                                    step={0.1}
                                    value={c.startPos[1]}
                                    disabled={busyAll || isBusyActive}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0
                                      updateDraftPrevis((p) => {
                                        if (p.characters[cIdx]) p.characters[cIdx].startPos[1] = v
                                        return p
                                      })
                                    }}
                                  />
                                </label>
                                <label className="wba-num-cell">
                                  <span>止位 X</span>
                                  <input
                                    type="number"
                                    step={0.1}
                                    value={c.endPos[0]}
                                    disabled={busyAll || isBusyActive}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0
                                      updateDraftPrevis((p) => {
                                        if (p.characters[cIdx]) p.characters[cIdx].endPos[0] = v
                                        return p
                                      })
                                    }}
                                  />
                                </label>
                                <label className="wba-num-cell">
                                  <span>止位 Y</span>
                                  <input
                                    type="number"
                                    step={0.1}
                                    value={c.endPos[1]}
                                    disabled={busyAll || isBusyActive}
                                    onChange={(e) => {
                                      const v = Number(e.target.value) || 0
                                      updateDraftPrevis((p) => {
                                        if (p.characters[cIdx]) p.characters[cIdx].endPos[1] = v
                                        return p
                                      })
                                    }}
                                  />
                                </label>
                              </div>
                            </div>
                          )
                        })()}
                      </div>
                    ) : null}
                  </section>
                  </div>

                  {error ? <div className="wbp-error">{error}</div> : null}
                </div>

                <div className="wba-editor-footer">
                  <button
                    type="button"
                    className={`wba-rerender-capsule ${controlsDirty || promptDirty ? 'is-dirty' : ''}`}
                    disabled={busyAll || isBusyActive}
                    onClick={() => void handleRerenderActive()}
                    data-wba-rerender-shot
                  >
                    {isBusyActive ? (
                      <>
                        <Loader2 size={13} className="spin" aria-hidden="true" />
                        渲染中…
                      </>
                    ) : (
                      <>
                        <RefreshCw size={13} aria-hidden="true" />
                        0 积分重渲本镜
                      </>
                    )}
                  </button>
                </div>
              </>
            ) : (
              <div className="wbp-empty-hint">请从底部时间轴选择分镜</div>
            )}
          </aside>
        </div>

        {/* ---------- 最底部通栏：84px 电影胶片感等比时间轴 ---------- */}
        <footer className="wba-footer">
          <div className="wba-timeline-wrap" aria-label="分镜时间轴">
            {items.map((item, idx) => {
              const widthPx = Math.round(Math.max(96, Math.min(230, item.seconds * 32)))
              const isActive = idx === activeIndex
              const isGenBusy = busyShotId === item.shotId
              return (
                <div
                  key={item.nodeId}
                  ref={isActive ? activeBlockRef : undefined}
                  role="button"
                  tabIndex={0}
                  className={`wba-block ${isActive ? 'wba-block--active' : ''} ${!item.ready ? 'wba-block--missing' : ''}`}
                  style={{ width: `${widthPx}px` }}
                  onClick={() => jumpToShot(idx)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      jumpToShot(idx)
                    }
                  }}
                  title={`${item.no} · ${item.seconds}s · ${item.size} · ${item.move}`}
                >
                  {isActive ? <span className="wba-playhead" aria-hidden="true" /> : null}
                  {item.ready && item.thumbUrl ? (
                    <img className="wba-block-thumb" src={item.thumbUrl} alt="" loading="lazy" />
                  ) : null}
                  <div className="wba-block-top">
                    <span className="wba-block-no">{item.no}</span>
                    <span className="wba-block-dur">{item.seconds.toFixed(1)}s</span>
                  </div>
                  <div className="wba-block-bottom">
                    <span className="wba-block-move">
                      {item.ready ? item.move : '待生成'}
                    </span>
                    {!item.ready ? (
                      <button
                        type="button"
                        className="wba-block-gen"
                        disabled={busyAll || Boolean(busyShotId)}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleGenerateOne(item)
                        }}
                      >
                        {isGenBusy ? '…' : '生成'}
                      </button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
        </footer>
      </div>
    </div>
  )
}
