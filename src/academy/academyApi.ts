/**
 * 「学院（Academy）」前端 API 客户端
 *
 * 特性：
 * 1. 严格对齐 docs/prd-academy.md 契约，并在 404 路由不匹配时对路径变体做安全回退；
 * 2. 全面兼容 camelCase 与 snake_case 响应字段（含 JSON 字符串与对象双形态）；
 * 3. 精细解析错误码，区分「真实创作账单校验未通过 (400)」「未登录 (401)」「仅管理员可操作 (403)」。
 */

import type {
  AcademyChapter,
  AcademyCourseDetail,
  AcademyCourseSummary,
  AcademyEnrollment,
  AcademyEnrollmentStatus,
  AcademyExampleBlock,
  AcademyMediaItem,
  AcademyMediaType,
  AcademyShowcaseCase,
  AcademyUploadedMedia,
  AcademyUploadedMediaKind,
  AdminChapterPayload,
  AdminCoursePayload,
  CompleteChapterResult,
  EnrollCourseResult,
} from './academyTypes'
import { inferUploadedKindFromFile } from './academyMarkdown'

type JsonRecord = Record<string, unknown>

export class AcademyApiError extends Error {
  status: number
  code: string
  details?: JsonRecord

  constructor(message: string, status: number, code = 'ACADEMY_API_ERROR', details?: JsonRecord) {
    super(message)
    this.name = 'AcademyApiError'
    this.status = status
    this.code = code
    this.details = details
  }

  /** 是否属于「未在平台真实生成过至少 1 张图或 1 个视频」导致的打卡校验拦截 */
  get isCreationRequired(): boolean {
    if (this.status !== 400 && this.status !== 403 && this.status !== 422) return false
    const codeLower = this.code.toLowerCase()
    const msgLower = this.message.toLowerCase()
    if (
      codeLower.includes('creation') ||
      codeLower.includes('generation') ||
      codeLower.includes('no_work') ||
      codeLower.includes('billing_check') ||
      codeLower.includes('usage_required') ||
      codeLower.includes('media_required') ||
      codeLower.includes('practice_required')
    ) {
      return true
    }
    return (
      (msgLower.includes('图片') || msgLower.includes('视频') || msgLower.includes('创作') || msgLower.includes('生成')) &&
      (msgLower.includes('至少') || msgLower.includes('账单') || msgLower.includes('真实') || msgLower.includes('先'))
    )
  }

  get isAdminRequired(): boolean {
    if (this.status === 403) return true
    const c = this.code.toLowerCase()
    return c === 'admin_required' || c === 'forbidden'
  }

  get isAuthRequired(): boolean {
    if (this.status === 401) return true
    const c = this.code.toLowerCase()
    return c === 'unauthorized' || c === 'auth_required' || c === 'login_required'
  }

  get isNotEnrolled(): boolean {
    const c = this.code.toLowerCase()
    return c.includes('not_enrolled') || c.includes('enrollment_required') || c.includes('expired')
  }
}

function asRecord(v: unknown): JsonRecord {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonRecord) : {}
}

function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return fallback
}

function asNumber(v: unknown, fallback = 0): number {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v)
    if (Number.isFinite(n)) return n
  }
  return fallback
}

function asBool(v: unknown, fallback = false): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (s === 'true' || s === '1' || s === 'yes') return true
    if (s === 'false' || s === '0' || s === 'no' || s === '') return false
  }
  return fallback
}

function parseMaybeJson<T>(v: unknown, fallback: T): T {
  if (v == null) return fallback
  if (typeof v === 'string') {
    const trimmed = v.trim()
    if (!trimmed) return fallback
    try {
      return JSON.parse(trimmed) as T
    } catch {
      return fallback
    }
  }
  return v as T
}

function inferMediaTypeFromUrl(url: string): AcademyMediaType {
  const clean = url.split('?')[0].toLowerCase()
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video'
  if (/\.(mp3|wav|m4a|aac|ogg|opus|flac)$/.test(clean)) return 'audio'
  return 'image'
}

function normalizeMediaType(v: unknown, url = ''): AcademyMediaType {
  const s = asString(v, '').toLowerCase()
  if (s === 'image' || s === 'img' || s === 'photo') return 'image'
  if (s === 'audio' || s === 'voice' || s === 'sound') return 'audio'
  if (s === 'video' || s === 'clip' || s === 'movie') return 'video'
  return inferMediaTypeFromUrl(url)
}

