/**
 * 把仓库根目录的 `.env` 读进 `process.env`。
 *
 * 为什么需要它：`.env` 原本只被 docker compose 读取（compose 自己会解析它），
 * 桌面端与 `npm run dev` 从来没有加载过——渠道 Key 之所以还能用，是因为
 * `app.ts` 里的 `readEnvKey()` 会单独去读这个文件。但创意摄取（DTK / yt-dlp）
 * 走的是 `applyCreativeEnvDefaults(..., process.env)`，进程环境里没有 `DTK_*`，
 * 于是设置页明明写着"已启用"、运行时却报"没有可用的解析器"。
 *
 * 语义与 compose 一致：文件里的值**不覆盖**已存在的环境变量（显式
 * `DTK_API_KEY=… ./app` 仍然优先）。文件不存在时静默返回 false。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * 按优先级将 `.env` 读入 `process.env`（不覆盖已存在的环境变量）：
 * 1. `~/.canghe-skills/.env`
 * 2. `<root>/.canghe-skills/.env`
 * 3. `<root>/.env`
 *
 * 设置 `SB_IGNORE_DOTENV=1` 时跳过加载（测试隔离用）。
 * @param {string} root 仓库根目录
 * @returns {boolean} 是否至少读到了一个文件
 */
export function loadDotEnv(root) {
  if (process.env.SB_IGNORE_DOTENV === '1') return false
  // node:loadEnvFile 从 20.12 起可用；随包 Node 与 Electron 自带 Node 都满足
  if (typeof process.loadEnvFile !== 'function') return false
  const candidates = [
    path.join(os.homedir(), '.canghe-skills', '.env'),
    path.join(root, '.canghe-skills', '.env'),
    path.join(root, '.env'),
  ]
  let loadedAny = false
  for (const file of candidates) {
    try {
      if (!fs.existsSync(file)) continue
      process.loadEnvFile(file)
      loadedAny = true
    } catch {
      // 语法错误、无读权限等都不该拦住服务启动：其余功能不依赖它
    }
  }
  return loadedAny
}
