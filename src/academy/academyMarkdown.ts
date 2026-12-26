/**
 * 「学院（Academy）」通用 Markdown 小节解析与媒体类型推断工具
 * 供左侧章节目录树与右侧正文锚点共用，确保 DOM `id` 与 `sectionKey` 100% 一致。
 */

import type { AcademyMediaType, AcademyUploadedMediaKind } from './academyTypes'

export interface ChapterSubsection {
  id: string
  index: number
  /** 去除行内 Markdown 标记后的纯文本标题 */
  title: string
  /** 兼容别名，与 title 一致 */
  plainTitle: string
  /** 从二级小节标题提取的编号键（如 "1.1"、"2.3"），用于匹配专属媒体与案例 */
  sectionKey: string | null
  /** 目录序号（优先提取标题自带编号，如 1.1；否则补两位序号） */
  badge: string
  /** 去除前置序号后的简洁小节名称 */
  shortLabel: string
  /** 含 ## 标题行与小节正文的完整 Markdown */
  markdown: string
}

export interface AcademySubsectionSummary {
  id: string
  sectionKey: string | null
  title: string
  badge: string
  shortLabel: string
}

export interface ParsedChapterContent {
  leadMarkdown: string
  sections: ChapterSubsection[]
}

export function formatSectionNo(n: number): string {
  return String(n).padStart(2, '0')
}

export function stripUrlQueryAndHash(url: string): string {
  return url.split('#')[0].split('?')[0].trim().toLowerCase()
}

export function inferMediaTypeFromUrl(
  url: string,
  fallback: AcademyMediaType = 'image',
): AcademyMediaType {
  const clean = stripUrlQueryAndHash(url)
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(clean)) return 'video'
  if (/\.(mp3|wav|ogg|m4a|aac|opus|flac)$/.test(clean)) return 'audio'
  if (/\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(clean)) return 'image'
  return fallback
}

export function resolveMediaType(
  explicitType: unknown,
  url: string,
  fallback: AcademyMediaType = 'image',
): AcademyMediaType {
  const normalized = typeof explicitType === 'string' ? explicitType.trim().toLowerCase() : ''
  if (normalized === 'image' || normalized === 'img' || normalized === 'photo') return 'image'
  if (normalized === 'audio' || normalized === 'voice' || normalized === 'sound') return 'audio'
  if (normalized === 'video' || normalized === 'clip' || normalized === 'movie') return 'video'
  return inferMediaTypeFromUrl(url, fallback)
}

export function inferUploadedKindFromFile(file: File): AcademyUploadedMediaKind {
  const mime = (file.type || '').toLowerCase()
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime.startsWith('video/')) return 'video'
  const lowerName = (file.name || '').toLowerCase()
  if (/\.(png|jpe?g|webp|gif|avif|bmp|svg)$/.test(lowerName)) return 'image'
  if (/\.(mp3|wav|ogg|m4a|aac|opus|flac)$/.test(lowerName)) return 'audio'
  if (/\.(mp4|webm|mov|m4v|ogv)$/.test(lowerName)) return 'video'
  return 'file'
}

export function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/(^|\s)_([^_]+)_(?=\s|$)/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractSubsectionKey(plainTitle: string): string | null {
  const matched = plainTitle.trim().match(/^(\d+(?:\.\d+)+)\b/)
  return matched ? matched[1] : null
}

export function splitSubsectionBadge(
  plainTitle: string,
  index: number,
): { badge: string; shortLabel: string } {
  const multiLevel = plainTitle.match(/^(\d+(?:\.\d+)+)(?:[.\s、:：]+)(.+)$/)
  if (multiLevel && multiLevel[2].trim()) {
    return { badge: multiLevel[1], shortLabel: multiLevel[2].trim() }
  }
  const punctuated = plainTitle.match(/^(\d+)[.、:：]\s*(.+)$/)
  if (punctuated && punctuated[2].trim()) {
    return { badge: punctuated[1], shortLabel: punctuated[2].trim() }
  }
  const zeroPadded = plainTitle.match(/^(0\d+)\s+(.+)$/)
  if (zeroPadded && zeroPadded[2].trim()) {
    return { badge: zeroPadded[1], shortLabel: zeroPadded[2].trim() }
  }
  return { badge: formatSectionNo(index + 1), shortLabel: plainTitle }
}