function normalizeSectionKey(v: unknown): string | undefined {
  const s = asString(v, '').trim()
  return s || undefined
}

function normalizeMediaList(raw: unknown): AcademyMediaItem[] {
  const parsed = parseMaybeJson<unknown>(raw, [])
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Array.isArray((parsed as JsonRecord).items)
        ? ((parsed as JsonRecord).items as unknown[])
        : [parsed]
      : []

  const result: AcademyMediaItem[] = []
  for (const item of arr) {
    if (typeof item === 'string' && item.trim()) {
      const url = item.trim()
      result.push({ type: inferMediaTypeFromUrl(url), url })
      continue
    }
    const rec = asRecord(item)
    const url = asString(rec.url ?? rec.src ?? rec.mediaUrl ?? rec.media_url, '').trim()
    if (!url) continue
    result.push({
      id: asString(rec.id, '') || undefined,
      type: normalizeMediaType(rec.type ?? rec.kind ?? rec.mediaType ?? rec.media_type, url),
      url,
      title: asString(rec.title ?? rec.name ?? rec.label, '') || undefined,
      caption: asString(rec.caption ?? rec.description ?? rec.desc, '') || undefined,
      poster: asString(rec.poster ?? rec.coverUrl ?? rec.cover_url, '') || undefined,
      sectionKey: normalizeSectionKey(rec.sectionKey ?? rec.section_key),
    })
  }
  return result
}

function normalizeExampleBlock(raw: unknown): AcademyExampleBlock | null {
  const parsed = parseMaybeJson<unknown>(raw, null)
  if (!parsed) return null
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim()
    return trimmed ? { description: trimmed } : null
  }
  const rec = asRecord(parsed)
  const title = asString(rec.title ?? rec.label ?? rec.heading, '').trim()
  const description = asString(
    rec.description ?? rec.desc ?? rec.summary ?? rec.reason ?? rec.note ?? rec.analysis ?? rec.text,
    '',
  ).trim()
  const prompt = asString(rec.prompt ?? rec.promptText ?? rec.prompt_text, '').trim()

  const rawPoints = rec.points ?? rec.highlights ?? rec.tips ?? rec.reasons ?? rec.bullets
  const points: string[] = Array.isArray(rawPoints)
    ? rawPoints.map((p) => asString(p, '').trim()).filter(Boolean)
    : typeof rawPoints === 'string' && rawPoints.trim()
      ? rawPoints
          .split(/\r?\n/)
          .map((s) => s.replace(/^[-*•]\s*/, '').trim())
          .filter(Boolean)
      : []

  const mediaFromList = normalizeMediaList(rec.media ?? rec.mediaItems ?? rec.media_items)
  const singleUrl = asString(
    rec.mediaUrl ?? rec.media_url ?? rec.imageUrl ?? rec.image_url ?? rec.videoUrl ?? rec.video_url ?? rec.audioUrl ?? rec.audio_url ?? rec.url,
    '',
  ).trim()
  let mediaType: AcademyMediaType | undefined
  if (singleUrl) {
    const hint =
      rec.mediaType ??
      rec.media_type ??
      (rec.videoUrl || rec.video_url
        ? 'video'
        : rec.audioUrl || rec.audio_url
          ? 'audio'
          : rec.imageUrl || rec.image_url
            ? 'image'
            : undefined)
    mediaType = normalizeMediaType(hint, singleUrl)
  }

  const combinedMedia: AcademyMediaItem[] = [...mediaFromList]
  if (singleUrl && !combinedMedia.some((m) => m.url === singleUrl)) {
    combinedMedia.unshift({
      type: mediaType ?? inferMediaTypeFromUrl(singleUrl),
      url: singleUrl,
      title: title || undefined,
    })
  }

  if (!title && !description && !prompt && points.length === 0 && combinedMedia.length === 0) {
    return null
  }

  return {
    title: title || undefined,
    description: description || undefined,
    points: points.length > 0 ? points : undefined,
    prompt: prompt || undefined,
    mediaType,
    mediaUrl: singleUrl || undefined,
    media: combinedMedia.length > 0 ? combinedMedia : undefined,
  }
}

