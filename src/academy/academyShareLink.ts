/**
 * 「学院（Academy）」章节与小节级直达分享链接解析、构建与复制工具
 *
 * URL Hash 约定：`#/academy?course=<courseId>&chapter=<chapterId>&section=<sectionKey>`
 * - 三个参数均可选，缺省时回落到默认课程/首章/章顶；
 * - 地址栏同步统一走 `window.history.replaceState`，不污染浏览器返回栈，也不触发冗余 `hashchange`。
 */

import type { AcademySubsectionSummary } from './academyMarkdown'

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 降级到 execCommand */
  }
  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.top = '-9999px'
    textarea.style.left = '-9999px'
    textarea.style.opacity = '0'
    document.body.appendChild(textarea)
    textarea.focus()
    textarea.select()
    textarea.setSelectionRange(0, text.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(textarea)
    return ok
  } catch {
    return false
  }
}

export interface AcademyShareParams {
  course?: string
  chapter?: string
  section?: string
}

export function isAcademyHash(rawHash: string): boolean {
  const hash = String(rawHash || '').trim()
  if (!hash.startsWith('#/academy')) return false
  const rest = hash.slice('#/academy'.length)
  return rest === '' || rest.startsWith('?') || rest.startsWith('/')
}

export function parseAcademyHash(rawHash: string): AcademyShareParams {
  if (!isAcademyHash(rawHash)) return {}
  const hash = String(rawHash || '').trim()
  const qIdx = hash.indexOf('?')
  if (qIdx < 0) return {}
  const params = new URLSearchParams(hash.slice(qIdx + 1))
  const course = params.get('course')?.trim() || undefined
  const chapter = params.get('chapter')?.trim() || undefined
  const section = params.get('section')?.trim() || undefined
  return { course, chapter, section }
}

export function buildAcademyHash(params: AcademyShareParams): string {
  const sp = new URLSearchParams()
  const course = params.course?.trim()
  const chapter = params.chapter?.trim()
  const section = params.section?.trim()
  if (course) sp.set('course', course)
  if (chapter) sp.set('chapter', chapter)
  if (section) sp.set('section', section)
  const query = sp.toString()
  return query ? `#/academy?${query}` : '#/academy'
}

export function buildAcademyShareUrl(params: AcademyShareParams): string {
  const hash = buildAcademyHash(params)
  if (typeof window === 'undefined') return hash
  return `${window.location.origin}${window.location.pathname}${hash}`
}

export function replaceAcademyHash(params: AcademyShareParams): void {
  if (typeof window === 'undefined') return
  const nextHash = buildAcademyHash(params)
  if (window.location.hash === nextHash) return
  try {
    window.history.replaceState(null, '', nextHash)
  } catch {
    /* 沙箱或受限环境下静默忽略 */
  }
}

export async function copyAcademyShareUrl(
  params: AcademyShareParams,
): Promise<{ ok: boolean; url: string }> {
  const url = buildAcademyShareUrl(params)
  const ok = await copyTextToClipboard(url)
  return { ok, url }
}

/**
 * 为二级小节生成稳定且可读的 `section` 查询参数值：
 * 1. 优先使用标题解析出的多级编号 `sectionKey`（如 `6.2`）；
 * 2. 若无 `sectionKey` 且 `badge` 在本章唯一（如 `01`、`1`），使用 `badge`；
 * 3. 兜底使用小节 DOM `id`，确保任意 Markdown 标题均可唯一定位。
 */
export function getSubsectionShareKey(
  sub: Pick<AcademySubsectionSummary, 'id' | 'sectionKey' | 'badge'>,
  allSubsections?: ReadonlyArray<Pick<AcademySubsectionSummary, 'id' | 'sectionKey' | 'badge'>>,
): string {
  const explicitKey = sub.sectionKey?.trim()
  if (explicitKey) return explicitKey

  const badge = sub.badge?.trim()
  if (badge) {
    if (!allSubsections) return badge
    let count = 0
    for (const item of allSubsections) {
      if (item.badge?.trim() === badge) {
        count += 1
        if (count > 1) break
      }
    }
    if (count <= 1) return badge
  }

  return sub.id
}

/**
 * 根据 URL 中的 `section` 参数在章节二级小节列表中定位目标小节。
 * 兼容 `6.2`（sectionKey）、DOM `id`、序号 `badge` 以及纯文本标题。
 */
export function findSubsectionByParam<
  T extends Pick<AcademySubsectionSummary, 'id' | 'sectionKey' | 'badge' | 'title' | 'shortLabel'>,
>(subsections: ReadonlyArray<T>, sectionParam: string | null | undefined): T | null {
  const target = (sectionParam || '').trim()
  if (!target || subsections.length === 0) return null

  const byKey = subsections.find((s) => s.sectionKey?.trim() === target)
  if (byKey) return byKey

  const byId = subsections.find((s) => s.id === target)
  if (byId) return byId

  const byBadge = subsections.find((s) => s.badge?.trim() === target)
  if (byBadge) return byBadge

  const targetLower = target.toLowerCase()
  return (
    subsections.find(
      (s) =>
        s.sectionKey?.trim().toLowerCase() === targetLower ||
        s.badge?.trim().toLowerCase() === targetLower ||
        s.title.trim().toLowerCase() === targetLower ||
        s.shortLabel.trim().toLowerCase() === targetLower,
    ) ?? null
  )
}
