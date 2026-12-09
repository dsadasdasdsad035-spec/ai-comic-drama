# Proposal

## Why

目前「场景三维」（`Material3dStudio` / `Material3dWorkbench`）只能从已有项目 `.glb` 或内置 CC0/Poly Haven 预设库里挑选模型，无法在三维工作台内直接按自然语言生成自定义静态建筑/道具模型。结合已落地的 Sculta 双引擎编译能力与现有创意会话/模型下拉体系，在「场景三维」中直接接入 Sculta 对话式建模，可以让用户边说边改、自动编译 `.glb` 并即时放入三维场景摆位。

## What Changes

- **场景三维新增「Sculta 生成」入口**：在 `Material3dAddPanel` 新增 `sculta` 来源 Tab，提供模型下拉选择器（复用设置页已配置的文本/代码模型）与多轮对话式建模界面（复用创意会话能力），支持自然语言生成、多轮追问修改及展开手改 Sculta-Pipe 源码。
- **后端 Sculta 对话生成与自愈编译接口**：在 `server/app.ts` 新增 `POST /api/sculta/generate`，自动注入 `sculta-3d` 内置的 `getSpec()` 官方语法规范到系统提示词，调用所选模型生成 Sculta-Pipe 代码并自动编译 `.glb`；若编译报错则将错误信息回喂模型自动修正（最多重试 2 次）。
- **项目资产沉淀与场景即时联动**：编译成功的 `.glb` 落盘到 `projects/<项目>/assets/`，登记为项目资产（保留 `scultaCode`、对话记录与空间元数据 `bbox`/`parts`）并自动通过 `onAddGltf(url)` 放入当前三维场景；支持后续从「项目模型」列表重新打开继续对话修改并原地更新 `.glb`。

## Capabilities

### New Capabilities
<!-- 本次扩展已有 sculta-static-models 能力，不新增独立能力 -->

### Modified Capabilities
- `sculta-static-models`: 新增面向「场景三维」的多轮对话式 Sculta 生成（支持模型下拉选择、`getSpec()` 语法注入与编译失败自动自愈重试）以及与三维工作台场景的即时导入/原地更新联动。

## Impact

- **服务端**：扩展 `server/sculta.mjs`（暴露 `getScultaSpecText()` 与自愈编译辅助），在 `server/app.ts` 新增 `POST /api/sculta/generate`（复用现有 LLM 文本路由）；改动后需执行 `npm run build:server`。
- **前端**：扩展 `src/material3d/Material3dAddPanel.tsx` 与 `src/material3d/Material3dWorkbench.tsx`（新增 `sculta` Tab、模型下拉选择、多轮对话与代码编辑面板、编译后自动 `onAddGltf` 及原地刷新）。
- **向下兼容**：不影响现有 `project` / `characters` / `animals` / `cc0` / `itch` 来源与纯手写 `/api/sculta/compile` 接口。
