/**
 * 「学院（Academy）」前端领域类型定义
 * 对齐 docs/prd-academy.md 数据表与 API 契约，并在 API 层完成 camelCase / snake_case 归一化。
 */

export type AcademyMediaType = 'image' | 'audio' | 'video'

export type AcademyUploadedMediaKind = 'image' | 'audio' | 'video' | 'file'

export interface AcademyUploadedMedia {
  url: string
  name: string
  kind: AcademyUploadedMediaKind
  size: number
}

export interface AcademyMediaItem {
  id?: string
  type: AcademyMediaType
  url: string
  title?: string
  caption?: string
  poster?: string
  /** 可选：绑定所属二级小节号（如 "1.1"、"2.3"），命中后内嵌渲染于该小节下方 */
  sectionKey?: string
}

export interface AcademyExampleBlock {
  title?: string
  description?: string
  points?: string[]
  prompt?: string
  mediaType?: AcademyMediaType
  mediaUrl?: string
  media?: AcademyMediaItem[]
}

export interface AcademyShowcaseCase {
  id?: string
  title: string
  description?: string
  videoUrl?: string
  prompt?: string
  refImages: string[]
  refAudioUrl?: string
  /** 可选：绑定所属二级小节号（如 "1.1"、"2.3"），命中后内嵌渲染于该小节下方 */
  sectionKey?: string
}

export type AcademyEnrollmentStatus = 'not_enrolled' | 'active' | 'completed' | 'expired'

export interface AcademyEnrollment {
  id?: string | number
  courseId?: string
  status: AcademyEnrollmentStatus
  enrolledAt: string | null
  expiresAt: string | null
  completedAt: string | null
  remainingDays: number | null
  rewardGranted: boolean
  rewardGrantedAt?: string | null
  /** 后端在惰性检查中刚刚触发了 30 天超时退订 */
  justExpired?: boolean
}

export interface AcademyChapter {
  id: string
  courseId: string
  sortOrder: number
  title: string
  summary: string
  contentMd: string
  promptText: string
  isFree: boolean
  media: AcademyMediaItem[]
  goodExample: AcademyExampleBlock | null
  badExample: AcademyExampleBlock | null
  cases: AcademyShowcaseCase[]
  completed: boolean
  completedAt: string | null
  createdAt?: string
  updatedAt?: string
}

export interface AcademyCourseSummary {
  id: string
  title: string
  description: string
  coverUrl: string
  rewardCredits: number
  durationDays: number
  sortOrder: number
  published: boolean
  chapterCount: number
  completedCount: number
  enrollment: AcademyEnrollment | null
  createdAt?: string
  updatedAt?: string
}

export interface AcademyCourseDetail extends AcademyCourseSummary {
  chapters: AcademyChapter[]
}

export interface CompleteChapterResult {
  completed: boolean
  alreadyCompleted?: boolean
  courseCompleted: boolean
  rewardGranted: boolean
  rewardCredits: number
  completedCount?: number
  totalChapters?: number
  enrollment?: AcademyEnrollment | null
  message?: string
}

export interface EnrollCourseResult {
  enrolled: boolean
  enrollment: AcademyEnrollment | null
  message?: string
}

export interface AdminCoursePayload {
  title: string
  description: string
  coverUrl: string
  rewardCredits: number
  durationDays: number
  sortOrder: number
  published: boolean
}

/** 极简章节写操作契约：仅传标题与 Markdown 正文 */
export interface AdminChapterPayload {
  title: string
  content_md: string
}