function normalizeShowcaseCases(raw: unknown): AcademyShowcaseCase[] {
  const parsed = parseMaybeJson<unknown>(raw, [])
  if (!Array.isArray(parsed)) return []

  const cases: AcademyShowcaseCase[] = []
  for (let i = 0; i < parsed.length; i++) {
    const rec = asRecord(parsed[i])
    const title = asString(rec.title ?? rec.name, '').trim() || `实战案例 ${i + 1}`
    const description = asString(rec.description ?? rec.desc ?? rec.summary, '').trim()
    const videoUrl = asString(
      rec.videoUrl ??
        rec.video_url ??
        rec.video ??
        rec.mediaUrl ??
        rec.media_url ??
        rec.imageUrl ??
        rec.image_url,
      '',
    ).trim()
    const prompt = asString(rec.prompt ?? rec.promptText ?? rec.prompt_text, '').trim()
    const refAudioUrl = asString(rec.refAudioUrl ?? rec.ref_audio_url ?? rec.audioUrl ?? rec.audio_url ?? rec.audio, '').trim()
    const sectionKey = normalizeSectionKey(rec.sectionKey ?? rec.section_key)

    const rawRefImages = rec.refImages ?? rec.ref_images ?? rec.referenceImages ?? rec.reference_images ?? rec.images
    const refImages: string[] = Array.isArray(rawRefImages)
      ? rawRefImages
          .map((img) => {
            if (typeof img === 'string') return img.trim()
            const imgRec = asRecord(img)
            return asString(imgRec.url ?? imgRec.src, '').trim()
          })
          .filter(Boolean)
      : typeof rawRefImages === 'string' && rawRefImages.trim()
        ? [rawRefImages.trim()]
        : []

    if (!title && !videoUrl && !prompt && refImages.length === 0 && !refAudioUrl) continue
    cases.push({
      id: asString(rec.id, '') || `case-${i + 1}`,
      title,
      description: description || undefined,
      videoUrl: videoUrl || undefined,
      prompt: prompt || undefined,
      refImages,
      refAudioUrl: refAudioUrl || undefined,
      sectionKey,
    })
  }
  return cases
}

function computeRemainingDays(expiresAt: string | null, rawRemaining: unknown): number | null {
  if (rawRemaining !== undefined && rawRemaining !== null && rawRemaining !== '') {
    const n = asNumber(rawRemaining, Number.NaN)
    if (Number.isFinite(n)) return Math.max(0, Math.ceil(n))
  }
  if (!expiresAt) return null
  const expMs = new Date(expiresAt).getTime()
  if (Number.isNaN(expMs)) return null
  const diff = expMs - Date.now()
  if (diff <= 0) return 0
  return Math.ceil(diff / 86_400_000)
}

function normalizeEnrollmentStatus(raw: unknown): AcademyEnrollmentStatus {
  const s = asString(raw, '').toLowerCase()
  if (s === 'active' || s === 'enrolled' || s === 'learning' || s === 'in_progress') return 'active'
  if (s === 'completed' || s === 'finished' || s === 'done') return 'completed'
  if (s === 'expired' || s === 'timeout' || s === 'auto_unenrolled') return 'expired'
  return 'not_enrolled'
}

export function normalizeEnrollment(raw: unknown, fallbackRecord?: JsonRecord): AcademyEnrollment | null {
  const rec = asRecord(raw)
  const src = Object.keys(rec).length > 0 ? rec : fallbackRecord ? fallbackRecord : {}
  const statusRaw = src.status ?? src.enrollmentStatus ?? src.enrollment_status
  const enrolledAt = asString(src.enrolledAt ?? src.enrolled_at, '') || null
  const expiresAt = asString(src.expiresAt ?? src.expires_at, '') || null
  const completedAt = asString(src.completedAt ?? src.completed_at, '') || null
  const rewardGrantedAt = asString(src.rewardGrantedAt ?? src.reward_granted_at, '') || null
  const rewardGranted = asBool(src.rewardGranted ?? src.reward_granted, Boolean(rewardGrantedAt))

  if (!statusRaw && !enrolledAt && !expiresAt && !completedAt && !rewardGranted) {
    return null
  }

  let status = normalizeEnrollmentStatus(statusRaw)
  if (status === 'not_enrolled' && enrolledAt) {
    status = completedAt ? 'completed' : 'active'
  }

  const remainingDays = computeRemainingDays(
    expiresAt,
    src.remainingDays ?? src.remaining_days ?? src.daysLeft ?? src.days_left,
  )

  return {
    id: (src.id as string | number | undefined) ?? undefined,
    courseId: asString(src.courseId ?? src.course_id, '') || undefined,
    status,
    enrolledAt,
    expiresAt,
    completedAt,
    remainingDays,
    rewardGranted,
    rewardGrantedAt,
    justExpired: asBool(src.justExpired ?? src.just_expired ?? src.autoExpired ?? src.auto_expired, false),
  }
}

