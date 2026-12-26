/**
 * 「学院（Academy）」轻量 localStorage SWR 缓存工具
 *
 * 设计要点：
 * 1. 带 schema 版本前缀（academy_swr_v1:），避免数据结构升级后读到脏缓存；
 * 2. 所有 localStorage 读写均以 try-catch 兜底，兼容隐私模式、禁用存储与配额溢出（QuotaExceededError）；
 * 3. 限制最多保留最近 6 门课程详情缓存，写入超配额时自动清理旧课程详情并重试一次；
 * 4. 仅用于 SWR 首帧瞬开渲染，页面始终在后台静默请求最新服务端数据并回写缓存。
 */

import type { AcademyCourseDetail, AcademyCourseSummary } from './academyTypes'
import { extractChapterSubsections } from './academyMarkdown'
import { findSubsectionByParam, type AcademyShareParams } from './academyShareLink'

const SCHEMA_VERSION = 1
const CACHE_PREFIX = `academy_swr_v${SCHEMA_VERSION}:`
const COURSES_KEY = `${CACHE_PREFIX}courses`
const COURSE_DETAIL_PREFIX = `${CACHE_PREFIX}course:`
const MAX_CACHED_COURSE_DETAILS = 6

interface AcademyCacheEnvelope<T> {
  v: number
  updatedAt: number
  data: T
}

function getSafeStorage(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null
    return window.localStorage
  } catch {
    return null
  }
}

function courseDetailKey(courseId: string): string {
  return `${COURSE_DETAIL_PREFIX}${encodeURIComponent(courseId)}`
}

function isValidCourseSummary(item: unknown): item is AcademyCourseSummary {
  if (!item || typeof item !== 'object') return false
  const rec = item as Partial<AcademyCourseSummary>
  return typeof rec.id === 'string' && rec.id.length > 0 && typeof rec.title === 'string'
}

function isValidCourseDetail(item: unknown): item is AcademyCourseDetail {
  if (!isValidCourseSummary(item)) return false
  const rec = item as Partial<AcademyCourseDetail>
  return Array.isArray(rec.chapters)
}

function readEnvelope<T>(key: string): AcademyCacheEnvelope<T> | null {
  const storage = getSafeStorage()
  if (!storage) return null
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AcademyCacheEnvelope<T>> | null
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.v !== SCHEMA_VERSION ||
      typeof parsed.updatedAt !== 'number' ||
      !('data' in parsed)
    ) {
      try {
        storage.removeItem(key)
      } catch {
        /* 忽略清理失败 */
      }
      return null
    }
    return parsed as AcademyCacheEnvelope<T>
  } catch {
    try {
      storage.removeItem(key)
    } catch {
      /* 忽略损坏数据清理失败 */
    }
    return null
  }
}

function pruneCourseDetailCaches(keepKey?: string, maxKeep = MAX_CACHED_COURSE_DETAILS): void {
  const storage = getSafeStorage()
  if (!storage) return
  try {
    const entries: Array<{ key: string; updatedAt: number }> = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key || !key.startsWith(COURSE_DETAIL_PREFIX)) continue
      if (keepKey && key === keepKey) continue
      const env = readEnvelope<AcademyCourseDetail>(key)
      entries.push({ key, updatedAt: env?.updatedAt ?? 0 })
    }
    entries.sort((a, b) => b.updatedAt - a.updatedAt)
    const allowedOthers = Math.max(0, maxKeep - (keepKey ? 1 : 0))
    for (let i = allowedOthers; i < entries.length; i++) {
      try {
        storage.removeItem(entries[i].key)
      } catch {
        /* 忽略单项删除异常 */
      }
    }
  } catch {
    /* 忽略枚举异常 */
  }
}

function writeEnvelope<T>(key: string, data: T): void {
  const storage = getSafeStorage()
  if (!storage) return
  const payload: AcademyCacheEnvelope<T> = {
    v: SCHEMA_VERSION,
    updatedAt: Date.now(),
    data,
  }
  let serialized: string
  try {
    serialized = JSON.stringify(payload)
  } catch {
    return
  }

  try {
    storage.setItem(key, serialized)
    if (key.startsWith(COURSE_DETAIL_PREFIX)) {
      pruneCourseDetailCaches(key, MAX_CACHED_COURSE_DETAILS)
    }
  } catch {
    // 配额溢出时清理历史课程详情缓存后重试一次，仍失败则静默降级
    pruneCourseDetailCaches(key, 1)
    try {
      storage.setItem(key, serialized)
    } catch {
      /* 静默降级，避免影响页面正常渲染 */
    }
  }
}

export function readCachedAcademyCourses(): AcademyCourseSummary[] | null {
  const env = readEnvelope<unknown>(COURSES_KEY)
  if (!env || !Array.isArray(env.data)) return null
  const valid = env.data.filter(isValidCourseSummary)
  if (valid.length !== env.data.length) return null
  return valid
}

