/**
 * macOS 开发态修复：Electron 预编译二进制自带的 Info.plist 将
 * CFBundleName / CFBundleDisplayName 写死为 "Electron"，导致本地开发启动时
 * Dock 悬停气泡与顶部菜单栏显示 "Electron" 而非「蓝豆芽」。
 *
 * 本脚本仅在 macOS 下修改 node_modules 中实际使用的 Electron.app/Contents/Info.plist
 *（不污染 Git 仓库），其他平台直接静默跳过。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const BRAND_NAME = '蓝豆芽'

if (process.platform !== 'darwin') {
  process.exit(0)
}

const require = createRequire(import.meta.url)
let electronDir
try {
  electronDir = path.dirname(require.resolve('electron'))
} catch {
  process.exit(0)
}

const plistPath = path.join(electronDir, 'dist', 'Electron.app', 'Contents', 'Info.plist')
if (!fs.existsSync(plistPath)) {
  process.exit(0)
}

const plistBuddy = '/usr/libexec/PlistBuddy'
for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  try {
    const current = execFileSync(plistBuddy, ['-c', `Print :${key}`, plistPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    if (current === BRAND_NAME) continue
    execFileSync(plistBuddy, ['-c', `Set :${key} ${BRAND_NAME}`, plistPath], { stdio: 'ignore' })
  } catch {
    try {
      execFileSync(plistBuddy, ['-c', `Add :${key} string ${BRAND_NAME}`, plistPath], { stdio: 'ignore' })
    } catch {
      // 忽略只读文件系统等异常，不阻断开发启动
    }
  }
}
