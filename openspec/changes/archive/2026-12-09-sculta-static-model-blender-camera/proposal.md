# Proposal

## Why

当前 3D 白模管线要求代码模型在单段 `bpy` Python 脚本中同时完成场景几何建模、角色摆位、灯光与相机运镜，导致建模代码冗长脆弱、同一场景无法在多镜头间复用、每次调运镜都要重复生成几何。引入 **Sculta**（纯 Rust / WASM 声明式 3D 建模引擎）建立项目级静态 `.glb` 模型资产，再由 **Blender** 专注负责角色占位摆位与相机运镜渲染，可显著降低 AI 建模出错率、实现跨镜头场景复用，并无缝复用现有帧精确渲染与视频参考下游链路。

## What Changes

- **新增项目级 Sculta 静态 3D 模型资产**：在项目素材库中支持创建、编辑和保存 `kind: "model"` 的静态 3D 资产（保存 Sculta-Pipe 源码与编译产出的 `.glb` 文件，落盘于 `projects/<项目>/assets/`）。
- **双引擎 Sculta 编译服务**：服务端新增 `sculta` 编译入口，优先调用本机 `sculta` CLI（支持 `--strict` 水密校验），未安装时自动回退至内置 `sculta-3d` WASM 运行时，实现零配置开箱即用。
- **几何元数据提取与交互式 3D 预览**：编译 `.glb` 时自动提取统一坐标系（`1 unit = 1m`、底面贴齐 `Z=0`、水平居中）下的包围盒 `bbox`、中心点、命名部件列表与 `codeHash`；前端提供轻量交互式 `.glb` 3D 预览（支持旋转缩放）。
- **Blender 舞台调度与角色占位联动**：扩展 `blender-render-host` 的只读素材注入与桥接辅助函数，支持将静态模型 `.glb` 与现有 `m3d-characters` CC0 人形库（或默认身高占位体）共同导入同一世界坐标系，由 Blender 侧代码专注处理角色站位/走位、灯光与相机运镜。
- **下游上下文与指纹过期联动**：AI 生成 Blender 运镜代码时注入所选静态模型的 `bbox`/部件清单与角色占位清单；静态模型 `.glb` 哈希纳入镜头白模渲染指纹，模型更新后依赖它的镜头视频自动标为过期。

## Capabilities

### New Capabilities
- `sculta-static-models`: 项目级 Sculta 静态 3D 模型资产的创建、双引擎（CLI + WASM）编译导出 `.glb`、空间元数据提取与交互式 3D 预览。

### Modified Capabilities
- `blender-render-host`: 扩展作业只读素材注入与桥接协议，支持 `.glb` 静态模型资产与角色占位模型在统一坐标系下的只读导入。
- `scene-code-runtime`: 扩展渲染指纹与代码生成上下文，纳入静态模型资产哈希、几何空间元数据及角色占位联动信息。

## Impact

- **服务端**：新增 `server/sculta.mjs`（CLI + WASM 双引擎适配与 `.glb` 元数据提取）；扩展 `server/blender.mjs`（`materializeAssets` 支持 `model` 与角色占位资产）、`server/blender-bridge.mjs`（提供 `load_model` / `place_character` 等桥接函数）、`server/app.ts`（Sculta 编译与状态路由）；改动后需执行 `npm run build:server`。
- **前端**：扩展素材库与 3D 白模编辑器（Sculta 代码编辑/AI 生成入口、交互式 `.glb` 预览组件、镜头选中静态模型与角色占位联动 UI）。
- **依赖**：引入 `sculta-3d` npm 包作为内置 WASM 回退运行时；可选支持本机 `sculta` CLI 可执行文件。
- **向下兼容**：不破坏现有纯 `bpy` 白模脚本、图片/视频参考素材及下游视频生成契约。
