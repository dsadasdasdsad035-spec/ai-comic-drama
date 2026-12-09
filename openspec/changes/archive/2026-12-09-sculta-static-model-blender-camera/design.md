# Design

## Context

现有 3D 白模管线由 `blender-render-host`（`server/blender.mjs`、`server/blender-bridge.mjs`）和 `scene-code-runtime` 组成：每条白模通过一次性作业目录把选中的图片/视频关键帧以只读副本注入 `assets/`，再由 Blender 执行 `bpy` 场景代码。仓库同时已内置 `server/m3d-characters.mjs`（Grab3D CC0 人形/动物库）。动机与能力边界见 `proposal.md` 与各 `specs/`。

## Goals / Non-Goals

**Goals:**
- 建立项目级 `kind: "model"` 静态 3D 资产数据模型与落盘约定（`.glb` 存 `projects/<项目>/assets/`）。
- 通过 `server/sculta.mjs` 提供统一编译接口，自动适配本机 `sculta` CLI 与内置 `sculta-3d` WASM 回退。
- 编译后解析 `.glb` JSON chunk 提取 `bbox`、`center`、`parts` 与 `codeHash`，供前端预览与 AI 运镜上下文使用。
- 扩展 `server/blender.mjs` 与 `server/blender-bridge.mjs`，支持 `.glb` 静态模型与 `m3d-characters`/默认占位人形在同一世界坐标系（`1 unit = 1m`、底面 `Z=0`）下只读注入与摆位。
- 将静态模型哈希纳入白模渲染指纹，保持现有下游视频契约完全兼容。

**Non-Goals:**
- 不在 Sculta 中做骨骼动画、蒙皮或相机运镜（全部由 Blender 承担）。
- 不修改现有 Seedance 视频生成、分镜四槽位或纯 `bpy` 白模的既有行为。
- 不在前端引入重型 3D 场景编辑器（前端只提供 `.glb` 旋转/缩放预览与 Sculta 代码编辑）。

## Decisions

### 1. Sculta 双引擎适配器（`server/sculta.mjs`）
- **决策**：优先探测本机 `sculta` CLI（支持设置项覆盖路径，使用 `sculta eval --strict --out <tmp.glb>`）；未检测到或执行环境无二进制时，自动回退至 `sculta-3d` npm 包的 WASM 导出接口。
- **理由**：零配置即可在所有开发/桌面环境开箱运行，同时保留本机 Rust 二进制的高性能与完整水密校验。
- **备选**：仅支持本机 CLI（增加用户安装门槛）；仅支持 WASM（复杂模型编译速度受限）。

### 2. `.glb` 元数据提取不依赖 Blender
- **决策**：在 Node 侧直接解析 `.glb` 二进制头部的 JSON chunk（glTF 2.0 `nodes` / `meshes` / `accessors[POSITION].min/max`），计算世界包围盒 `bbox`、中心点 `center` 与命名部件 `parts`。
- **理由**：毫秒级完成、零 GPU/Blender 进程开销，且不依赖外部解析库即可拿到精确几何尺寸。

### 3. 统一世界坐标系与 Blender 桥接接口
- **决策**：
  - 统一米制单位（`1 unit = 1m`），`Z=0` 为地面基准。
  - `server/blender.mjs` 的 `materializeAssets()` 扩展支持 `kind: "model"` 与 `kind: "character-rig"`，复用 `localFileForRef()` 解析项目资产与 `/cc0-props/characters/...`，只读拷入 `<jobDir>/assets/`。
  - `server/blender-bridge.mjs` 新增：
    - `load_model(key, location=(0,0,0), rotation=(0,0,0), scale=1.0, ground=True)`：调用 `bpy.ops.import_scene.gltf` 导入并包裹为父级 Empty，默认 `ground=True` 自动将底面贴齐 `Z=0`。
    - `place_character(key, location=(0,0,0), rotation_z=0.0, height=1.7)`：当 `key` 指向 `m3d-characters` `.glb` 时导入并按身高归一化贴地；否则生成轻量人形占位体（胶囊+朝向指示）。
- **理由**：把导入与坐标系对齐封装在桥接层，AI 写运镜代码只需关注位置、朝向与相机轨，大幅减少穿模和坐标系错乱。

### 4. 渲染指纹与过期联动
- **决策**：在白模渲染指纹计算中新增 `models: [{ key, codeHash }]` 与 `characters: [{ key, id }]`。重新编译项目级静态模型时，仅更新该资产的 `.glb` 与 `codeHash`，下游镜头在比对指纹时自然判定过期，不触发批量重渲。

### 5. 前端交互式 3D 预览
- **决策**：前端为 `kind: "model"` 资产提供轻量 `.glb` 交互预览组件（优先采用轻量 Web Component 如 `<model-viewer>` 或按需懒加载 Three.js GLTFLoader），支持轨道旋转、缩放与重置视角，并在侧栏展示 `bbox` 与部件列表。

## Risks / Trade-offs

- **[Risk] `sculta-3d` WASM 与本机 CLI 语法或特性存在细微版本差** → Mitigation：在 `server/sculta.mjs` 记录并向 UI 透出实际引擎（`cli` / `wasm`）与版本号，编译失败时原样透出错误信息且保留上一版 `.glb`。
- **[Risk] glTF 坐标系（Y-up）与 Blender（Z-up）转换差异** → Mitigation：Blender 官方 `import_scene.gltf` 默认自动将 glTF Y-up 转为 Blender Z-up；Node 侧提取 `bbox` 时同步做 `(x, -z, y)` 轴映射，确保 AI 看到的 `bbox` 与 Blender 世界坐标完全一致。
- **[Risk] 服务端改动忘记重建 bundle** → Mitigation：任务清单中明确要求改动 `server/` 后执行 `npm run build:server` 并用纯函数/路由脚本验证。
