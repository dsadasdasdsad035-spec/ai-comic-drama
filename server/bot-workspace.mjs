/**
 * Bot 工作区隔离管理器（P1 工程化）。
 *
 * 为需要写文件的 Bot/Worker 提供物理隔离：
 * - `git_worktree`：代码写任务在 `<状态根>/dsh/worktrees/<jobId>` 创建独立分支与 Git Worktree；
 * - `sandbox_dir`：非 Git 创作任务在 `<状态根>/dsh/sandboxes/<jobId>` 创建独立沙箱目录；
 * - `inherit`：只读调研任务共享当前工作区（零拷贝）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { statePath } from './paths.mjs'

const SAFE_ID_RE = /[^a-zA-Z0-9._-]/g

function sanitizeJobId(jobId) {
  const raw = String(jobId || `ws-${Date.now().toString(36)}`).trim()
  return raw.replace(SAFE_ID_RE, '-').slice(0, 64) || `ws-${Date.now().toString(36)}`
}

function isGitRepo(dir) {
  try {
    const out = execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    })
    return out.trim() === 'true'
  } catch {
    return false
  }
}

/**
 * 创建隔离工作区。
 */
export function createBotWorkspace({
  jobId = '',
  mode = 'sandbox_dir',
  repoDir = process.cwd(),
  baseRef = 'HEAD',
} = {}) {
  const safeId = sanitizeJobId(jobId)
  const resolvedRepo = path.resolve(repoDir || process.cwd())

  if (mode === 'inherit') {
    return {
      ok: true,
      mode: 'inherit',
      jobId: safeId,
      workspacePath: resolvedRepo,
      repoDir: resolvedRepo,
      branchName: '',
    }
  }

  if (mode === 'git_worktree') {
    if (!isGitRepo(resolvedRepo)) {
      throw new Error(`目录不是有效的 Git 仓库，无法创建 git_worktree：${resolvedRepo}`)
    }
    const worktreePath = statePath(process.cwd(), 'dsh', 'worktrees', safeId)
    const branchName = `bot-work/${safeId}`
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true })
    if (fs.existsSync(worktreePath)) {
      fs.rmSync(worktreePath, { recursive: true, force: true })
    }
    execFileSync('git', ['worktree', 'add', '-b', branchName, worktreePath, baseRef], {
      cwd: resolvedRepo,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    })
    return {
      ok: true,
      mode: 'git_worktree',
      jobId: safeId,
      workspacePath: worktreePath,
      repoDir: resolvedRepo,
      branchName,
    }
  }

  // 默认 sandbox_dir（创作类独立沙箱目录）
  const sandboxPath = statePath(process.cwd(), 'dsh', 'sandboxes', safeId)
  fs.mkdirSync(sandboxPath, { recursive: true })
  return {
    ok: true,
    mode: 'sandbox_dir',
    jobId: safeId,
    workspacePath: sandboxPath,
    repoDir: resolvedRepo,
    branchName: '',
  }
}

/**
 * 清理隔离工作区。
 */
export function cleanupBotWorkspace(workspace, { deleteBranch = true } = {}) {
  if (!workspace || typeof workspace !== 'object') {
    return { ok: true, cleaned: false }
  }
  const { mode, workspacePath, repoDir, branchName } = workspace
  if (mode === 'inherit' || !workspacePath) {
    return { ok: true, cleaned: false, mode: mode || 'inherit' }
  }

  if (mode === 'git_worktree') {
    const cwd = repoDir || process.cwd()
    try {
      execFileSync('git', ['worktree', 'remove', '--force', workspacePath], {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      if (fs.existsSync(workspacePath)) {
        fs.rmSync(workspacePath, { recursive: true, force: true })
      }
      try {
        execFileSync('git', ['worktree', 'prune'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch {}
    }
    if (deleteBranch && branchName) {
      try {
        execFileSync('git', ['branch', '-D', branchName], {
          cwd,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch {}
    }
    return { ok: true, cleaned: true, mode: 'git_worktree', workspacePath, branchName }
  }

  if (fs.existsSync(workspacePath)) {
    fs.rmSync(workspacePath, { recursive: true, force: true })
  }
  return { ok: true, cleaned: true, mode: 'sandbox_dir', workspacePath }
}