function normalizeChapter(raw: unknown, courseIdFallback: string, completedIdSet?: Set<string>): AcademyChapter {
  const rec = asRecord(raw)
  const id = asString(rec.id, '')
  const completedAt = asString(rec.completedAt ?? rec.completed_at, '') || null
  const completed =
    asBool(rec.completed ?? rec.isCompleted ?? rec.is_completed, false) ||
    Boolean(completedAt) ||
    (completedIdSet ? completedIdSet.has(id) : false)

  return {
    id,
    courseId: asString(rec.courseId ?? rec.course_id, courseIdFallback),
    sortOrder: asNumber(rec.sortOrder ?? rec.sort_order ?? rec.order, 0),
    title: asString(rec.title, '未命名章节'),
    summary: asString(rec.summary ?? rec.goal ?? rec.subtitle ?? rec.objective, ''),
    contentMd: asString(rec.contentMd ?? rec.content_md ?? rec.content ?? rec.body, ''),
    promptText: asString(rec.promptText ?? rec.prompt_text ?? rec.prompt, ''),
    isFree: asBool(rec.isFree ?? rec.is_free, true),
    media: normalizeMediaList(
      rec.media ??
        rec.showcase_media ??
        rec.showcaseMedia ??
        rec.showcase_media_json ??
        rec.showcaseMediaJson ??
        rec.mediaItems ??
        rec.media_items ??
        rec.media_json ??
        rec.mediaJson,
    ),
    goodExample: normalizeExampleBlock(rec.goodExample ?? rec.good_example ?? rec.good_example_json ?? rec.goodExampleJson),
    badExample: normalizeExampleBlock(rec.badExample ?? rec.bad_example ?? rec.bad_example_json ?? rec.badExampleJson),
    cases: normalizeShowcaseCases(rec.cases ?? rec.showcaseCases ?? rec.showcase_cases ?? rec.cases_json ?? rec.casesJson),
    completed,
    completedAt,
    createdAt: asString(rec.createdAt ?? rec.created_at, '') || undefined,
    updatedAt: asString(rec.updatedAt ?? rec.updated_at, '') || undefined,
  }
}

function normalizeCourseSummary(raw: unknown): AcademyCourseSummary {
  const rec = asRecord(raw)
  const enrollment = normalizeEnrollment(rec.enrollment, rec)
  const chaptersArr = Array.isArray(rec.chapters) ? rec.chapters : []
  const chapterCount = asNumber(
    rec.chapterCount ?? rec.chapter_count ?? rec.totalChapters ?? rec.total_chapters,
    chaptersArr.length,
  )
  const completedCount = asNumber(
    rec.completedCount ?? rec.completed_count ?? rec.completedChapters ?? rec.completed_chapters,
    0,
  )

  return {
    id: asString(rec.id, ''),
    title: asString(rec.title, '未命名课程'),
    description: asString(rec.description ?? rec.summary, ''),
    coverUrl: asString(rec.coverUrl ?? rec.cover_url, ''),
    rewardCredits: asNumber(rec.rewardCredits ?? rec.reward_credits, 1),
    durationDays: asNumber(rec.durationDays ?? rec.duration_days, 30),
    sortOrder: asNumber(rec.sortOrder ?? rec.sort_order, 0),
    published: asBool(rec.published ?? rec.isPublished ?? rec.is_published, true),
    chapterCount,
    completedCount,
    enrollment,
    createdAt: asString(rec.createdAt ?? rec.created_at, '') || undefined,
    updatedAt: asString(rec.updatedAt ?? rec.updated_at, '') || undefined,
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  }
  if (init?.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json'
  }

  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers,
  })

  const text = await res.text()
  let data: unknown = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = { message: text }
    }
  }

  if (!res.ok) {
    const rec = asRecord(data)
    const msg =
      (typeof rec.message === 'string' && rec.message) ||
      (typeof rec.error === 'string' && rec.error) ||
      `请求失败 (${res.status})`
    const code =
      (typeof rec.code === 'string' && rec.code) ||
      (typeof rec.errorCode === 'string' && rec.errorCode) ||
      (typeof rec.error_code === 'string' && rec.error_code) ||
      `HTTP_${res.status}`
    throw new AcademyApiError(msg, res.status, code, rec)
  }

  return data as T
}