export function writeCachedAcademyCourses(courses: AcademyCourseSummary[]): void {
  writeEnvelope(COURSES_KEY, courses)
}

export function readCachedAcademyCourseDetail(courseId: string): AcademyCourseDetail | null {
  if (!courseId) return null
  const env = readEnvelope<unknown>(courseDetailKey(courseId))
  if (!env || !isValidCourseDetail(env.data)) return null
  return env.data
}

export function writeCachedAcademyCourseDetail(detail: AcademyCourseDetail): void {
  if (!detail?.id) return
  writeEnvelope(courseDetailKey(detail.id), detail)
}

export function removeCachedAcademyCourseDetail(courseId: string): void {
  if (!courseId) return
  const storage = getSafeStorage()
  if (!storage) return
  try {
    storage.removeItem(courseDetailKey(courseId))
  } catch {
    /* 忽略删除异常 */
  }
}

export function isSameAcademySnapshot<T>(a: T | null | undefined, b: T | null | undefined): boolean {
  if (a === b) return true
  if (!a || !b) return false
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

export interface InitialAcademySnapshot {
  courses: AcademyCourseSummary[]
  selectedCourseId: string
  courseDetail: AcademyCourseDetail | null
  selectedChapterId: string
  expandedChapters: Record<string, boolean>
  activeSectionId: string | null
  hydratedFromCache: boolean
}

/**
 * 在首帧渲染前同步读取 localStorage 缓存，命中时直接构造初始视图快照实现瞬开渲染。
 */
export function resolveInitialAcademySnapshot(
  initialHash: AcademyShareParams,
): InitialAcademySnapshot {
  const cachedCourses = readCachedAcademyCourses() ?? []

  let targetCourseId = ''
  let cachedDetail: AcademyCourseDetail | null = null

  if (initialHash.course) {
    const matched = cachedCourses.find((c) => c.id === initialHash.course)
    targetCourseId = matched?.id || initialHash.course
    cachedDetail = readCachedAcademyCourseDetail(targetCourseId)
  } else if (initialHash.chapter) {
    // 仅带 chapter 时优先在已缓存课程详情中定位所属课程
    for (const c of cachedCourses) {
      const candidate = readCachedAcademyCourseDetail(c.id)
      if (candidate?.chapters.some((ch) => ch.id === initialHash.chapter)) {
        targetCourseId = candidate.id
        cachedDetail = candidate
        break
      }
    }
    if (!cachedDetail && cachedCourses[0]) {
      targetCourseId = cachedCourses[0].id
      cachedDetail = readCachedAcademyCourseDetail(targetCourseId)
    }
  } else if (cachedCourses[0]) {
    targetCourseId = cachedCourses[0].id
    cachedDetail = readCachedAcademyCourseDetail(targetCourseId)
  }

  if (!cachedDetail) {
    return {
      courses: cachedCourses,
      selectedCourseId: targetCourseId,
      courseDetail: null,
      selectedChapterId: '',
      expandedChapters: {},
      activeSectionId: null,
      hydratedFromCache: false,
    }
  }

  const resolvedChapter =
    (initialHash.chapter
      ? cachedDetail.chapters.find((ch) => ch.id === initialHash.chapter)
      : undefined) ??
    cachedDetail.chapters[0] ??
    null
  const selectedChapterId = resolvedChapter?.id ?? ''
  const expandedChapters: Record<string, boolean> = selectedChapterId
    ? { [selectedChapterId]: true }
    : {}

  let activeSectionId: string | null = null
  if (resolvedChapter && initialHash.section) {
    const subsections = extractChapterSubsections(resolvedChapter.id, resolvedChapter.contentMd)
    const matchedSub = findSubsectionByParam(subsections, initialHash.section)
    if (matchedSub) {
      activeSectionId = matchedSub.id
    }
  }

  // 若详情命中缓存而课程列表缺失，至少用当前详情兜底列表项，保证界面完整一致
  const courses =
    cachedCourses.length > 0
      ? cachedCourses
      : [
          {
            id: cachedDetail.id,
            title: cachedDetail.title,
            description: cachedDetail.description,
            coverUrl: cachedDetail.coverUrl,
            rewardCredits: cachedDetail.rewardCredits,
            durationDays: cachedDetail.durationDays,
            sortOrder: cachedDetail.sortOrder,
            published: cachedDetail.published,
            chapterCount: cachedDetail.chapterCount,
            completedCount: cachedDetail.completedCount,
            enrollment: cachedDetail.enrollment,
            createdAt: cachedDetail.createdAt,
            updatedAt: cachedDetail.updatedAt,
          },
        ]

  return {
    courses,
    selectedCourseId: cachedDetail.id,
    courseDetail: cachedDetail,
    selectedChapterId,
    expandedChapters,
    activeSectionId,
    hydratedFromCache: true,
  }
}
