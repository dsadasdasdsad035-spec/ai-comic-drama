import { defineConfig, type Plugin } from 'vite'
import fs from 'node:fs'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { applyDefaultProjectsDir } from './server/default-projects-dir.mjs'
import { loadDotEnv } from './server/load-env.mjs'
import { createAppHandler, runServerShutdownTasks, runServerStartupTasks } from './server/app.ts'

/**
 * 接口实现全部在 server/app.ts；独立入口 server/index.mjs 与 dev 共用 createAppHandler。
 */
function appServerPlugin(): Plugin {
  return {
    name: 'storyboard-app-server',
    configureServer(server) {
      // dev 也不经过 docker compose：不加载 .env 时靠 process.env 兜底的配置（DTK / yt-dlp）全空
      loadDotEnv(server.config.root)
      applyDefaultProjectsDir()
      const root = server.config.root
      runServerStartupTasks(root)
      server.httpServer?.on('close', () => {
        runServerShutdownTasks()
      })
      server.middlewares.use(createAppHandler({ root }))
    },
  }
}

/**
 * copyPublicDir 为 false 以避免将运行时媒体目录打包进 dist/，
 * 专家卡通头像属于随包只读前端资产，构建收尾时显式拷贝至 dist/bot-avatars/。
 */
function copyBotAvatarsPlugin(): Plugin {
  return {
    name: 'copy-bot-avatars-to-dist',
    apply: 'build',
    closeBundle() {
      const root = process.cwd()
      const srcDir = path.join(root, 'public', 'bot-avatars')
      const dstDir = path.join(root, 'dist', 'bot-avatars')
      if (!fs.existsSync(srcDir)) return
      fs.rmSync(dstDir, { recursive: true, force: true })
      fs.mkdirSync(dstDir, { recursive: true })
      fs.cpSync(srcDir, dstDir, { recursive: true, force: true })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), appServerPlugin(), copyBotAvatarsPlugin()],
  resolve: {
    alias: { '@': path.resolve(process.cwd(), 'src') },
  },
  server: {
    port: 5273,
    host: '127.0.0.1',
    // ngrok / 反代 / 局域网访问时 Vite 默认按 Host 头拦请求（403 text/plain）。
    // 这里显式放开，否则公网只能通 /api/*，页面和模块全被挡。
    allowedHosts: true,
    watch: {
      // 验收脚本、OpenSpec 产物、渲染作业与项目数据不属于前端模块；
      // 监听它们会在生成/渲染过程中触发整页刷新，把 agent 运行和 Playwright 流程打断。
      ignored: [
        '**/openspec/**',
        '**/verify-*.mjs',
        '**/.blender-jobs/**',
        '**/.scene-drafts/**',
        '**/fixtures/**',
        '**/projects/**',
        '**/public/videos/**',
        '**/public/generated/**',
        '**/public/voices/**',
        '**/public/exports/**',
      ],
    },
  },
  build: {
    // 运行时媒体不再被拷进产物：dist 只放前端代码，媒体由 SB_MEDIA_ROOT 决定。
    // 只读资产（public/presets）由独立入口的静态层兜底。
    copyPublicDir: false,
    modulePreload: {
      // 过滤掉 3D 引擎与按需懒加载重型图表 chunk，避免首屏 HTML/入口提前拉取
      resolveDependencies(_filename, deps) {
        return deps.filter(
          (dep) =>
            !dep.includes('babylon') &&
            !dep.includes('mermaid') &&
            !dep.includes('Material3d'),
        )
      },
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/')
          // 将 Rollup/Vite 共享运行时辅助模块固定在基础 React vendor 中，
          // 避免被 Rollup 提升到 babylon 等按需大 chunk 导致首屏入口反向静态 import babylon
          if (
            normalized.includes('commonjsHelpers') ||
            normalized.includes('vite/preload-helper') ||
            normalized.includes('vite/modulepreload-polyfill')
          ) {
            return 'vendor-react'
          }
          if (normalized.includes('/node_modules/@babylonjs/inspector/')) return 'babylon-inspector'
          if (normalized.includes('/node_modules/@babylonjs/')) return 'babylon'
          if (
            normalized.includes('/node_modules/mermaid/') ||
            normalized.includes('/node_modules/cytoscape/') ||
            normalized.includes('/node_modules/dagre-d3-es/') ||
            normalized.includes('/node_modules/elkjs/')
          ) {
            return 'mermaid'
          }
          if (
            normalized.includes('/node_modules/react/') ||
            normalized.includes('/node_modules/react-dom/') ||
            normalized.includes('/node_modules/scheduler/')
          ) {
            return 'vendor-react'
          }
          if (normalized.includes('/node_modules/@xyflow/')) return 'vendor-react-flow'
          if (
            normalized.includes('/node_modules/konva/') ||
            normalized.includes('/node_modules/react-konva/')
          ) {
            return 'vendor-konva'
          }
          if (
            normalized.includes('/node_modules/react-markdown/') ||
            normalized.includes('/node_modules/remark-') ||
            normalized.includes('/node_modules/rehype-') ||
            normalized.includes('/node_modules/mdast-') ||
            normalized.includes('/node_modules/micromark') ||
            normalized.includes('/node_modules/unist-') ||
            normalized.includes('/node_modules/hast-')
          ) {
            return 'vendor-markdown'
          }
        },
      },
    },
  },
})