/**
 * 路由变体安全回退：仅当 HTTP 404 且非业务资源缺失错误码时，才尝试下一个候选路径。
 */
async function requestWithFallback<T>(urls: string[], init?: RequestInit): Promise<T> {
  let lastErr: unknown = null
  for (let i = 0; i < urls.length; i++) {
    try {
      return await requestJson<T>(urls[i], init)
    } catch (err) {
      lastErr = err
      const isRouteMissing =
        err instanceof AcademyApiError &&
        err.status === 404 &&
        !err.code.toLowerCase().includes('course_not_found') &&
        !err.code.toLowerCase().includes('chapter_not_found')
      if (!isRouteMissing || i === urls.length - 1) {
        throw err
      }
    }
  }
  throw lastErr
}

/* ==========================================================================
   公共 / 会员接口
   ========================================================================== */

export async function listAcademyCourses(): Promise<AcademyCourseSummary[]> {
  const raw = await requestJson<unknown>('/api/academy/courses')
  const list = Array.isArray(raw)
    ? raw
    : Array.isArray(asRecord(raw).courses)
      ? (asRecord(raw).courses as unknown[])
      : Array.isArray(asRecord(raw).items)
        ? (asRecord(raw).items as unknown[])
        : []
  return list
    .map(normalizeCourseSummary)
    .filter((c) => Boolean(c.id))
    .sort((a, b) => a.sortOrder - b.sortOrder)
}

export async function getAcademyCourseDetail(courseId: string): Promise<AcademyCourseDetail> {
  const encoded = encodeURIComponent(courseId)
  const raw = await requestJson<unknown>(`/api/academy/courses/${encoded}`)
  const rec = asRecord(raw)
  const courseObj = Object.keys(asRecord(rec.course)).length > 0 ? asRecord(rec.course) : rec

  const completedIdsRaw =
    rec.completedChapterIds ??
    rec.completed_chapter_ids ??
    courseObj.completedChapterIds ??
    courseObj.completed_chapter_ids ??
    []
  const completedSet = new Set<string>(
    Array.isArray(completedIdsRaw) ? completedIdsRaw.map((id) => asString(id, '')).filter(Boolean) : [],
  )

  const progressArr = rec.progress ?? rec.chapterProgress ?? rec.chapter_progress
  if (Array.isArray(progressArr)) {
    for (const p of progressArr) {
      const pRec = asRecord(p)
      const cid = asString(pRec.chapterId ?? pRec.chapter_id, '')
      if (cid) completedSet.add(cid)
    }
  }

  const rawChapters = Array.isArray(rec.chapters)
    ? rec.chapters
    : Array.isArray(courseObj.chapters)
      ? (courseObj.chapters as unknown[])
      : []

  const summary = normalizeCourseSummary(courseObj)
  const enrollment =
    normalizeEnrollment(rec.enrollment ?? courseObj.enrollment, rec) ?? summary.enrollment
  if (enrollment && asBool(rec.justExpired ?? rec.just_expired ?? rec.expiredNow ?? rec.expired_now, false)) {
    enrollment.justExpired = true
  }

  const chapters = rawChapters
    .map((ch) => normalizeChapter(ch, summary.id || courseId, completedSet))
    .sort((a, b) => a.sortOrder - b.sortOrder)

  const completedCount = chapters.filter((ch) => ch.completed).length

  return {
    ...summary,
    id: summary.id || courseId,
    enrollment,
    chapters,
    chapterCount: chapters.length,
    completedCount,
  }
}

