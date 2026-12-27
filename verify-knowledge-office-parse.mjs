/**
 * 知识库 PDF / Word (.docx) / Excel (.xlsx/.xls) 上传解析、预览、编辑与检索端到端回归测试。
 *
 * 覆盖：
 * 1. GET /api/knowledge/accepted-types 包含 .pdf / .docx / .xlsx / .xls 及对应 MIME
 * 2. 真实最小有效多页 .pdf 上传、GET 预览、/api/knowledge/doc、检索、PUT 在线编辑与实时重建索引
 * 3. 真实最小有效 .docx（含中文段落）上传、GET 预览、检索、PUT 在线编辑与实时重建索引
 * 4. 真实最小有效多 Sheet .xlsx 与 .xls（BIFF8）上传、按 Sheet + CSV 输出预览、检索与在线编辑
 * 5. 纯图片/空文本扫描件 .pdf、空 .docx、空 .xlsx 显式拒绝（422），不入库、不泄露磁盘文件
 * 6. 旧版二进制 .doc（含伪装成 .docx）、未知二进制 / 含 NUL 字节乱码文件、损坏 .pdf/.xlsx 显式拒绝，严禁乱码入库
 *
 * 运行方式：
 *   ./desktop/bin/node verify-knowledge-office-parse.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { zipSync } from 'fflate'
import xlsxMod from 'xlsx'

const XLSX = xlsxMod.default || xlsxMod

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-kb-office-parse-'))
const projectsDir = path.join(tmpRoot, 'projects')
const stateDir = path.join(tmpRoot, 'state')
const kbDir = path.join(tmpRoot, 'knowledge')
fs.mkdirSync(projectsDir, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.mkdirSync(kbDir, { recursive: true })

process.env.SB_PROJECTS_DIR = projectsDir
process.env.SB_STATE_ROOT = stateDir
process.env.SB_KNOWLEDGE_DATA_DIR = kbDir
process.env.BILLING_DB_PATH = path.join(stateDir, 'billing.sqlite')
process.env.BILLING_ADMIN_EMAIL = 'kb-office-admin@example.com'
delete process.env.ANYTHINGLLM_BASE_URL
delete process.env.ANYTHINGLLM_API_KEY
delete process.env.SB_BILLING_REMOTE_BASE

const { createAppHandler } = await import('./server-build/app.mjs')
const handler = createAppHandler({ root: projectsDir })
const server = http.createServer(handler)

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const base = `http://127.0.0.1:${port}`

let adminCookie = ''

async function reqJson(urlPath, init = {}) {
  const headers = { ...(init.headers || {}) }
  if (adminCookie && !headers.Cookie && !headers.cookie) {
    headers.Cookie = adminCookie
  }
  const res = await fetch(`${base}${urlPath}`, { ...init, headers })
  const data = await res.json()
  return { status: res.status, data, headers: res.headers }
}

async function setupAdminSession() {
  await reqJson('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kb-office-admin@example.com', password: 'AdminPassword123!' }),
  })
  const db = new DatabaseSync(process.env.BILLING_DB_PATH)
  db.prepare("UPDATE users SET role = 'admin', email_verified_at = datetime('now') WHERE email = ?").run(
    'kb-office-admin@example.com',
  )
  db.close()
  const login = await reqJson('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kb-office-admin@example.com', password: 'AdminPassword123!' }),
  })
  assert.equal(login.status, 200)
  adminCookie = String(login.headers.get('set-cookie') || '').split(';')[0]
  assert.ok(adminCookie.startsWith('sb_session='))
}

/** 构造最小有效 PDF（每页可含文本或留空以模拟扫描件/空白页） */
function buildMinimalPdf(pages) {
  const objects = []
  const addObj = (body) => {
    objects.push(body)
    return objects.length
  }
  const catalogId = addObj('')
  const pagesId = addObj('')
  const fontId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  const pageIds = []

  for (const text of pages) {
    const escaped = String(text || '')
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)')
    const stream = escaped ? `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET` : ''
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    )
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    )
    pageIds.push(pageId)
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`

  let out = '%PDF-1.4\n'
  const offsets = [0]
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(out, 'latin1'))
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`
  }
  const xrefPos = Buffer.byteLength(out, 'latin1')
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** 构造最小有效 .docx（OOXML ZIP） */
function buildMinimalDocx(paragraphs) {
  const esc = (s) =>
    String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t>${esc(p)}</w:t></w:r></w:p>`)
    .join('')
  const files = {
    '[Content_Types].xml': Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    ),
    'word/document.xml': Buffer.from(
      '<?xml version="1.0" encoding="UTF-8"?>' +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
    ),
  }
  return Buffer.from(zipSync(files))
}

/** 构造最小有效 .xlsx / .xls（BIFF8） */
function buildWorkbookBuffer(sheets, bookType) {
  const wb = XLSX.utils.book_new()
  for (const [name, rows] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(rows)
    XLSX.utils.book_append_sheet(wb, ws, name)
  }
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType }))
}

let passed = 0
function ok(label) {
  passed += 1
  console.log(`  ✓ ${label}`)
}

try {
  console.log('[verify-knowledge-office-parse] 开始 PDF/Word/Excel 上传解析与全链路回归测试...')
  await setupAdminSession()

  // 1. accepted-types 白名单检查
  const typesRes = await reqJson('/api/knowledge/accepted-types')
  assert.equal(typesRes.status, 200)
  assert.equal(typesRes.data.ok, true)
  for (const ext of ['.pdf', '.docx', '.xlsx', '.xls']) {
    assert.ok(typesRes.data.extensions.includes(ext), `accepted-types 缺少 ${ext}`)
  }
  assert.deepEqual(typesRes.data.types['application/pdf'], ['.pdf'])
  assert.deepEqual(
    typesRes.data.types['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['.docx'],
  )
  assert.deepEqual(
    typesRes.data.types['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['.xlsx'],
  )
  assert.deepEqual(typesRes.data.types['application/vnd.ms-excel'], ['.xls'])
  ok('accepted-types 包含 .pdf / .docx / .xlsx / .xls 及完整 MIME 映射')

  // 创建知识库
  const createRes = await reqJson('/api/knowledge/bases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: '办公文档解析测试库' }),
  })
  assert.equal(createRes.status, 200)
  const kb = createRes.data.base
  assert.ok(kb?.id && kb?.upstreamSlug)

  const upload = (filename, bytes, mime = 'application/octet-stream') =>
    reqJson(
      `/api/knowledge/upload?kbId=${encodeURIComponent(kb.id)}&filename=${encodeURIComponent(filename)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': mime },
        body: bytes,
      },
    )

  // 2. 多页 PDF 上传 -> 预览 -> 检索 -> 在线编辑 -> 实时重建索引
  const pdfBuf = buildMinimalPdf([
    'CyberChangAn EpisodeOne BronzeCompass',
    'TianjiTower QuantumRelay PageTwo',
  ])
  const upPdf = await upload('剧集大纲.pdf', pdfBuf, 'application/pdf')
  assert.equal(upPdf.status, 200, upPdf.data?.message)
  assert.equal(upPdf.data.ok, true)
  assert.equal(upPdf.data.documents.length, 1)
  const pdfLoc = upPdf.data.documents[0].location
  assert.ok(upPdf.data.documents[0].wordCount >= 6)

  const getPdf = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb.upstreamSlug)}/docs/${encodeURIComponent(pdfLoc)}`,
  )
  assert.equal(getPdf.status, 200)
  assert.equal(getPdf.data.ok, true)
  assert.equal(getPdf.data.ext, '.pdf')
  assert.ok(getPdf.data.content.includes('--- 第 1 页 ---'))
  assert.ok(getPdf.data.content.includes('BronzeCompass'))
  assert.ok(getPdf.data.content.includes('--- 第 2 页 ---'))
  assert.ok(getPdf.data.content.includes('QuantumRelay'))

  const readPdfLegacy = await reqJson(
    `/api/knowledge/doc?kbId=${encodeURIComponent(kb.id)}&docName=${encodeURIComponent(pdfLoc)}`,
  )
  assert.equal(readPdfLegacy.status, 200)
  assert.ok(readPdfLegacy.data.text.includes('TianjiTower'))

  const searchPdf = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: 'QuantumRelay' }),
  })
  assert.equal(searchPdf.status, 200)
  assert.ok(searchPdf.data.hits.length >= 1)
  assert.equal(searchPdf.data.hits[0].title, '剧集大纲.pdf')

  // 在线编辑 PDF 提取正文并验证实时索引与原二进制文件不被破坏
  const putPdf = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb.upstreamSlug)}/docs/${encodeURIComponent(pdfLoc)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '修订后PDF正文：青龙脉冲阵已激活 DragonPulseEdited' }),
    },
  )
  assert.equal(putPdf.status, 200)
  assert.equal(putPdf.data.ok, true)
  const diskPdfBytes = fs.readFileSync(path.join(kbDir, 'files', putPdf.data.filename))
  assert.equal(diskPdfBytes.subarray(0, 5).toString('ascii'), '%PDF-', '在线编辑不应破坏磁盘原始 PDF 二进制')
  const searchPdfNew = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: 'DragonPulseEdited' }),
  })
  assert.equal(searchPdfNew.data.hits.length, 1)
  const searchPdfOld = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: 'QuantumRelay' }),
  })
  assert.equal(searchPdfOld.data.hits.length, 0)
  ok('多页 PDF 上传解析、GET 预览、检索、PUT 在线编辑与原文件保护')

  // 3. Word (.docx) 上传 -> 预览 -> 检索 -> 在线编辑
  const docxBuf = buildMinimalDocx([
    '赛博长安分镜设计手册',
    '主角林墨在霓虹朱雀大街触发机关匣，代号 JadeLanternWord。',
  ])
  const upDocx = await upload(
    '分镜设计手册.docx',
    docxBuf,
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  )
  assert.equal(upDocx.status, 200, upDocx.data?.message)
  assert.equal(upDocx.data.ok, true)
  const docxLoc = upDocx.data.documents[0].location

  const getDocx = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb.upstreamSlug)}/docs/${encodeURIComponent(docxLoc)}`,
  )
  assert.equal(getDocx.status, 200)
  assert.equal(getDocx.data.ext, '.docx')
  assert.ok(getDocx.data.content.includes('赛博长安分镜设计手册'))
  assert.ok(getDocx.data.content.includes('JadeLanternWord'))

  const searchDocx = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: '机关匣 JadeLanternWord' }),
  })
  assert.equal(searchDocx.status, 200)
  assert.ok(searchDocx.data.hits.length >= 1)
  assert.equal(searchDocx.data.hits[0].title, '分镜设计手册.docx')

  const putDocx = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb.upstreamSlug)}/docs/${encodeURIComponent(docxLoc)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: '分镜手册修订版：白虎观星台夜间调度 WhiteTigerDocx' }),
    },
  )
  assert.equal(putDocx.status, 200)
  const diskDocxBytes = fs.readFileSync(path.join(kbDir, 'files', putDocx.data.filename))
  assert.equal(diskDocxBytes.subarray(0, 2).toString('ascii'), 'PK', '在线编辑不应破坏磁盘原始 .docx ZIP 二进制')
  const searchDocxEdited = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: 'WhiteTigerDocx' }),
  })
  assert.equal(searchDocxEdited.data.hits.length, 1)
  ok('Word (.docx) 上传解析、GET 预览、检索、PUT 在线编辑与实时索引')

  // 4. Excel (.xlsx & .xls) 多 Sheet 上传 -> 预览 -> 检索
  const xlsxBuf = buildWorkbookBuffer(
    {
      角色档案: [
        ['姓名', '阵营', '核心道具'],
        ['沈渊', '星象局', '赤铜星盘'],
        ['苏璃', '潮汐阁', '流萤玉笛'],
      ],
      场景预算: [
        ['场景名', '时长秒', '备注'],
        ['玄武船坞', 45, 'RainyDockXlsx'],
      ],
    },
    'xlsx',
  )
  const upXlsx = await upload(
    '制作统筹表.xlsx',
    xlsxBuf,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  assert.equal(upXlsx.status, 200, upXlsx.data?.message)
  const xlsxLoc = upXlsx.data.documents[0].location

  const getXlsx = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb.upstreamSlug)}/docs/${encodeURIComponent(xlsxLoc)}`,
  )
  assert.equal(getXlsx.status, 200)
  assert.equal(getXlsx.data.ext, '.xlsx')
  assert.ok(getXlsx.data.content.includes('## Sheet: 角色档案'))
  assert.ok(getXlsx.data.content.includes('流萤玉笛'))
  assert.ok(getXlsx.data.content.includes('## Sheet: 场景预算'))
  assert.ok(getXlsx.data.content.includes('RainyDockXlsx'))

  const searchXlsx = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: '玄武船坞 RainyDockXlsx' }),
  })
  assert.equal(searchXlsx.status, 200)
  assert.ok(searchXlsx.data.hits.length >= 1)
  assert.equal(searchXlsx.data.hits[0].title, '制作统筹表.xlsx')

  // 同时验证 .xls (BIFF8)
  const xlsBuf = buildWorkbookBuffer(
    {
      镜头清单: [
        ['镜号', '景别', '关键词'],
        ['S01', '全景', 'OldExcelBiffToken'],
      ],
    },
    'biff8',
  )
  const upXls = await upload('镜头表.xls', xlsBuf, 'application/vnd.ms-excel')
  assert.equal(upXls.status, 200, upXls.data?.message)
  const xlsLoc = upXls.data.documents[0].location

  const getXls = await reqJson(
    `/api/knowledge/workspaces/${encodeURIComponent(kb.upstreamSlug)}/docs/${encodeURIComponent(xlsLoc)}`,
  )
  assert.equal(getXls.status, 200)
  assert.equal(getXls.data.ext, '.xls')
  assert.ok(getXls.data.content.includes('## Sheet: 镜头清单'))
  assert.ok(getXls.data.content.includes('OldExcelBiffToken'))

  const searchXls = await reqJson('/api/knowledge/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kbId: kb.id, query: 'OldExcelBiffToken' }),
  })
  assert.equal(searchXls.status, 200)
  assert.ok(searchXls.data.hits.length >= 1)
  assert.equal(searchXls.data.hits[0].title, '镜头表.xls')
  ok('Excel (.xlsx & .xls) 多 Sheet 解析、GET 预览与检索')

  // 5. 扫描件 / 空文本 PDF、空 DOCX、空 XLSX 显式拒绝
  const scannedPdfBuf = buildMinimalPdf([''])
  const upScannedPdf = await upload('扫描件.pdf', scannedPdfBuf, 'application/pdf')
  assert.equal(upScannedPdf.status, 422)
  assert.equal(upScannedPdf.data.ok, false)
  assert.equal(upScannedPdf.data.code, 'kb_empty_document')
  assert.match(upScannedPdf.data.message, /扫描件|OCR|文本/)

  const emptyDocxBuf = buildMinimalDocx(['   '])
  const upEmptyDocx = await upload('空白文档.docx', emptyDocxBuf, 'application/octet-stream')
  assert.equal(upEmptyDocx.status, 422)
  assert.equal(upEmptyDocx.data.ok, false)
  assert.equal(upEmptyDocx.data.code, 'kb_empty_document')

  const emptyXlsxBuf = buildWorkbookBuffer({ 空表: [['', ''], ['   ', '']] }, 'xlsx')
  const upEmptyXlsx = await upload('空表.xlsx', emptyXlsxBuf, 'application/octet-stream')
  assert.equal(upEmptyXlsx.status, 422)
  assert.equal(upEmptyXlsx.data.ok, false)
  assert.equal(upEmptyXlsx.data.code, 'kb_empty_document')
  ok('扫描件/空文本 PDF、空 .docx、空 .xlsx 均被 422 明确拒绝且不入库')

  // 6. 旧版二进制 .doc（含伪装成 .docx）、未知二进制/含 NUL 字节乱码、损坏文件均被拒绝
  const fakeOle2Doc = Buffer.concat([
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
    Buffer.alloc(256, 0x00),
  ])

  const upOldDoc = await upload('旧版剧本.doc', fakeOle2Doc, 'application/msword')
  assert.equal(upOldDoc.status, 415)
  assert.equal(upOldDoc.data.ok, false)
  assert.equal(upOldDoc.data.code, 'kb_unsupported_format')
  assert.match(upOldDoc.data.message, /\.docx/)

  const upDisguisedDoc = await upload('伪装旧版.docx', fakeOle2Doc, 'application/octet-stream')
  assert.equal(upDisguisedDoc.status, 415)
  assert.equal(upDisguisedDoc.data.ok, false)
  assert.equal(upDisguisedDoc.data.code, 'kb_unsupported_format')
  assert.match(upDisguisedDoc.data.message, /\.doc.*\.docx/)

  const nulGarbage = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x0d, 0xff, 0xfe, 0x00, 0x01, 0x02, 0x00,
  ])
  const upBinTxt = await upload('乱码文件.txt', nulGarbage, 'text/plain')
  assert.equal(upBinTxt.status, 415)
  assert.equal(upBinTxt.data.ok, false)
  assert.equal(upBinTxt.data.code, 'kb_binary_rejected')
  assert.match(upBinTxt.data.message, /二进制|乱码/)

  const upUnknownBin = await upload('unknown.dat', nulGarbage, 'application/octet-stream')
  assert.equal(upUnknownBin.status, 415)
  assert.equal(upUnknownBin.data.ok, false)

  const upBadPdf = await upload('损坏.pdf', nulGarbage, 'application/pdf')
  assert.equal(upBadPdf.status, 422)
  assert.equal(upBadPdf.data.ok, false)

  const upBadXlsx = await upload('损坏.xlsx', nulGarbage, 'application/octet-stream')
  assert.equal(upBadXlsx.status, 422)
  assert.equal(upBadXlsx.data.ok, false)
  ok('旧版 .doc、伪装 .docx、含 NUL 字节未知二进制、损坏 PDF/XLSX 均明确拒绝')

  // 7. 确认失败上传零残留（文档数 = 4，磁盘文件数 = 4）
  const docsAfter = await reqJson(`/api/knowledge/docs?kbId=${encodeURIComponent(kb.id)}`)
  assert.equal(docsAfter.status, 200)
  assert.equal(docsAfter.data.docCount, 4, `期望恰好 4 篇有效文档，实际 ${docsAfter.data.docCount}`)
  const diskFiles = fs.readdirSync(path.join(kbDir, 'files'))
  assert.equal(diskFiles.length, 4, `失败上传不应残留磁盘文件，实际文件数 ${diskFiles.length}`)
  ok('拒绝上传零入库且零磁盘文件残留 (docCount=4, diskFiles=4)')

  console.log(`[verify-knowledge-office-parse] 全部 ${passed} 项断言通过！`)
} finally {
  server.close()
  fs.rmSync(tmpRoot, { recursive: true, force: true })
}
