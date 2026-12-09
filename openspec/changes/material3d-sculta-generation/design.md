# Design

## Context

`server/sculta.mjs` 与 `POST /api/sculta/compile` 已实现 Sculta 双引擎（本机 CLI + 内置 `sculta-3d` WASM）编译与 `.glb` 空间元数据提取；前端「场景三维」（`src/material3d/Material3dAddPanel.tsx` / `Material3dWorkbench.tsx`）已支持 `onAddGltf(url)` 加载项目内 `.glb` 资产。本次变更将 Sculta 对话式生成直接接入「场景三维」，并复用项目现有的模型下拉选择与创意会话多轮对话能力。

## Goals / Non-Goals

**Goals:**
- 在 `server/sculta.mjs` 封装 `getScultaSpecText()`（从 `sculta-3d` 的 `getSpec()` 提取紧凑语法手册）与 `extractScultaCodeBlock()`，供 LLM 提示词注入与代码提取。
- 在 `server/app.ts` 新增 `POST /api/sculta/generate`，复用现有文本模型路由（支持前端传入 `modelKey`），执行「生成 → 编译 → 失败回喂自愈（最多 2 次）→ 原子落盘 `.glb`」闭环。
- 在 `Material3dAddPanel` 新增 `PropSource: 'sculta'` Tab，内嵌模型下拉选择器、多轮对话面板与可展开的源码编辑器；编译成功后登记项目资产并自动调用 `onAddGltf(url)` 放入场景，二次重编时带 cache-bust 刷新场景节点。

**Non-Goals:**
- 不改动现有 `project` / `characters` / `animals` / `cc0` / `itch` 来源的行为。
- 不在 Sculta 生成器中引入独立的计费或模型配置表（完全复用现有设置页模型目录）。

## Decisions

### 1. 语法规范注入与自愈循环放在服务端（`POST /api/sculta/generate`）
- **决策**：由服务端统一读取 `sculta-3d` 的 `getSpec()` 拼装系统提示词，并在单次请求内完成「LLM 生成 → `compileScultaModel` → 报错回喂重试（最多 2 次）」。
- **理由**：避免前端多轮往返延迟与状态不一致，且保证每次落盘 `.glb` 都经过原子编译校验，失败绝不覆写旧文件。
- **备选**：前端自己调通用聊天接口再调 `/api/sculta/compile`（自愈重试逻辑分散且无法保证原子性）。

### 2. 模型下拉选择与多轮上下文复用现有体系
- **决策**：前端模型下拉直接读取 `settings` 中已配置的文本/代码模型列表（默认选中已配置的 3D 代码或创意文本模型，允许随时切换）；对话消息沿用 `{ role: 'user' | 'assistant', content: string }[]` 结构，每轮附带当前 `currentCode` 与 `assetId`，实现连续追问修改。

### 3. 场景三维原地刷新机制
- **决策**：新生成模型编译成功后，先通过 `patchProject` 登记/更新 `project.assets` 中的 `kind: 'model'` 条目（附带 `scultaCode` 与 `meta`），再调用 `onAddGltf(url)` 加入当前场景；若为已有 `assetId` 重编，则通知 `Material3dWorkbench` 对引用该 URL 的场景节点触发重载（带 `?v=<codeHash>` 避免 BabylonJS 缓存旧几何）。

## Risks / Trade-offs

- **[Risk] `getSpec()` 原文过长占用上下文 token** → Mitigation：在 `getScultaSpecText()` 中按核心建模原语与布尔/变换语法做安全截断（上限 ~6000 字符）并内存缓存。
- **[Risk] 模型输出夹杂自然语言解释导致编译失败** → Mitigation：要求模型用 ```sculta 代码块包裹源码，`extractScultaCodeBlock()` 优先提取代码块并保留解释文案作为助手回复展示。