export async function enrollAcademyCourse(courseId: string): Promise<EnrollCourseResult> {
  const encoded = encodeURIComponent(courseId)
  const raw = await requestJson<unknown>(`/api/academy/courses/${encoded}/enroll`, {
    method: 'POST',
    body: JSON.stringify({ courseId, course_id: courseId }),
  })
  const rec = asRecord(raw)
  return {
    enrolled: asBool(rec.enrolled ?? rec.ok, true),
    enrollment: normalizeEnrollment(rec.enrollment, rec),
    message: asString(rec.message, '') || undefined,
  }
}

export async function completeAcademyChapter(
  courseId: string,
  chapterId: string,
): Promise<CompleteChapterResult> {
  const encCourse = encodeURIComponent(courseId)
  const encChapter = encodeURIComponent(chapterId)
  const raw = await requestWithFallback<unknown>(
    [
      `/api/academy/chapters/${encChapter}/complete`,
      `/api/academy/courses/${encCourse}/chapters/${encChapter}/complete`,
    ],
    {
      method: 'POST',
      body: JSON.stringify({ courseId, course_id: courseId, chapterId, chapter_id: chapterId }),
    },
  )
  const rec = asRecord(raw)
  return {
    completed: asBool(rec.completed ?? rec.ok, true),
    alreadyCompleted: asBool(rec.alreadyCompleted ?? rec.already_completed, false),
    courseCompleted: asBool(rec.courseCompleted ?? rec.course_completed, false),
    rewardGranted: asBool(rec.rewardGranted ?? rec.reward_granted, false),
    rewardCredits: asNumber(rec.rewardCredits ?? rec.reward_credits, 1),
    completedCount:
      rec.completedCount !== undefined || rec.completed_count !== undefined
        ? asNumber(rec.completedCount ?? rec.completed_count, 0)
        : undefined,
    totalChapters:
      rec.totalChapters !== undefined || rec.total_chapters !== undefined
        ? asNumber(rec.totalChapters ?? rec.total_chapters, 0)
        : undefined,
    enrollment: normalizeEnrollment(rec.enrollment),
    message: asString(rec.message, '') || undefined,
  }
}

/* ==========================================================================
   管理员接口（仅 isAdmin === true 时由 UI 触发，后端同时强校验 requireAdmin）
   ========================================================================== */

function buildCourseBody(payload: AdminCoursePayload): string {
  return JSON.stringify({
    title: payload.title.trim(),
    description: payload.description.trim(),
    coverUrl: payload.coverUrl.trim(),
    cover_url: payload.coverUrl.trim(),
    rewardCredits: payload.rewardCredits,
    reward_credits: payload.rewardCredits,
    durationDays: payload.durationDays,
    duration_days: payload.durationDays,
    sortOrder: payload.sortOrder,
    sort_order: payload.sortOrder,
    published: payload.published ? 1 : 0,
    isPublished: payload.published,
  })
}

function buildChapterBody(payload: AdminChapterPayload): string {
  return JSON.stringify({
    title: payload.title.trim(),
    content_md: payload.content_md,
  })
}

function normalizeUploadedKind(raw: unknown, file: File): AcademyUploadedMediaKind {
  const s = asString(raw, '').trim().toLowerCase()
  if (s === 'image' || s === 'audio' || s === 'video' || s === 'file') {
    return s
  }
  return inferUploadedKindFromFile(file)
}

/**
 * 管理员富媒体上传接口：以 multipart/form-data（字段名 file）上传图片 / 音频 / 视频 / 通用附件。
 */
