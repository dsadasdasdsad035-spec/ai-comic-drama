# Tasks

## 1. 服务端 Sculta 语法注入与对话自愈生成接口

- [x] 1.1 在 `server/sculta.mjs` 新增 `getScultaSpecText()`（读取并缓存 `sculta-3d` 的 `getSpec()` 语法手册，安全截断）与 `extractScultaCodeBlock(text)`（提取 ```sculta 代码块与说明文案），在 `verify-sculta-compile.mjs` 中补充单元测试断言。
- [x] 1.2 在 `server/app.ts` 新增 `POST /api/sculta/generate` 接口：接收 `{ projectName, modelKey, messages, currentCode, assetId, name }`，复用现有文本模型路由调用所选模型，自动注入 Sculta 语法规范，执行 `compileScultaModel` 并在编译失败时回喂错误信息自动修正（最多重试 2 次），失败不覆写已有 `.glb`；执行 `npm run build:server` 并用 stub LLM 路由测试验证成功、自愈重试与失败保留旧模型。

## 2. 场景三维「Sculta 生成」Tab 与模型下拉/多轮对话 UI

- [x] 2.1 在 `src/material3d/Material3dAddPanel.tsx` 新增 `PropSource: 'sculta'` 来源 Tab 与 `Material3dScultaPanel.tsx` 组件：提供设置页文本/代码模型下拉选择器、多轮对话输入框与历史记录展示、可展开手改的 Sculta-Pipe 源码区及手动重编按钮；验证切换模型、多轮对话与手改重编状态流转。
- [x] 2.2 在 `src/material3d/Material3dStudio.tsx` 与 `src/material3d/Material3dWorkbench.tsx` 接入 Sculta 产物联动：编译成功后将模型登记/更新到 `project.assets`（`kind: "model"`，含 `scultaCode` 与 `meta`）并自动调用 `onAddGltf(url)` 放入当前场景；支持从「项目模型」列表重新编辑已有 Sculta 模型并在重编后带 `?v=<codeHash>` 原地刷新场景节点。
- [x] 2.3 执行 `tsc --noEmit && vite build && npm run build:server` 与 `node verify-sculta-compile.mjs`，验证前后端零类型/打包错误且核心编译与语法提取断言全部通过。
