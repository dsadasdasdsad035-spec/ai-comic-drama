# Tasks

## 1. Sculta 双引擎编译与空间元数据提取

- [x] 1.1 安装 `sculta-3d` 依赖并在 `server/sculta.mjs` 实现本机 `sculta` CLI 探测（支持设置项路径覆盖）与内置 WASM 回退编译，输出 `.glb` 字节与引擎标识（`cli` / `wasm`）；用 `node verify-sculta-compile.mjs` 验证双路径编译、语法错误不覆写旧产物及超时处理。
- [x] 1.2 在 `server/sculta.mjs` 实现 glTF 2.0 `.glb` JSON chunk 解析器，按 Blender Z-up 轴映射提取 `bbox`、`center`、`parts` 与 `codeHash`；在 `verify-sculta-compile.mjs` 中补充多部件 `.glb` 的包围盒与坐标映射断言。
- [x] 1.3 在 `server/app.ts` 暴露 Sculta 引擎状态检测与项目级静态模型编译/保存接口（落盘 `projects/<项目>/assets/<id>.glb` 并登记 `kind: "model"`），执行 `npm run build:server` 并通过路由脚本验证创建、重编与失败保留旧 `.glb` 行为。

## 2. Blender 静态模型与角色占位只读注入及桥接

- [x] 2.1 扩展 `server/blender.mjs` 的 `materializeAssets()`，支持 `kind: "model"`（项目资产 `.glb`）与 `kind: "character-rig"`（`m3d-characters` CC0 人形库或默认占位配置）的只读副本注入及缺失前置报错；编写 `verify-blender-model-assets.mjs` 验证只读拷贝、缺失报错与临时目录清理。
- [x] 2.2 扩展 `server/blender-bridge.mjs`，新增 `load_model(key, location, rotation, scale, ground=True)` 与 `place_character(key, location, rotation_z, height=1.7)` 桥接函数（统一 `1 unit = 1m`、`Z=0` 贴地），并通过试运行验证静态 `.glb` 与角色占位同台渲染不穿模。

## 3. 运镜代码生成上下文与渲染指纹联动

- [x] 3.1 扩展白模代码生成与聊天改写上下文（`server/whitebox.mjs` / `server/scene-draft.mjs`），在镜头选中静态模型与角色占位时注入模型稳定键、`bbox`、`center`、`parts` 与角色清单，引导 AI 复用桥接接口专注写摆位、灯光与运镜；用纯函数断言验证提示词拼装结果。
- [x] 3.2 将所选静态模型的 `codeHash` 与角色占位配置纳入白模渲染指纹计算，编写单元测试验证重新编译项目级静态模型后，引用该模型的镜头自动标为过期、未引用镜头不受影响。

## 4. 前端素材库 Sculta 编辑、3D 预览与镜头联动

- [x] 4.1 在前端类型与素材库中新增 `kind: "model"` 静态 3D 模型资产支持，提供 Sculta-Pipe 代码编辑/AI 生成与重编入口，展示当前编译引擎（`cli` / `wasm`）、`bbox` 与部件列表；验证创建、编辑与编译报错保留旧模型流程。
- [x] 4.2 实现轻量交互式 `.glb` 3D 预览组件（支持鼠标旋转、缩放与重置视角，不触发 Blender 进程），集成到素材库详情与模型编辑器中并验证渲染与交互正常。
- [x] 4.3 在 3D 白模编辑器中支持勾选项目级静态模型资产与角色占位体（`m3d-characters` 或默认占位），并在引用模型变更后展示视频过期状态；执行 `npm run build:server` 与前端构建验证整体无类型/打包错误。