export async function uploadAcademyMediaApi(file: File): Promise<AcademyUploadedMedia> {
  const endpoints = ['/api/academy/admin/upload', '/api/admin/academy/upload']
  let lastErr: unknown = null

  for (let i = 0; i < endpoints.length; i++) {
    const formData = new FormData()
    formData.append('file', file)

    const res = await fetch(endpoints[i], {
      method: 'POST',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      body: formData,
    })

    const text = await res.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = { message: text }
      }
    }

    if (!res.ok) {
      const rec = asRecord(data)
      const msg =
        (typeof rec.message === 'string' && rec.message) ||
        (typeof rec.error === 'string' && rec.error) ||
        `上传失败 (${res.status})`
      const code =
        (typeof rec.code === 'string' && rec.code) ||
        (typeof rec.errorCode === 'string' && rec.errorCode) ||
        (typeof rec.error_code === 'string' && rec.error_code) ||
        `HTTP_${res.status}`
      const err = new AcademyApiError(msg, res.status, code, rec)
      lastErr = err
      if (res.status === 404 && i < endpoints.length - 1) {
        continue
      }
      throw err
    }

    const rec = asRecord(data)
    const payload =
      Object.keys(asRecord(rec.file)).length > 0
        ? asRecord(rec.file)
        : Object.keys(asRecord(rec.data)).length > 0
          ? asRecord(rec.data)
          : rec

    const url = asString(payload.url ?? payload.path ?? payload.src, '').trim()
    if (!url) {
      throw new AcademyApiError('上传成功但未返回有效文件地址', 500, 'INVALID_UPLOAD_RESPONSE', rec)
    }

    return {
      url,
      name: asString(payload.name ?? payload.filename ?? payload.originalName, '').trim() || file.name,
      kind: normalizeUploadedKind(payload.kind ?? payload.type, file),
      size: asNumber(payload.size, file.size),
    }
  }

  throw lastErr instanceof Error ? lastErr : new AcademyApiError('上传失败', 500, 'UPLOAD_FAILED')
}

export async function createAdminCourse(payload: AdminCoursePayload): Promise<AcademyCourseSummary> {
  const raw = await requestWithFallback<unknown>(
    ['/api/admin/academy/courses', '/api/academy/admin/courses'],
    { method: 'POST', body: buildCourseBody(payload) },
  )
  const rec = asRecord(raw)
  return normalizeCourseSummary(Object.keys(asRecord(rec.course)).length > 0 ? rec.course : rec)
}

export async function updateAdminCourse(
  courseId: string,
  payload: AdminCoursePayload,
): Promise<AcademyCourseSummary> {
  const enc = encodeURIComponent(courseId)
  const raw = await requestWithFallback<unknown>(
    [`/api/admin/academy/courses/${enc}`, `/api/academy/admin/courses/${enc}`],
    { method: 'PUT', body: buildCourseBody(payload) },
  )
  const rec = asRecord(raw)
  return normalizeCourseSummary(Object.keys(asRecord(rec.course)).length > 0 ? rec.course : rec)
}

export async function deleteAdminCourse(courseId: string): Promise<void> {
  const enc = encodeURIComponent(courseId)
  await requestWithFallback<unknown>(
    [`/api/admin/academy/courses/${enc}`, `/api/academy/admin/courses/${enc}`],
    { method: 'DELETE' },
  )
}

export async function createAdminChapter(
  courseId: string,
  payload: AdminChapterPayload,
): Promise<AcademyChapter> {
  const encCourse = encodeURIComponent(courseId)
  const raw = await requestWithFallback<unknown>(
    [
      `/api/admin/academy/courses/${encCourse}/chapters`,
      `/api/academy/admin/courses/${encCourse}/chapters`,
    ],
    { method: 'POST', body: buildChapterBody(payload) },
  )
  const rec = asRecord(raw)
  return normalizeChapter(
    Object.keys(asRecord(rec.chapter)).length > 0 ? rec.chapter : rec,
    courseId,
  )
}

export async function updateAdminChapter(
  courseId: string,
  chapterId: string,
  payload: AdminChapterPayload,
): Promise<AcademyChapter> {
  const encCourse = encodeURIComponent(courseId)
  const encChapter = encodeURIComponent(chapterId)
  const raw = await requestWithFallback<unknown>(
    [
      `/api/admin/academy/chapters/${encChapter}`,
      `/api/admin/academy/courses/${encCourse}/chapters/${encChapter}`,
      `/api/academy/admin/chapters/${encChapter}`,
      `/api/academy/admin/courses/${encCourse}/chapters/${encChapter}`,
    ],
    { method: 'PUT', body: buildChapterBody(payload) },
  )
  const rec = asRecord(raw)
  return normalizeChapter(
    Object.keys(asRecord(rec.chapter)).length > 0 ? rec.chapter : rec,
    courseId,
  )
}