export function buildSubsectionId(
  chapterId: string,
  plainTitle: string,
  index: number,
  usedIds: Set<string>,
): string {
  const chapterPrefix =
    chapterId.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'chapter'
  const titleSlug = plainTitle
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  const baseId = titleSlug
    ? `ac-sec-${chapterPrefix}-${index + 1}-${titleSlug}`
    : `ac-sec-${chapterPrefix}-${index + 1}`

  let candidate = baseId
  let suffix = 2
  while (usedIds.has(candidate)) {
    candidate = `${baseId}-${suffix}`
    suffix += 1
  }
  usedIds.add(candidate)
  return candidate
}

/**
 * 解析章节正文中的 `## ` 二级小标题（忽略围栏代码块内的 `##`），
 * 拆分为可选导语 + 有序小节列表，保证左侧小节目录与右侧 DOM 锚点严格一一对应。
 */
export function parseChapterContent(chapterId: string, contentMd: string): ParsedChapterContent {
  const normalized = contentMd.replace(/\r\n?/g, '\n')
  if (!normalized.trim()) {
    return { leadMarkdown: '', sections: [] }
  }

  const lines = normalized.split('\n')
  const leadLines: string[] = []
  const rawSections: Array<{ rawHeadingLine: string; headingText: string; bodyLines: string[] }> = []

  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  for (const line of lines) {
    const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const rest = fenceMatch[2]
      if (!fenceChar) {
        fenceChar = marker[0] as '`' | '~'
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === '') {
        fenceChar = null
        fenceLen = 0
      }
    }

    const h2Match = !fenceChar ? line.match(/^[ \t]{0,3}##[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/) : null
    if (h2Match) {
      rawSections.push({
        rawHeadingLine: line,
        headingText: h2Match[1].trim(),
        bodyLines: [],
      })
      continue
    }

    if (rawSections.length === 0) {
      leadLines.push(line)
    } else {
      rawSections[rawSections.length - 1].bodyLines.push(line)
    }
  }

  const usedIds = new Set<string>()
  const sections: ChapterSubsection[] = rawSections.map((sec, idx) => {
    const plainTitle = stripInlineMarkdown(sec.headingText) || `小节 ${idx + 1}`
    const sectionKey = extractSubsectionKey(plainTitle)
    const { badge, shortLabel } = splitSubsectionBadge(plainTitle, idx)
    const id = buildSubsectionId(chapterId, plainTitle, idx, usedIds)
    const bodyText = sec.bodyLines.join('\n').trim()
    const markdown = bodyText ? `${sec.rawHeadingLine}\n\n${bodyText}` : sec.rawHeadingLine
    return {
      id,
      index: idx,
      title: plainTitle,
      plainTitle,
      sectionKey,
      badge,
      shortLabel,
      markdown,
    }
  })

  return {
    leadMarkdown: leadLines.join('\n').trim(),
    sections,
  }
}

/**
 * 轻量抽取章节全部 `## ` 二级小节索引列表 `{ id, sectionKey, title, badge, shortLabel }`。
 */
export function extractChapterSubsections(
  chapterId: string,
  contentMd: string,
): AcademySubsectionSummary[] {
  return parseChapterContent(chapterId, contentMd).sections.map((sec) => ({
    id: sec.id,
    sectionKey: sec.sectionKey,
    title: sec.title,
    badge: sec.badge,
    shortLabel: sec.shortLabel,
  }))
}

/**
 * 判断一段 Markdown 文本中是否包含有效图片语法 `![alt](url)`（自动跳过围栏代码块与行内代码），
 * 用于判定当前章节哪一个分段包含首张正文图片，仅对该首图启用 eager 加载。
 */
export function hasMarkdownImage(contentMd: string): boolean {
  const normalized = contentMd.replace(/\r\n?/g, '\n')
  if (!normalized.includes('![')) return false

  const lines = normalized.split('\n')
  let fenceChar: '`' | '~' | null = null
  let fenceLen = 0

  for (const line of lines) {
    const fenceMatch = line.match(/^[ \t]{0,3}(`{3,}|~{3,})(.*)$/)
    if (fenceMatch) {
      const marker = fenceMatch[1]
      const rest = fenceMatch[2]
      if (!fenceChar) {
        fenceChar = marker[0] as '`' | '~'
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && rest.trim() === '') {
        fenceChar = null
        fenceLen = 0
      }
      continue
    }

    if (fenceChar) continue
    // 移除行内代码片段，避免代码示例中的 ![alt](url) 误判
    const withoutInlineCode = line.replace(/`[^`]*`/g, '')
    if (/!\[[^\]]*\]\([^)\s]+(?:\s+["'][^"']*["'])?\)/.test(withoutInlineCode)) {
      return true
    }
  }

  return false
}
