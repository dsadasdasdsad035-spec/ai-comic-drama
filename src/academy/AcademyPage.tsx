import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Download,
  Edit3,
  GraduationCap,
  ListChecks,
  Loader2,
  LogIn,
  PartyPopper,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Trophy,
  X,
} from 'lucide-react'
import {
  AcademyApiError,
  completeAcademyChapter,
  createAdminChapter,
  createAdminCourse,
  deleteAdminChapter,
  deleteAdminCourse,
  enrollAcademyCourse,
  exportAcademyCourseZip,
  getAcademyCourseDetail,
  listAcademyCourses,
  updateAdminChapter,
  updateAdminCourse,
} from './academyApi'
import type {
  AcademyChapter,
  AcademyCourseDetail,
  AcademyCourseSummary,
  AcademyEnrollmentStatus,
  AdminChapterPayload,
  AdminCoursePayload,
} from './academyTypes'
import { extractChapterSubsections, type AcademySubsectionSummary } from './academyMarkdown'
import {
  findSubsectionByParam,
  getSubsectionShareKey,
  isAcademyHash,
  parseAcademyHash,
  replaceAcademyHash,
  type AcademyShareParams,
} from './academyShareLink'
import { AcademyChapterDetail, type SectionJumpRequest } from './AcademyChapterDetail'
import {
  AcademyConfirmDialog,
  ChapterEditorModal,
  CourseEditorModal,
} from './AcademyAdminModals'
import {
  isSameAcademySnapshot,
  readCachedAcademyCourseDetail,
  removeCachedAcademyCourseDetail,
  resolveInitialAcademySnapshot,
  writeCachedAcademyCourseDetail,
  writeCachedAcademyCourses,
  type InitialAcademySnapshot,
} from './academyCache'
import './academy.css'

export interface AcademyPageProps {
  /** 当前用户是否为管理员；非管理员彻底隐藏所有编辑/新增/删除控件 */
  isAdmin: boolean
  /** 当前是否已登录云端账号 */
  isLoggedIn: boolean
  /** 会话探测是否已完成 */
  accountReady?: boolean
  /** 跳转登录页 */
  onLogin: () => void
  /** 一键跳转去创作（分镜画布/项目） */
  onGoCreate: () => void
  /** 一键跳转去素材库 */
  onGoAssets: () => void
  /** 完课奖励发放成功后刷新全局余额 */
  onRewardGranted?: () => void
}

interface ToastState {
  type: 'ok' | 'danger'
  message: string
}

const SKELETON_SIDEBAR_CHAPTERS = [
  { id: 'ch-1', width: '78%', expanded: true },
  { id: 'ch-2', width: '68%', expanded: false },
  { id: 'ch-3', width: '84%', expanded: false },
  { id: 'ch-4', width: '62%', expanded: false },
  { id: 'ch-5', width: '74%', expanded: false },
  { id: 'ch-6', width: '70%', expanded: false },
] as const

const SKELETON_SIDEBAR_SUBS = ['72%', '86%', '64%'] as const

const AcademyHeroSkeleton: React.FC = () => (
  <div className="ac-hero-main ac-skel-hero" aria-hidden="true">
    <div className="ac-hero-identity">
      <div className="ac-hero-eyebrow">
        <span className="ac-skel-bar ac-skel-on-panel ac-skel-pill" style={{ width: 88, height: 22 }} />
        <span className="ac-skel-bar ac-skel-on-panel ac-skel-pill" style={{ width: 72, height: 22 }} />
      </div>
      <div className="ac-skel-bar ac-skel-on-panel" style={{ width: '48%', maxWidth: 320, height: 24 }} />
      <div className="ac-skel-bar ac-skel-on-panel" style={{ width: '74%', maxWidth: 520, height: 14 }} />
    </div>
    <div className="ac-incentive-card ac-skel-incentive-card">
      <div className="ac-incentive-top">
        <span className="ac-skel-bar" style={{ width: 64, height: 13 }} />
        <span className="ac-skel-bar" style={{ width: 44, height: 13 }} />
      </div>
      <div className="ac-skel-bar ac-skel-pill" style={{ width: '100%', height: 7 }} />
      <div className="ac-skel-bar" style={{ width: '100%', height: 32, borderRadius: 'var(--r-md)' }} />
    </div>
  </div>
)

const AcademyDetailSkeleton: React.FC = () => (
  <div className="ac-detail ac-skel-detail" aria-hidden="true">
    <div className="ac-chapter-top">
      <div className="ac-chapter-header">
        <div className="ac-chapter-header-left ac-skel-stack">
          <div className="ac-chapter-kicker-row">
            <span className="ac-skel-bar ac-skel-pill" style={{ width: 58, height: 20 }} />
            <span className="ac-skel-bar ac-skel-pill" style={{ width: 68, height: 20 }} />
          </div>
          <div className="ac-skel-bar" style={{ width: '58%', height: 28 }} />
          <div className="ac-skel-bar" style={{ width: '82%', height: 15 }} />
        </div>
        <div className="ac-chapter-header-actions">
          <span className="ac-skel-bar" style={{ width: 92, height: 32, borderRadius: 'var(--r-md)' }} />
          <span className="ac-skel-bar" style={{ width: 118, height: 32, borderRadius: 'var(--r-md)' }} />
        </div>
      </div>
    </div>

    <div className="ac-skel-section">
      <div className="ac-skel-bar" style={{ width: '38%', height: 20 }} />
      <div className="ac-skel-lines">
        <div className="ac-skel-bar" style={{ width: '100%', height: 14 }} />
        <div className="ac-skel-bar" style={{ width: '94%', height: 14 }} />
        <div className="ac-skel-bar" style={{ width: '76%', height: 14 }} />
      </div>
      <div className="ac-skel-block ac-skel-media-card" />
    </div>

    <div className="ac-skel-section">
      <div className="ac-skel-bar" style={{ width: '32%', height: 20 }} />
      <div className="ac-skel-lines">
        <div className="ac-skel-bar" style={{ width: '98%', height: 14 }} />
        <div className="ac-skel-bar" style={{ width: '90%', height: 14 }} />
        <div className="ac-skel-bar" style={{ width: '68%', height: 14 }} />
      </div>
    </div>
  </div>
)

