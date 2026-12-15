/**
 * 主应用自定义 MCP Client Hub。
 *
 * 负责托管用户配置的 MCP Server（stdio / sse / streamable-http），
 * 提供统一的工具发现、调用、连通性测试与超时/进程隔离。
 * 按 Bot 的 mcpServerIds 白名单在执行前强制校验，无需重启 dsh。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { statePath } from './paths.mjs'

const SERVER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/
const DEFAULT_TIMEOUT_MS = 15_000

function serversFile() {
  return statePath(process.cwd(), 'dsh', 'mcp-servers.json')
}

export function safeMcpServerId(id) {
  const v = String(id || '').trim()
  if (!SERVER_ID_RE.test(v)) throw new Error(`MCP Server id 不合法：${v || '(空)'}`)
  return v
}

function normalizeServer(row) {
  const id = safeMcpServerId(row?.id)
  const transport = ['stdio', 'sse', 'streamable-http'].includes(row?.transport)
    ? row.transport
    : row?.url
      ? 'streamable-http'
      : 'stdio'
  return {
    id,
    name: String(row?.name || id).slice(0, 120),
    description: String(row?.description || '').slice(0, 400),
    transport,
    enabled: row?.enabled !== false,
    ...(transport === 'stdio'
      ? {
          command: String(row?.command || '').trim(),
          args: Array.isArray(row?.args) ? row.args.map(String) : [],
          env: row?.env && typeof row.env === 'object' ? { ...row.env } : {},
        }
      : {
          url: String(row?.url || '').trim(),
          headers: row?.headers && typeof row.headers === 'object' ? { ...row.headers } : {},
        }),
  }
}

export function listMcpServers() {
  try {
    const raw = fs.readFileSync(serversFile(), 'utf8')
    const arr = JSON.parse(raw)
    return Array.isArray(arr) ? arr.map(normalizeServer) : []
  } catch {
    return []
  }
}

export function saveMcpServers(servers) {
  if (!Array.isArray(servers)) throw new Error('servers 须为数组')
  const normalized = servers.map(normalizeServer)
  const file = serversFile()
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8')
  return normalized
}

export function upsertMcpServer(server) {
  const next = normalizeServer(server)
  const list = listMcpServers().filter((s) => s.id !== next.id)
  list.push(next)
  return saveMcpServers(list)
}

export function deleteMcpServer(id) {
  const safe = safeMcpServerId(id)
  const list = listMcpServers().filter((s) => s.id !== safe)
  return saveMcpServers(list)
}

async function rpcHttp(server, method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (!server.url) throw new Error(`MCP Server「${server.id}」缺少 url`)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(server.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(server.headers || {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params: params || {} }),
      signal: controller.signal,
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    const payload = await res.json()
    if (payload?.error) {
      throw new Error(payload.error.message || JSON.stringify(payload.error))
    }
    return payload?.result
  } finally {
    clearTimeout(timer)
  }
}

function rpcStdio(server, method, params, timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (!server.command) return Promise.reject(new Error(`MCP Server「${server.id}」缺少 command`))
  return new Promise((resolve, reject) => {
    const child = spawn(server.command, server.args || [], {
      env: { ...process.env, ...(server.env || {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let buf = ''
    let settled = false
    const done = (err, val) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try {
        child.kill('SIGTERM')
      } catch {}
      if (err) reject(err)
      else resolve(val)
    }
    const timer = setTimeout(() => done(new Error(`MCP Server「${server.id}」调用超时（${timeoutMs}ms）`)), timeoutMs)
    child.on('error', (e) => done(new Error(`启动 MCP 进程失败：${e.message}`)))
    child.on('exit', (code) => {
      if (!settled) done(new Error(`MCP 进程提前退出（code=${code}）`))
    })
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        try {
          const msg = JSON.parse(trimmed)
          if (msg.id === 2) {
            if (msg.error) done(new Error(msg.error.message || JSON.stringify(msg.error)))
            else done(null, msg.result)
          }
        } catch {}
      }
    })
    const initReq = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ai-comic-drama', version: '1.0' } },
    })
    const callReq = JSON.stringify({ jsonrpc: '2.0', id: 2, method, params: params || {} })
    child.stdin.write(`${initReq}\n${callReq}\n`)
  })
}

async function sendRpc(server, method, params, timeoutMs) {
  if (server.transport === 'stdio') return rpcStdio(server, method, params, timeoutMs)
  return rpcHttp(server, method, params, timeoutMs)
}

export async function testMcpServer(idOrConfig, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const server =
    typeof idOrConfig === 'string'
      ? listMcpServers().find((s) => s.id === idOrConfig)
      : normalizeServer(idOrConfig)
  if (!server) return { ok: false, error: `MCP Server 不存在：${idOrConfig}` }
  try {
    const res = await sendRpc(server, 'tools/list', {}, timeoutMs)
    const tools = Array.isArray(res?.tools) ? res.tools : []
    return {
      ok: true,
      serverId: server.id,
      tools: tools.map((t) => ({
        name: String(t.name || ''),
        qualifiedName: `mcp:${server.id}:${String(t.name || '')}`,
        description: String(t.description || ''),
        inputSchema: t.inputSchema || {},
      })),
    }
  } catch (e) {
    return { ok: false, serverId: server.id, error: e?.message || String(e), retryable: true }
  }
}

export async function listMcpToolsForBot(allowedServerIds, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const allow = Array.isArray(allowedServerIds) ? new Set(allowedServerIds.map(String)) : null
  const servers = listMcpServers().filter((s) => s.enabled && (!allow || allow.has(s.id)))
  const tools = []
  const errors = []
  await Promise.all(
    servers.map(async (srv) => {
      const res = await testMcpServer(srv, { timeoutMs })
      if (res.ok) tools.push(...res.tools)
      else errors.push({ serverId: srv.id, error: res.error })
    }),
  )
  return { ok: true, tools, errors }
}

export async function callMcpTool({ serverId, toolName, args = {}, allowedServerIds = null, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const sid = String(serverId || '').trim()
  const tname = String(toolName || '').trim()
  if (!sid || !tname) return { ok: false, error: '缺少 serverId 或 toolName' }
  if (Array.isArray(allowedServerIds) && !allowedServerIds.includes(sid)) {
    return { ok: false, error: `当前 Bot 未授权访问 MCP 服务「${sid}」` }
  }
  const server = listMcpServers().find((s) => s.id === sid && s.enabled)
  if (!server) return { ok: false, error: `MCP 服务「${sid}」未配置或已停用` }
  try {
    const result = await sendRpc(server, 'tools/call', { name: tname, arguments: args || {} }, timeoutMs)
    return { ok: true, serverId: sid, toolName: tname, result }
  } catch (e) {
    return {
      ok: false,
      serverId: sid,
      toolName: tname,
      error: `MCP 工具「mcp:${sid}:${tname}」调用失败：${e?.message || String(e)}`,
      retryable: true,
    }
  }
}