export async function deleteAdminChapter(courseId: string, chapterId: string): Promise<void> {
  const encCourse = encodeURIComponent(courseId)
  const encChapter = encodeURIComponent(chapterId)
  await requestWithFallback<unknown>(
    [
      `/api/admin/academy/chapters/${encChapter}`,
      `/api/admin/academy/courses/${encCourse}/chapters/${encChapter}`,
      `/api/academy/admin/chapters/${encChapter}`,
      `/api/academy/admin/courses/${encCourse}/chapters/${encChapter}`,
    ],
    { method: 'DELETE' },
  )
}

/* ==========================================================================
   管理员导出接口（单章 Markdown + 资源 ZIP / 整套课程 ZIP）
   ========================================================================== */

function sanitizeExportFilename(rawName: string, defaultBase: string): string {
  const leaf = rawName.split(/[\\/]/).pop() ?? ''
  const cleaned = leaf
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const base = cleaned || defaultBase
  return /\.zip$/i.test(base) ? base : `${base}.zip`
}

function parseContentDispositionFilename(disposition: string | null): string | null {
  if (!disposition) return null

  const extMatch = disposition.match(/filename\*\s*=\s*(?:"([^"]*)"|([^;\r\n]+))/i)
  if (extMatch) {
    const rawExt = (extMatch[1] ?? extMatch[2] ?? '').trim()
    const charsetMatch = rawExt.match(/^[a-z0-9_-]*'[^']*'(.*)$/i)
    const encoded = (charsetMatch ? charsetMatch[1] : rawExt).trim()
    if (encoded) {
      try {
        const decoded = decodeURIComponent(encoded).trim()
        if (decoded) return decoded
      } catch {
        return encoded
      }
    }
  }

  const quotedMatch = disposition.match(/filename\s*=\s*"((?:\\.|[^"\\])*)"/i)
  if (quotedMatch) {
    const unescaped = quotedMatch[1].replace(/\\(.)/g, '$1').trim()
    if (unescaped) return unescaped
  }

  const bareMatch = disposition.match(/filename\s*=\s*([^;\r\n]+)/i)
  if (bareMatch) {
    const bare = bareMatch[1].trim()
    if (bare) return bare
  }

  return null
}

async function downloadAcademyZip(
  url: string,
  fallbackName: string | undefined,
  defaultBase: string,
): Promise<{ filename: string }> {
  const res = await fetch(url, {
    method: 'GET',
    credentials: 'include',
    headers: {
      Accept: 'application/zip, application/octet-stream, application/json',
    },
  })

  if (!res.ok) {
    const text = await res.text()
    let data: unknown = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = { message: text }
      }
    }
    const rec = asRecord(data)
    const msg =
      (typeof rec.message === 'string' && rec.message) ||
      (typeof rec.error === 'string' && rec.error) ||
      `导出失败 (${res.status})`
    const code =
      (typeof rec.code === 'string' && rec.code) ||
      (typeof rec.errorCode === 'string' && rec.errorCode) ||
      (typeof rec.error_code === 'string' && rec.error_code) ||
      `HTTP_${res.status}`
    throw new AcademyApiError(msg, res.status, code, rec)
  }

  const headerFilename = parseContentDispositionFilename(res.headers.get('content-disposition'))
  const filename = sanitizeExportFilename(headerFilename || fallbackName || '', defaultBase)
  const blob = await res.blob()

  if (typeof document !== 'undefined' && typeof URL !== 'undefined') {
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = filename
    anchor.style.display = 'none'
    document.body.appendChild(anchor)
    try {
      anchor.click()
    } finally {
      document.body.removeChild(anchor)
      if (typeof window !== 'undefined') {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      } else {
        URL.revokeObjectURL(objectUrl)
      }
    }
  }

  return { filename }
}

export async function exportAcademyChapterZip(
  chapterId: string,
  fallbackName?: string,
): Promise<{ filename: string }> {
  const encChapter = encodeURIComponent(chapterId)
  return downloadAcademyZip(
    `/api/academy/chapters/${encChapter}/export`,
    fallbackName,
    `chapter-${chapterId}`,
  )
}

export async function exportAcademyCourseZip(
  courseId: string,
  fallbackName?: string,
): Promise<{ filename: string }> {
  const encCourse = encodeURIComponent(courseId)
  return downloadAcademyZip(
    `/api/academy/courses/${encCourse}/export`,
    fallbackName,
    `course-${courseId}`,
  )
}