const AcademyBodySkeleton: React.FC = () => (
  <div
    className="ac-body ac-skel-body"
    role="status"
    aria-busy="true"
    aria-label="正在加载学院课程内容"
    data-academy-skeleton
  >
    <aside className="ac-sidebar" aria-hidden="true">
      <div className="ac-sidebar-head">
        <span className="ac-skel-bar" style={{ width: 84, height: 15 }} />
        <span className="ac-skel-bar ac-skel-pill" style={{ width: 34, height: 14 }} />
      </div>
      <div className="ac-sidebar-list ac-skel-sidebar-list">
        {SKELETON_SIDEBAR_CHAPTERS.map((item) => (
          <div key={item.id} className="ac-skel-chapter-group">
            <div className="ac-skel-chapter-row">
              <span className="ac-skel-bar" style={{ width: 16, height: 16, borderRadius: 'var(--r-sm)' }} />
              <span className="ac-skel-bar" style={{ width: 22, height: 14 }} />
              <span className="ac-skel-bar" style={{ width: item.width, height: 14 }} />
            </div>
            {item.expanded && (
              <div className="ac-sub-tree ac-skel-sub-tree">
                {SKELETON_SIDEBAR_SUBS.map((w, idx) => (
                  <div key={idx} className="ac-skel-sub-row">
                    <span className="ac-skel-bar" style={{ width: 24, height: 12 }} />
                    <span className="ac-skel-bar" style={{ width: w, height: 12 }} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>
    </aside>

    <main className="ac-main">
      <AcademyDetailSkeleton />
    </main>
  </div>
)

export default function AcademyPage({
  isAdmin,
  isLoggedIn,
  accountReady = true,
  onLogin,
  onGoCreate,
  onRewardGranted,
}: AcademyPageProps) {
  const initialHashRef = useRef<AcademyShareParams | null>(null)
  if (initialHashRef.current === null) {
    initialHashRef.current =
      typeof window !== 'undefined' ? parseAcademyHash(window.location.hash) : {}
  }
  const initialSnapshotRef = useRef<InitialAcademySnapshot | null>(null)
  if (initialSnapshotRef.current === null) {
    initialSnapshotRef.current = resolveInitialAcademySnapshot(initialHashRef.current)
  }
  const initialSnapshot = initialSnapshotRef.current

  const [courses, setCourses] = useState<AcademyCourseSummary[]>(() => initialSnapshot.courses)
  const [selectedCourseId, setSelectedCourseId] = useState<string>(
    () => initialSnapshot.selectedCourseId,
  )
  const [courseDetail, setCourseDetail] = useState<AcademyCourseDetail | null>(
    () => initialSnapshot.courseDetail,
  )
  const [selectedChapterId, setSelectedChapterId] = useState<string>(
    () => initialSnapshot.selectedChapterId,
  )
  const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>(
    () => initialSnapshot.expandedChapters,
  )
  const [activeSectionId, setActiveSectionId] = useState<string | null>(
    () => initialSnapshot.activeSectionId,
  )
  const [sectionJumpRequest, setSectionJumpRequest] = useState<SectionJumpRequest | null>(() =>
    initialSnapshot.hydratedFromCache &&
    initialSnapshot.selectedChapterId &&
    initialSnapshot.activeSectionId
      ? {
          chapterId: initialSnapshot.selectedChapterId,
          sectionId: initialSnapshot.activeSectionId,
          nonce: 1,
        }
      : null,
  )
  const [courseMenuOpen, setCourseMenuOpen] = useState(false)

  const [loadingCourses, setLoadingCourses] = useState(() => !initialSnapshot.hydratedFromCache)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [pageError, setPageError] = useState<string | null>(null)

  const [enrolling, setEnrolling] = useState(false)
  const [completingChapterId, setCompletingChapterId] = useState<string | null>(null)

  // 400 creation_required 防刷校验引导条（在右侧头部打卡栏下方平滑展开）
  const [creationGate, setCreationGate] = useState<{ chapterId: string; message: string } | null>(null)

  // 完课领奖祝贺弹窗
  const [rewardModal, setRewardModal] = useState<{
    open: boolean
    credits: number
    alreadyGranted: boolean
    courseTitle: string
  }>({
    open: false,
    credits: 1,
    alreadyGranted: false,
    courseTitle: '',
  })

  // 管理员弹窗状态（仅 isAdmin 为真时渲染）
  const [courseModal, setCourseModal] = useState<{
    open: boolean
    mode: 'create' | 'edit'
    target: AcademyCourseSummary | null
  }>({ open: false, mode: 'create', target: null })

  const [chapterModal, setChapterModal] = useState<{
    open: boolean
    mode: 'create' | 'edit'
    target: AcademyChapter | null
  }>({ open: false, mode: 'create', target: null })

  const [confirmDelete, setConfirmDelete] = useState<{
    open: boolean
    kind: 'course' | 'chapter'
    id: string
    courseId: string
    title: string
  } | null>(null)

  const [adminBusy, setAdminBusy] = useState(false)
  const [exportingCourse, setExportingCourse] = useState(false)
  const exportingCourseRef = useRef(false)
  const mountedRef = useRef(true)

  // 站内 Toast
  const [toast, setToast] = useState<ToastState | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const jumpNonceRef = useRef(
    initialSnapshot.hydratedFromCache &&
      initialSnapshot.selectedChapterId &&
      initialSnapshot.activeSectionId
      ? 1
      : 0,
  )
  const loadSeqRef = useRef(0)
  const coursesRef = useRef<AcademyCourseSummary[]>([])
  const courseDetailRef = useRef<AcademyCourseDetail | null>(null)
  const selectedCourseIdRef = useRef<string>('')
  const selectedChapterIdRef = useRef<string>('')
  const mainScrollRef = useRef<HTMLDivElement>(null)
  const switcherRef = useRef<HTMLDivElement>(null)

  coursesRef.current = courses
  courseDetailRef.current = courseDetail
  selectedCourseIdRef.current = selectedCourseId
  selectedChapterIdRef.current = selectedChapterId

  const showToast = useCallback((type: 'ok' | 'danger', message: string) => {
    setToast({ type, message })
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3400)
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current)
    }
  }, [])

  // 当前选中大章节变化时，默认将其在左侧目录中展开
  useEffect(() => {
    if (!selectedChapterId) return
    setExpandedChapters((prev) => (prev[selectedChapterId] ? prev : { ...prev, [selectedChapterId]: true }))
  }, [selectedChapterId])

  // 多课程下拉点击外部 / Esc 收起
  useEffect(() => {
    if (!courseMenuOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setCourseMenuOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCourseMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [courseMenuOpen])

  // 完课祝贺弹窗 Esc 关闭
  useEffect(() => {
    if (!rewardModal.open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRewardModal((r) => ({ ...r, open: false }))
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [rewardModal.open])

  interface LoadDetailOptions {
    preferredChapterId?: string
    targetSection?: string | null
    resetSection?: boolean
    syncHash?: boolean
    silent?: boolean
    fromCache?: boolean
    seq?: number
  }

  const applyCourseDetailState = useCallback(
    (detail: AcademyCourseDetail, options: Omit<LoadDetailOptions, 'seq'> = {}) => {
      const {
        preferredChapterId,
        targetSection,
        resetSection = false,
        syncHash = false,
        silent = false,
        fromCache = false,
      } = options

      if (!fromCache) {
        writeCachedAcademyCourseDetail(detail)
      }

      const sameDetail = isSameAcademySnapshot(courseDetailRef.current, detail)
      if (!sameDetail) {
        setCourseDetail(detail)
      }

      setCourses((prev) => {
        let changed = false
        const next = prev.map((c) => {
          if (c.id !== detail.id) return c
          const updated: AcademyCourseSummary = {
            ...c,
            title: detail.title,
            description: detail.description,
            rewardCredits: detail.rewardCredits,
            durationDays: detail.durationDays,
            chapterCount: detail.chapterCount,
            completedCount: detail.completedCount,
            enrollment: detail.enrollment,
          }
          if (!isSameAcademySnapshot(c, updated)) {
            changed = true
            return updated
          }
          return c
        })
        if (changed) {
          if (!fromCache) writeCachedAcademyCourses(next)
          return next
        }
        return prev
      })

      const fallbackChapterId = selectedChapterIdRef.current
      const wantChapterId = preferredChapterId ?? fallbackChapterId
      const resolvedChapter =
        (wantChapterId ? detail.chapters.find((ch) => ch.id === wantChapterId) : undefined) ??
        detail.chapters[0] ??
        null
      const nextChapterId = resolvedChapter?.id ?? ''

      // 后台静默 SWR 校验时若章节与数据均未变化且无显式小节跳转请求，保持当前阅读态与滚动位置不抖动
      if (
        silent &&
        sameDetail &&
        nextChapterId === fallbackChapterId &&
        !targetSection &&
        !resetSection &&
        !syncHash
      ) {
        return
      }

      if (nextChapterId !== fallbackChapterId) {
        setSelectedChapterId(nextChapterId)
      }
      if (nextChapterId) {
        setExpandedChapters((prev) => (prev[nextChapterId] ? prev : { ...prev, [nextChapterId]: true }))
      }

      if (resolvedChapter && targetSection) {
        const subsections = extractChapterSubsections(resolvedChapter.id, resolvedChapter.contentMd)
        const matchedSub = findSubsectionByParam(subsections, targetSection)
        if (matchedSub) {
          setActiveSectionId(matchedSub.id)
          jumpNonceRef.current += 1
          setSectionJumpRequest({
            chapterId: resolvedChapter.id,
            sectionId: matchedSub.id,
            nonce: jumpNonceRef.current,
          })
          if (syncHash) {
            replaceAcademyHash({
              course: detail.id,
              chapter: resolvedChapter.id,
              section: getSubsectionShareKey(matchedSub, subsections),
            })
          }
          return
        }
        setActiveSectionId(null)
        setSectionJumpRequest(null)
        if (syncHash) {
          replaceAcademyHash({
            course: detail.id,
            chapter: resolvedChapter.id,
          })
        }
        return
      }

      if (resetSection) {
        setActiveSectionId(null)
        setSectionJumpRequest(null)
      }

      if (syncHash) {
        replaceAcademyHash({
          course: detail.id,
          chapter: nextChapterId || undefined,
        })
      }
    },
    [],
  )

  const loadCourseDetail = useCallback(
    async (
      courseId: string,
      preferredChapterIdOrOptions?: string | LoadDetailOptions,
    ) => {
      const options: LoadDetailOptions =
        typeof preferredChapterIdOrOptions === 'string'
          ? { preferredChapterId: preferredChapterIdOrOptions }
          : preferredChapterIdOrOptions ?? {}

      const seq = options.seq ?? ++loadSeqRef.current
      const isSilent = Boolean(options.silent)
      if (!courseId) {
        setCourseDetail(null)
        setSelectedChapterId('')
        return
      }
      if (!isSilent) {
        setLoadingDetail(true)
        setPageError(null)
      }
      try {
        const detail = await getAcademyCourseDetail(courseId)
        if (seq !== loadSeqRef.current) return
        applyCourseDetailState(detail, options)
      } catch (err) {
        if (seq !== loadSeqRef.current) return
        if (isSilent && courseDetailRef.current) {
          return
        }
        const msg = err instanceof Error ? err.message : '加载课程详情失败'
        setPageError(msg)
      } finally {
        if (!isSilent && seq === loadSeqRef.current) {
          setLoadingDetail(false)
        }
      }
    },
    [applyCourseDetailState],
  )

  const loadCourses = useCallback(
    async (
      preferredCourseId?: string,
      preferredChapterId?: string,
      targetSection?: string,
      syncHash = false,
      silent = false,
    ) => {
      const seq = ++loadSeqRef.current
      const isSilent = silent && Boolean(courseDetailRef.current)
      if (!isSilent) {
        setLoadingCourses(true)
        setPageError(null)
      }
      try {
        const list = await listAcademyCourses()
        if (seq !== loadSeqRef.current) return
        writeCachedAcademyCourses(list)
        if (!isSameAcademySnapshot(coursesRef.current, list)) {
          setCourses(list)
        }

        const matchedCourse = preferredCourseId
          ? list.find((c) => c.id === preferredCourseId)
          : undefined
        let nextCourseId = matchedCourse?.id || list[0]?.id || ''

        if (!nextCourseId) {
          setSelectedCourseId('')
          setCourseDetail(null)
          setSelectedChapterId('')
          return
        }

        // 若分享链接只带 chapter（未带 course）且存在多门课程，先查首门课，未命中则顺次检索其余课程
        if (!matchedCourse && preferredChapterId && list.length > 1) {
          if (!isSilent) {
            setLoadingDetail(true)
          }
          try {
            let resolvedDetail = await getAcademyCourseDetail(nextCourseId)
            if (seq !== loadSeqRef.current) return

            if (!resolvedDetail.chapters.some((ch) => ch.id === preferredChapterId)) {
              for (const candidate of list) {
                if (candidate.id === nextCourseId) continue
                try {
                  const candidateDetail = await getAcademyCourseDetail(candidate.id)
                  if (seq !== loadSeqRef.current) return
                  if (candidateDetail.chapters.some((ch) => ch.id === preferredChapterId)) {
                    nextCourseId = candidate.id
                    resolvedDetail = candidateDetail
                    break
                  }
                } catch {
                  /* 单个课程探测失败不影响其余课程回退 */
                }
              }
            }

            setSelectedCourseId(nextCourseId)
            applyCourseDetailState(resolvedDetail, {
              preferredChapterId,
              targetSection,
              resetSection: !isSilent && !targetSection,
              syncHash,
              silent: isSilent && courseDetailRef.current?.id === nextCourseId,
            })
          } finally {
            if (!isSilent && seq === loadSeqRef.current) {
              setLoadingDetail(false)
            }
          }
          return
        }

        const sameActiveCourse = courseDetailRef.current?.id === nextCourseId
        setSelectedCourseId(nextCourseId)
        await loadCourseDetail(nextCourseId, {
          preferredChapterId,
          targetSection,
          resetSection: !(isSilent && sameActiveCourse) && !targetSection,
          syncHash,
          silent: isSilent && sameActiveCourse,
          seq,
        })
      } catch (err) {
        if (seq !== loadSeqRef.current) return
        if (isSilent && courseDetailRef.current) {
          return
        }
        const msg = err instanceof Error ? err.message : '加载学院课程列表失败'
        setPageError(msg)
      } finally {
        if (seq === loadSeqRef.current) {
          setLoadingCourses(false)
        }
      }
    },
    [applyCourseDetailState, loadCourseDetail],
  )

  useEffect(() => {
    const initial = initialHashRef.current ?? {}
    const snap = initialSnapshotRef.current
    const warmHit = Boolean(snap?.hydratedFromCache)
    // 若缓存已命中并精准定位了初始链接目标，后台静默校验不覆写用户可能已切换的章节/小节
    const hashCourseMatched = !initial.course || snap?.selectedCourseId === initial.course
    const hashChapterMatched = !initial.chapter || snap?.selectedChapterId === initial.chapter
    const hashSectionMatched = !initial.section || Boolean(snap?.activeSectionId)
    const preserveInteractiveState =
      warmHit && hashCourseMatched && hashChapterMatched && hashSectionMatched

    void loadCourses(
      initial.course,
      preserveInteractiveState ? undefined : initial.chapter,
      preserveInteractiveState ? undefined : initial.section,
      false,
      warmHit,
    )
  }, [loadCourses])

  const applyHashNavigation = useCallback(
    async (params: AcademyShareParams) => {
      if (!params.course && !params.chapter && !params.section) return

      const currentCourses = coursesRef.current
      if (currentCourses.length === 0) {
        await loadCourses(params.course, params.chapter, params.section, false)
        return
      }

      const matchedCourse = params.course
        ? currentCourses.find((c) => c.id === params.course)
        : undefined
      if (matchedCourse && matchedCourse.id !== selectedCourseIdRef.current) {
        setCourseMenuOpen(false)
        setSelectedCourseId(matchedCourse.id)
        setSelectedChapterId('')
        setExpandedChapters({})
        setActiveSectionId(null)
        setSectionJumpRequest(null)
        setCreationGate(null)
        await loadCourseDetail(matchedCourse.id, {
          preferredChapterId: params.chapter,
          targetSection: params.section,
          resetSection: !params.section,
          syncHash: false,
        })
        return
      }

      const detail = courseDetailRef.current
      if (!detail) {
        await loadCourseDetail(matchedCourse?.id || selectedCourseIdRef.current || currentCourses[0].id, {
          preferredChapterId: params.chapter,
          targetSection: params.section,
          resetSection: !params.section,
          syncHash: false,
        })
        return
      }

      const matchedChapter = params.chapter
        ? detail.chapters.find((ch) => ch.id === params.chapter)
        : undefined

      // 未带 course 但 chapter 不在当前课程中时，在多门课程里定位目标章节
      if (params.chapter && !matchedChapter && !params.course && currentCourses.length > 1) {
        const seq = ++loadSeqRef.current
        setLoadingDetail(true)
        try {
          for (const candidate of currentCourses) {
            if (candidate.id === detail.id) continue
            try {
              const candidateDetail = await getAcademyCourseDetail(candidate.id)
              if (seq !== loadSeqRef.current) return
              if (candidateDetail.chapters.some((ch) => ch.id === params.chapter)) {
                setSelectedCourseId(candidate.id)
                setExpandedChapters({})
                setCreationGate(null)
                applyCourseDetailState(candidateDetail, {
                  preferredChapterId: params.chapter,
                  targetSection: params.section,
                  resetSection: !params.section,
                  syncHash: false,
                })
                return
              }
            } catch {
              /* 忽略单门课程探测失败 */
            }
          }
        } finally {
          if (seq === loadSeqRef.current) {
            setLoadingDetail(false)
          }
        }
        return
      }

      const currentChapterId = selectedChapterIdRef.current
      const targetChapter =
        matchedChapter ??
        detail.chapters.find((ch) => ch.id === currentChapterId) ??
        detail.chapters[0] ??
        null
      if (!targetChapter) return

      const chapterChanged = targetChapter.id !== currentChapterId
      setSelectedChapterId(targetChapter.id)
      setExpandedChapters((prev) =>
        prev[targetChapter.id] ? prev : { ...prev, [targetChapter.id]: true },
      )
      setCreationGate(null)

      if (params.section) {
        const subsections = extractChapterSubsections(targetChapter.id, targetChapter.contentMd)
        const matchedSub = findSubsectionByParam(subsections, params.section)
        if (matchedSub) {
          setActiveSectionId(matchedSub.id)
          jumpNonceRef.current += 1
          setSectionJumpRequest({
            chapterId: targetChapter.id,
            sectionId: matchedSub.id,
            nonce: jumpNonceRef.current,
          })
          return
        }
      }

      setActiveSectionId(null)
      setSectionJumpRequest(null)
      if (chapterChanged && mainScrollRef.current) {
        mainScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' })
      }
    },
    [applyCourseDetailState, loadCourseDetail, loadCourses],
  )

  // 监听地址栏 hash 变更：在已打开学院页时粘贴/跳转新的直达链接立即定位
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onHashChange = () => {
      if (!isAcademyHash(window.location.hash)) return
      const params = parseAcademyHash(window.location.hash)
      void applyHashNavigation(params)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [applyHashNavigation])

  const handleSelectCourse = useCallback(
    (courseId: string) => {
      setCourseMenuOpen(false)
      if (courseId === selectedCourseId) return
      setSelectedCourseId(courseId)
      setSelectedChapterId('')
      setExpandedChapters({})
      setActiveSectionId(null)
      setSectionJumpRequest(null)
      setCreationGate(null)

      const cachedDetail = readCachedAcademyCourseDetail(courseId)
      if (cachedDetail) {
        applyCourseDetailState(cachedDetail, {
          resetSection: true,
          syncHash: true,
          fromCache: true,
        })
        void loadCourseDetail(courseId, {
          resetSection: false,
          syncHash: false,
          silent: true,
        })
        return
      }

      setCourseDetail(null)
      replaceAcademyHash({ course: courseId })
      void loadCourseDetail(courseId, { resetSection: true, syncHash: true })
    },
    [selectedCourseId, applyCourseDetailState, loadCourseDetail],
  )

  const handleSelectChapter = useCallback((chapterId: string) => {
    setSelectedChapterId(chapterId)
    setExpandedChapters((prev) => ({ ...prev, [chapterId]: true }))
    setActiveSectionId(null)
    setSectionJumpRequest(null)
    setCreationGate(null)
    replaceAcademyHash({
      course: courseDetailRef.current?.id || selectedCourseIdRef.current || undefined,
      chapter: chapterId,
    })
    if (mainScrollRef.current) {
      mainScrollRef.current.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }, [])

  const handleToggleChapterExpand = useCallback((chapterId: string, e: React.MouseEvent) => {
    e.stopPropagation()
    setExpandedChapters((prev) => ({
      ...prev,
      [chapterId]: !prev[chapterId],
    }))
  }, [])

  const chapters = courseDetail?.chapters ?? []
  const currentChapterIndex = useMemo(
    () => chapters.findIndex((ch) => ch.id === selectedChapterId),
    [chapters, selectedChapterId],
  )
  const currentChapter = currentChapterIndex >= 0 ? chapters[currentChapterIndex] : chapters[0] ?? null

  // 预解析所有大章节下的二级小节目录树，与右侧正文 DOM id 100% 一致
  const subsectionsByChapterId = useMemo(() => {
    const map = new Map<string, AcademySubsectionSummary[]>()
    for (const ch of chapters) {
      map.set(ch.id, extractChapterSubsections(ch.id, ch.contentMd))
    }
    return map
  }, [chapters])

  const handleSelectSubsection = useCallback(
    (chapterId: string, sectionId: string) => {
      setExpandedChapters((prev) => ({ ...prev, [chapterId]: true }))
      setActiveSectionId(sectionId)
      setCreationGate(null)
      jumpNonceRef.current += 1
      setSectionJumpRequest({
        chapterId,
        sectionId,
        nonce: jumpNonceRef.current,
      })
      setSelectedChapterId((prev) => (prev === chapterId ? prev : chapterId))

      const subsections = subsectionsByChapterId.get(chapterId) ?? []
      const targetSub = subsections.find((sub) => sub.id === sectionId)
      const sectionKey = targetSub
        ? getSubsectionShareKey(targetSub, subsections)
        : sectionId
      replaceAcademyHash({
        course: courseDetailRef.current?.id || selectedCourseIdRef.current || undefined,
        chapter: chapterId,
        section: sectionKey,
      })
    },
    [subsectionsByChapterId],
  )

  const handleSyncSectionFromCopy = useCallback(
    (chapterId: string, sectionId: string, sectionKey: string) => {
      setExpandedChapters((prev) => (prev[chapterId] ? prev : { ...prev, [chapterId]: true }))
      setActiveSectionId(sectionId)
      replaceAcademyHash({
        course: courseDetailRef.current?.id || selectedCourseIdRef.current || undefined,
        chapter: chapterId,
        section: sectionKey,
      })
    },
    [],
  )

  const enrollment = courseDetail?.enrollment ?? null
  const enrollmentStatus: AcademyEnrollmentStatus = enrollment?.status ?? 'not_enrolled'
  const totalChapters = chapters.length
  const completedCount = chapters.filter((ch) => ch.completed).length
  const progressPct = totalChapters > 0 ? Math.min(100, Math.round((completedCount / totalChapters) * 100)) : 0
  const rewardCredits = courseDetail?.rewardCredits ?? 1
  const durationDays = courseDetail?.durationDays ?? 30
  const remainingDays = enrollment?.remainingDays ?? null
  const isUrgentCountdown = remainingDays !== null && remainingDays < 5

  const handleEnroll = useCallback(async () => {
    if (!courseDetail) return
    if (!isLoggedIn) {
      showToast('danger', '请先登录账号，再免费报名学习课程')
      onLogin()
      return
    }
    setEnrolling(true)
    try {
      await enrollAcademyCourse(courseDetail.id)
      setCreationGate(null)
      showToast('ok', `报名成功！请在 ${durationDays} 天内学完全部章节，即可获得 ${rewardCredits} 积分奖励`)
      await loadCourseDetail(courseDetail.id, currentChapter?.id)
    } catch (err) {
      if (err instanceof AcademyApiError && err.isAuthRequired) {
        showToast('danger', '登录态已失效，请重新登录后报名')
        onLogin()
      } else {
        showToast('danger', err instanceof Error ? err.message : '报名失败，请稍后重试')
      }
    } finally {
      setEnrolling(false)
    }
  }, [courseDetail, isLoggedIn, durationDays, rewardCredits, currentChapter?.id, loadCourseDetail, onLogin, showToast])

  const handleCompleteChapter = useCallback(
    async (chapter: AcademyChapter) => {
      if (!courseDetail) return
      if (!isLoggedIn) {
        showToast('danger', '请先登录账号后再打卡完成课程')
        onLogin()
        return
      }
      setCompletingChapterId(chapter.id)
      try {
        const result = await completeAcademyChapter(courseDetail.id, chapter.id)
        setCreationGate(null)
        await loadCourseDetail(courseDetail.id, chapter.id)
        if (result.courseCompleted) {
          setRewardModal({
            open: true,
            credits: result.rewardCredits || rewardCredits,
            alreadyGranted: !result.rewardGranted,
            courseTitle: courseDetail.title,
          })
          if (result.rewardGranted) {
            onRewardGranted?.()
          }
        } else {
          showToast('ok', `已完成「${chapter.title}」打卡！`)
        }
      } catch (err) {
        if (err instanceof AcademyApiError) {
          if (err.isCreationRequired) {
            setCreationGate({
              chapterId: chapter.id,
              message:
                err.message ||
                '完成打勾需先在平台真实生成至少 1 张图片或 1 个视频',
            })
            return
          }
          if (err.isAuthRequired) {
            showToast('danger', '请先登录后再进行章节打卡')
            onLogin()
            return
          }
          if (err.isNotEnrolled) {
            showToast('danger', err.message || '当前未报名或报名已超时，请先点击免费报名')
            await loadCourseDetail(courseDetail.id, chapter.id)
            return
          }
          showToast('danger', err.message)
          return
        }
        showToast('danger', err instanceof Error ? err.message : '打卡失败，请稍后重试')
      } finally {
        setCompletingChapterId(null)
      }
    },
    [courseDetail, isLoggedIn, rewardCredits, loadCourseDetail, onLogin, onRewardGranted, showToast],
  )

  /* ------------------ 管理员 CRUD 回调 ------------------ */

  const handleSaveCourse = useCallback(
    async (payload: AdminCoursePayload) => {
      if (!isAdmin) return
      setAdminBusy(true)
      try {
        if (courseModal.mode === 'create') {
          const created = await createAdminCourse(payload)
          setCourseModal({ open: false, mode: 'create', target: null })
          showToast('ok', `已新建课程「${created.title || payload.title}」`)
          await loadCourses(created.id || undefined)
        } else if (courseModal.target) {
          await updateAdminCourse(courseModal.target.id, payload)
          setCourseModal({ open: false, mode: 'edit', target: null })
          showToast('ok', '课程信息已更新')
          await loadCourses(courseModal.target.id, currentChapter?.id)
        }
      } catch (err) {
        if (err instanceof AcademyApiError && err.isAdminRequired) {
          showToast('danger', '权限不足：仅管理员可执行课程管理操作')
        }
        throw err
      } finally {
        setAdminBusy(false)
      }
    },
    [isAdmin, courseModal, currentChapter?.id, loadCourses, showToast],
  )

  const handleSaveChapter = useCallback(
    async (payload: AdminChapterPayload) => {
      if (!isAdmin || !courseDetail) return
      setAdminBusy(true)
      try {
        if (chapterModal.mode === 'create') {
          const created = await createAdminChapter(courseDetail.id, payload)
          setChapterModal({ open: false, mode: 'create', target: null })
          showToast('ok', `已新增章节「${created.title || payload.title}」`)
          await loadCourseDetail(courseDetail.id, created.id || undefined)
        } else if (chapterModal.target) {
          await updateAdminChapter(courseDetail.id, chapterModal.target.id, payload)
          setChapterModal({ open: false, mode: 'edit', target: null })
          showToast('ok', '章节内容已保存')
          await loadCourseDetail(courseDetail.id, chapterModal.target.id)
        }
      } catch (err) {
        if (err instanceof AcademyApiError && err.isAdminRequired) {
          showToast('danger', '权限不足：仅管理员可执行章节管理操作')
        }
        throw err
      } finally {
        setAdminBusy(false)
      }
    },
    [isAdmin, courseDetail, chapterModal, loadCourseDetail, showToast],
  )

  const handleConfirmDelete = useCallback(async () => {
    if (!isAdmin || !confirmDelete) return
    setAdminBusy(true)
    try {
      if (confirmDelete.kind === 'course') {
        await deleteAdminCourse(confirmDelete.id)
        removeCachedAcademyCourseDetail(confirmDelete.id)
        setConfirmDelete(null)
        showToast('ok', `已删除课程「${confirmDelete.title}」`)
        await loadCourses()
      } else {
        await deleteAdminChapter(confirmDelete.courseId, confirmDelete.id)
        setConfirmDelete(null)
        showToast('ok', `已删除章节「${confirmDelete.title}」`)
        await loadCourseDetail(confirmDelete.courseId)
      }
    } catch (err) {
      if (err instanceof AcademyApiError && err.isAdminRequired) {
        showToast('danger', '权限不足：仅管理员可执行删除操作')
      } else {
        showToast('danger', err instanceof Error ? err.message : '删除失败')
      }
    } finally {
      setAdminBusy(false)
    }
  }, [isAdmin, confirmDelete, loadCourses, loadCourseDetail, showToast])

  const handleExportCourse = useCallback(async () => {
    if (!isAdmin || !courseDetail || exportingCourseRef.current) return
    exportingCourseRef.current = true
    setExportingCourse(true)
    try {
      const { filename } = await exportAcademyCourseZip(courseDetail.id, courseDetail.title)
      showToast('ok', `已开始下载「${filename}」`)
    } catch (err) {
      if (err instanceof AcademyApiError && err.isAuthRequired) {
        showToast('danger', '无导出权限：请先登录管理员账号')
      } else if (err instanceof AcademyApiError && err.isAdminRequired) {
        showToast('danger', '无导出权限：仅管理员可导出整套课程')
      } else {
        const msg =
          err instanceof Error && err.message ? err.message : '导出整套课程失败，请稍后重试'
        showToast('danger', msg)
      }
    } finally {
      exportingCourseRef.current = false
      if (mountedRef.current) {
        setExportingCourse(false)
      }
    }
  }, [isAdmin, courseDetail, showToast])

  /* ------------------ 渲染 ------------------ */

  const showColdSkeleton = (loadingCourses || loadingDetail) && !courseDetail

  return (
    <div className="ac-root" data-academy-page>
      {/* 1. 顶部课程激励横幅（Hero Banner：左课程身份 + 右 300px 一体化激励进度卡） */}
      <section className="ac-hero-wrap" aria-label="学院课程概览与学习激励">
        {courseDetail ? (
          <div className="ac-hero-main">
            {/* 左侧：课程身份区 */}
            <div className="ac-hero-identity">
              <div className="ac-hero-eyebrow">
                <span className="ac-free-badge">0 费用免费学</span>
                {!courseDetail.published && <span className="ac-pill is-warn">未发布</span>}

                {courses.length >= 2 && (
                  <div className="ac-course-switcher" ref={switcherRef}>
                    <button
                      type="button"
                      className="ac-course-switch-btn"
                      aria-haspopup="listbox"
                      aria-expanded={courseMenuOpen}
                      aria-label="切换课程"
                      onClick={() => setCourseMenuOpen((v) => !v)}
                    >
                      <span>切换课程</span>
                      <ChevronDown size={12} aria-hidden />
                    </button>
                    {courseMenuOpen && (
                      <div className="ac-course-menu" role="listbox" aria-label="课程列表">
                        {courses.map((c) => {
                          const active = c.id === selectedCourseId
                          return (
                            <button
                              key={c.id}
                              type="button"
                              role="option"
                              aria-selected={active}
                              className={`ac-course-menu-item ${active ? 'is-active' : ''}`}
                              onClick={() => handleSelectCourse(c.id)}
                            >
                              <span className="ac-course-menu-name">{c.title}</span>
                              <span className="ac-course-menu-meta">
                                {!c.published && <span className="ac-pill is-warn">未发布</span>}
                                {c.chapterCount > 0 && (
                                  <span>
                                    {c.completedCount}/{c.chapterCount}
                                  </span>
                                )}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}

                {isAdmin && (
                  <div className="ac-admin-bar" data-academy-admin-toolbar>
                    <button
                      type="button"
                      className="ac-admin-chip-btn"
                      data-academy-admin-edit-course
                      onClick={() => setCourseModal({ open: true, mode: 'edit', target: courseDetail })}
                    >
                      <Edit3 size={12} aria-hidden />
                      <span>编辑课程</span>
                    </button>
                    <button
                      type="button"
                      className="ac-admin-chip-btn"
                      data-academy-admin-create-course
                      onClick={() => setCourseModal({ open: true, mode: 'create', target: null })}
                    >
                      <Plus size={12} aria-hidden />
                      <span>新建课程</span>
                    </button>
                    <button
                      type="button"
                      className="ac-admin-chip-btn is-danger"
                      data-academy-admin-delete-course
                      onClick={() =>
                        setConfirmDelete({
                          open: true,
                          kind: 'course',
                          id: courseDetail.id,
                          courseId: courseDetail.id,
                          title: courseDetail.title,
                        })
                      }
                    >
                      <Trash2 size={12} aria-hidden />
                      <span>删除课程</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="ac-hero-title-row">
                <h1 className="ac-hero-title">{courseDetail.title}</h1>
              </div>

              {courseDetail.description && (
                <p className="ac-hero-desc">{courseDetail.description}</p>
              )}
            </div>

            {/* 右侧：一体化 300px 激励进度卡 */}
            <div className="ac-incentive-card" data-academy-incentive-card>
              {enrollmentStatus === 'completed' ? (
                <>
                  <div className="ac-incentive-top">
                    <span className="ac-incentive-label">学习进度</span>
                    <span className="ac-incentive-ratio" data-academy-progress>
                      {completedCount} / {totalChapters}
                    </span>
                  </div>
                  <div className="ac-progress-track">
                    <div className="ac-progress-fill is-complete" style={{ width: '100%' }} />
                  </div>
                  <div className="ac-reward-done-badge" data-academy-reward-badge>
                    <Check size={13} aria-hidden />
                    <span>
                      已完课 · +<span className="ac-mono">{rewardCredits}</span> 积分已入账
                    </span>
                  </div>
                </>
              ) : enrollmentStatus === 'active' ? (
                <>
                  <div className="ac-incentive-top">
                    <span className="ac-incentive-label">学习进度</span>
                    <span className="ac-incentive-ratio" data-academy-progress>
                      {completedCount} / {totalChapters}
                    </span>
                  </div>
                  <div className="ac-progress-track">
                    <div
                      className={`ac-progress-fill ${progressPct >= 100 ? 'is-complete' : ''}`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  <div className="ac-incentive-foot">
                    <span
                      className={`ac-countdown ${isUrgentCountdown ? 'is-urgent' : ''}`}
                      data-academy-countdown
                    >
                      <Clock size={12} aria-hidden />
                      <span>
                        {remainingDays !== null ? `剩余 ${remainingDays} 天` : `限时 ${durationDays} 天`}
                      </span>
                    </span>
                    <span className="ac-reward-medal" title={`学完全部章节奖励 ${rewardCredits} 积分`}>
                      <Trophy size={12} aria-hidden />
                      <span>
                        +<span className="ac-mono">{rewardCredits}</span> 积分
                      </span>
                    </span>
                  </div>
                </>
              ) : enrollmentStatus === 'expired' ? (
                <>
                  <div className="ac-expired-strip" role="alert" data-academy-expired-notice>
                    <AlertTriangle size={14} aria-hidden className="ac-icon-warn" />
                    <span>
                      <span className="ac-mono">{durationDays}</span> 天学习期已结束，进度已重置
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ac-btn ac-btn-primary ac-btn-full"
                    data-academy-reenroll-btn
                    disabled={enrolling}
                    onClick={() => void handleEnroll()}
                  >
                    <RotateCcw size={13} aria-hidden />
                    <span>{enrolling ? '报名中…' : '重新免费报名'}</span>
                  </button>
                </>
              ) : (
                <>
                  <div className="ac-incentive-offer">
                    <Trophy size={14} aria-hidden className="ac-incentive-offer-icon" />
                    <span>
                      学完全部 <span className="ac-mono">{totalChapters}</span> 章 · 奖励{' '}
                      <span className="ac-mono">{rewardCredits}</span> 积分
                    </span>
                  </div>
                  <button
                    type="button"
                    className="ac-btn ac-btn-primary ac-btn-full"
                    data-academy-enroll-btn
                    disabled={enrolling || !accountReady}
                    onClick={() => void handleEnroll()}
                  >
                    <span>{enrolling ? '报名中…' : '免费报名开始学习'}</span>
                  </button>
                </>
              )}
            </div>
          </div>
        ) : showColdSkeleton ? (
          <AcademyHeroSkeleton />
        ) : (
          isAdmin && (
            <div className="ac-hero-main">
              <div className="ac-hero-identity">
                <div className="ac-hero-eyebrow">
                  <span className="ac-free-badge">0 费用免费学</span>
                  <div className="ac-admin-bar" data-academy-admin-toolbar>
                    <button
                      type="button"
                      className="ac-admin-chip-btn"
                      data-academy-admin-create-course
                      onClick={() => setCourseModal({ open: true, mode: 'create', target: null })}
                    >
                      <Plus size={12} aria-hidden />
                      <span>新建课程</span>
                    </button>
                  </div>
                </div>
                <h1 className="ac-hero-title">蓝豆芽创作学院</h1>
              </div>
            </div>
          )
        )}

        {/* 未登录游客柔和引导条 */}
        {accountReady && !isLoggedIn && courseDetail && (
          <div className="ac-notice is-info" role="status">
            <div className="ac-notice-left">
              <LogIn size={14} aria-hidden className="ac-icon-accent" />
              <span>
                当前为游客浏览模式：可免费阅读全部课程内容，登录后可 0 费用报名打卡并领取{' '}
                <strong className="ac-mono">{rewardCredits}</strong> 积分完课奖励。
              </span>
            </div>
            <button type="button" className="ac-btn ac-btn-primary ac-btn-sm" onClick={onLogin}>
              <LogIn size={13} aria-hidden />
              <span>前往登录</span>
            </button>
          </div>
        )}
      </section>

      {/* 2. 主体：冷启动双栏骨架屏 / 错误 / 空态 / 左右双栏 */}
      {showColdSkeleton ? (
        <AcademyBodySkeleton />
      ) : pageError && !courseDetail ? (
        <div className="ac-full-state">
          <AlertTriangle size={22} aria-hidden className="ac-icon-warn" />
          <span>{pageError}</span>
          <button type="button" className="ac-btn" onClick={() => void loadCourses(selectedCourseId)}>
            <RefreshCw size={14} aria-hidden />
            <span>重新加载</span>
          </button>
        </div>
      ) : !courseDetail ? (
        <div className="ac-full-state">
          <GraduationCap size={26} aria-hidden className="ac-icon-muted" />
          <span>暂无已发布的学院课程</span>
          {isAdmin && (
            <button
              type="button"
              className="ac-btn ac-btn-accent"
              onClick={() => setCourseModal({ open: true, mode: 'create', target: null })}
            >
              <Plus size={14} aria-hidden />
              <span>新建第一门课程</span>
            </button>
          )}
        </div>
      ) : (
        <div className="ac-body">
          {/* 2.1 左侧章节目录树（大章节 + 可展开/收起的二级小节目录） */}
          <aside className="ac-sidebar" aria-label="课程章节目录">
            <div className="ac-sidebar-head">
              <span className="ac-sidebar-title">
                <ListChecks size={15} aria-hidden />
                <span>章节目录</span>
              </span>
              <div className="ac-sidebar-head-right">
                <span className="ac-sidebar-count">
                  {completedCount}/{totalChapters}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    className="ac-sidebar-export-btn"
                    data-academy-export-course-btn
                    disabled={exportingCourse || chapters.length === 0}
                    aria-busy={exportingCourse}
                    onClick={() => void handleExportCourse()}
                    title="导出整套课程 Markdown 及全部资源文件 (.zip)"
                    aria-label={
                      exportingCourse
                        ? '正在导出整套课程 Markdown 及全部资源文件'
                        : '导出整套课程 Markdown 及全部资源文件 (.zip)'
                    }
                  >
                    {exportingCourse ? (
                      <Loader2 size={12} aria-hidden className="ac-spin" />
                    ) : (
                      <Download size={12} aria-hidden />
                    )}
                    <span>{exportingCourse ? '导出中...' : '导出全部'}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="ac-sidebar-list" role="navigation" aria-label="章节与小节目录树">
              {chapters.length === 0 ? (
                <div className="ac-empty-box" style={{ margin: 6 }}>
                  <span>本课程暂无章节</span>
                </div>
              ) : (
                chapters.map((ch, idx) => {
                  const active = currentChapter?.id === ch.id
                  const seqNo = String(idx + 1).padStart(2, '0')
                  const subsections = subsectionsByChapterId.get(ch.id) ?? []
                  const hasSubsections = subsections.length > 0
                  const isExpanded = Boolean(expandedChapters[ch.id])

                  return (
                    <div
                      key={ch.id}
                      className={`ac-chapter-group ${active ? 'is-active' : ''}`}
                      data-academy-chapter-tree={ch.id}
                    >
                      <div
                        className={`ac-chapter-row ${active ? 'is-active' : ''} ${ch.completed ? 'is-done' : ''}`}
                      >
                        {hasSubsections ? (
                          <button
                            type="button"
                            className={`ac-chapter-toggle ${isExpanded ? 'is-expanded' : ''}`}
                            aria-expanded={isExpanded}
                            aria-label={isExpanded ? `收起「${ch.title}」小节目录` : `展开「${ch.title}」小节目录`}
                            title={isExpanded ? '收起小节' : `展开 ${subsections.length} 个小节`}
                            data-academy-chapter-toggle={ch.id}
                            onClick={(e) => handleToggleChapterExpand(ch.id, e)}
                          >
                            <ChevronRight size={13} aria-hidden />
                          </button>
                        ) : (
                          <span className="ac-chapter-toggle-spacer" aria-hidden="true" />
                        )}

                        <button
                          type="button"
                          className={`ac-chapter-item ${active ? 'is-active' : ''} ${ch.completed ? 'is-done' : ''}`}
                          aria-current={active ? 'true' : undefined}
                          title={ch.summary ? `${ch.title} — ${ch.summary}` : ch.title}
                          onClick={() => handleSelectChapter(ch.id)}
                        >
                          <span className="ac-chapter-index">{seqNo}</span>
                          <span className="ac-chapter-item-title">{ch.title}</span>
                          <span
                            className={`ac-chapter-stamp ${ch.completed ? 'is-done' : ''}`}
                            aria-label={ch.completed ? '已完成' : '未完成'}
                          >
                            {ch.completed && <Check size={12} strokeWidth={2.5} aria-hidden />}
                          </span>
                        </button>
                      </div>

                      {hasSubsections && isExpanded && (
                        <div
                          className="ac-sub-tree"
                          role="group"
                          aria-label={`${ch.title} 小节目录`}
                          data-academy-subsection-tree={ch.id}
                        >
                          {subsections.map((sub) => {
                            const isSubActive = active && activeSectionId === sub.id
                            return (
                              <button
                                key={sub.id}
                                type="button"
                                className={`ac-sub-item ${isSubActive ? 'is-active' : ''}`}
                                aria-current={isSubActive ? 'location' : undefined}
                                title={sub.title}
                                data-academy-sidebar-sub={sub.id}
                                onClick={() => handleSelectSubsection(ch.id, sub.id)}
                              >
                                <span className="ac-sub-badge ac-mono">{sub.badge}</span>
                                <span className="ac-sub-label">{sub.shortLabel}</span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })
              )}
            </div>

            {isAdmin && (
              <div className="ac-sidebar-foot">
                <button
                  type="button"
                  className="ac-btn ac-btn-accent ac-btn-full"
                  data-academy-admin-create-chapter
                  onClick={() => setChapterModal({ open: true, mode: 'create', target: null })}
                >
                  <Plus size={14} aria-hidden />
                  <span>新增章节</span>
                </button>
              </div>
            )}
          </aside>

          {/* 2.2 右侧阅读流 */}
          <main className="ac-main" ref={mainScrollRef}>
            {loadingDetail && !currentChapter ? (
              <AcademyDetailSkeleton />
            ) : currentChapter ? (
              <AcademyChapterDetail
                courseId={courseDetail.id}
                chapter={currentChapter}
                chapterIndex={currentChapterIndex >= 0 ? currentChapterIndex : 0}
                totalChapters={totalChapters}
                enrollmentStatus={enrollmentStatus}
                isLoggedIn={isLoggedIn}
                isAdmin={isAdmin}
                completing={completingChapterId === currentChapter.id}
                activeSectionId={activeSectionId}
                sectionJumpRequest={sectionJumpRequest}
                creationGateMessage={
                  creationGate && creationGate.chapterId === currentChapter.id
                    ? creationGate.message
                    : null
                }
                onDismissCreationGate={() => setCreationGate(null)}
                onGoCreate={onGoCreate}
                onComplete={(ch) => void handleCompleteChapter(ch)}
                onPrevChapter={
                  currentChapterIndex > 0
                    ? () => handleSelectChapter(chapters[currentChapterIndex - 1].id)
                    : undefined
                }
                onNextChapter={
                  currentChapterIndex >= 0 && currentChapterIndex < chapters.length - 1
                    ? () => handleSelectChapter(chapters[currentChapterIndex + 1].id)
                    : undefined
                }
                onEditChapter={
                  isAdmin
                    ? (ch) => setChapterModal({ open: true, mode: 'edit', target: ch })
                    : undefined
                }
                onDeleteChapter={
                  isAdmin
                    ? (ch) =>
                        setConfirmDelete({
                          open: true,
                          kind: 'chapter',
                          id: ch.id,
                          courseId: courseDetail.id,
                          title: ch.title,
                        })
                    : undefined
                }
                onSyncSection={handleSyncSectionFromCopy}
                onNotify={showToast}
              />
            ) : (
              <div className="ac-full-state">
                <BookOpen size={24} aria-hidden className="ac-icon-muted" />
                <span>请选择左侧章节开始学习</span>
                {isAdmin && (
                  <button
                    type="button"
                    className="ac-btn ac-btn-accent"
                    onClick={() => setChapterModal({ open: true, mode: 'create', target: null })}
                  >
                    <Plus size={14} aria-hidden />
                    <span>添加第一章</span>
                  </button>
                )}
              </div>
            )}
          </main>
        </div>
      )}

      {/* 完课领奖祝贺弹窗（L3 标准壳体） */}
      {rewardModal.open && (
        <div
          className="ac-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ac-reward-title"
          onClick={() => setRewardModal((r) => ({ ...r, open: false }))}
        >
          <div className="ac-modal" onClick={(e) => e.stopPropagation()}>
            <div className="ac-modal-head">
              <h3 id="ac-reward-title" className="ac-modal-title">
                <PartyPopper size={17} aria-hidden className="ac-icon-ok" />
                <span>恭喜学完全部章节！</span>
              </h3>
              <button
                type="button"
                className="ac-btn ac-btn-ghost ac-btn-sm"
                onClick={() => setRewardModal((r) => ({ ...r, open: false }))}
                aria-label="关闭"
              >
                <X size={15} aria-hidden />
              </button>
            </div>
            <div className="ac-modal-body">
              <p className="ac-example-desc">
                {rewardModal.alreadyGranted
                  ? `您已完成《${rewardModal.courseTitle}》全部章节！该课程的完课积分奖励已发放过，无需重复领取。`
                  : `恭喜学完《${rewardModal.courseTitle}》全部章节！系统已自动向您的账户发放 ${rewardModal.credits} 积分奖励，可在顶栏余额与消费明细中查看。`}
              </p>
            </div>
            <div className="ac-modal-foot">
              <button
                type="button"
                className="ac-btn ac-btn-accent"
                onClick={() => setRewardModal((r) => ({ ...r, open: false }))}
              >
                太棒了
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 管理员专属弹窗：普通会员彻底不挂载 */}
      {isAdmin && (
        <>
          <CourseEditorModal
            open={courseModal.open}
            mode={courseModal.mode}
            initial={courseModal.target}
            defaultSortOrder={courses.length + 1}
            saving={adminBusy}
            onClose={() => setCourseModal({ open: false, mode: 'create', target: null })}
            onSubmit={handleSaveCourse}
          />

          {courseDetail && (
            <ChapterEditorModal
              open={chapterModal.open}
              mode={chapterModal.mode}
              initial={chapterModal.target}
              saving={adminBusy}
              onClose={() => setChapterModal({ open: false, mode: 'create', target: null })}
              onSubmit={handleSaveChapter}
            />
          )}

          <AcademyConfirmDialog
            open={Boolean(confirmDelete?.open)}
            title={confirmDelete?.kind === 'course' ? '确认删除课程' : '确认删除章节'}
            description={
              confirmDelete?.kind === 'course'
                ? `确定要删除课程「${confirmDelete.title}」及其下全部章节吗？此操作不可撤销。`
                : `确定要删除章节「${confirmDelete?.title ?? ''}」吗？删除后将无法恢复。`
            }
            confirmLabel={confirmDelete?.kind === 'course' ? '确认删除课程' : '确认删除章节'}
            busy={adminBusy}
            onCancel={() => setConfirmDelete(null)}
            onConfirm={handleConfirmDelete}
          />
        </>
      )}

      {/* 站内轻量 Toast */}
      {toast && (
        <div
          className={`ac-toast ${toast.type === 'ok' ? 'is-ok' : 'is-danger'}`}
          role="status"
          aria-live="polite"
        >
          {toast.type === 'ok' ? (
            <CheckCircle2 size={15} aria-hidden className="ac-icon-ok" />
          ) : (
            <AlertTriangle size={15} aria-hidden className="ac-icon-danger" />
          )}
          <span>{toast.message}</span>
        </div>
      )}
    </div>
  )
}
