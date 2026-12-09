# sculta-static-models Specification

## Purpose

为项目提供可跨镜头复用的 Sculta 静态 3D 模型资产能力，支持双引擎（本机 CLI 与内置 WASM）编译导出 `.glb`、提取统一坐标系下的空间元数据以及交互式 3D 预览。

## Requirements

### Requirement: 项目级 Sculta 静态 3D 模型资产管理
系统 SHALL 支持在项目素材库中创建、编辑、重新编译和删除静态 3D 模型资产（`kind: "model"`）。资产 MUST 保存 Sculta-Pipe 源码与编译产出的 `.glb` 文件，`.glb` 文件 MUST 落盘于 `projects/<项目>/assets/` 并以 `/project-assets/<项目>/<文件名>` 形式访问。

#### Scenario: 创建并编译静态模型资产
- **WHEN** 用户在素材库中新建 Sculta 静态模型并提交合法的 Sculta-Pipe 代码
- **THEN** 系统编译产出 `.glb` 文件并落盘到当前项目的 `assets/` 目录
- **AND** 该资产在项目素材列表中登记为 `kind: "model"`，且包含源码、文件地址与代码哈希

#### Scenario: 编译失败不得覆盖已有有效模型
- **WHEN** 用户修改已有静态模型资产的 Sculta-Pipe 代码但编译失败
- **THEN** 系统返回可读的语法或几何错误信息
- **AND** 保留上一版已落盘的 `.glb` 文件与元数据，不产生半成品文件

### Requirement: Sculta 双引擎编译与自动回退
系统 SHALL 同时支持本机 `sculta` CLI 与内置 WASM 运行时两种编译方式。系统 MUST 优先使用已检测到的本机 `sculta` CLI（或设置中指定的路径），未检测到本机 CLI 时 MUST 自动回退至内置 WASM 运行时，并向界面返回实际使用的引擎类型。

#### Scenario: 本机已安装 sculta CLI
- **WHEN** 本机存在可用的 `sculta` 可执行文件且用户触发模型编译
- **THEN** 系统通过本机 CLI 执行编译并导出 `.glb`
- **AND** 返回元数据中标明编译引擎为 `cli`

#### Scenario: 本机未安装 sculta CLI 时自动回退
- **WHEN** 本机未安装 `sculta` CLI 且用户触发模型编译
- **THEN** 系统自动使用内置 WASM 运行时完成编译并导出 `.glb`
- **AND** 返回元数据中标明编译引擎为 `wasm`，不阻塞用户创建模型

### Requirement: 统一坐标系与空间元数据提取
系统 SHALL 在编译产出 `.glb` 后提取模型的空间元数据，至少包含整体包围盒 `bbox`、中心点 `center`、命名部件列表 `parts` 与源码哈希 `codeHash`。模型元数据 MUST 采用统一世界坐标系约定（`1 unit = 1m`，底面贴齐 `Z=0`）。

#### Scenario: 编译后产出完整空间元数据
- **WHEN** Sculta 成功导出包含多个命名部件的 `.glb` 模型
- **THEN** 系统解析并保存该模型的 `bbox`、`center`、`parts` 与 `codeHash`
- **AND** 下游 Blender 运镜代码生成与预览组件可直接读取该元数据

### Requirement: 静态模型交互式 3D 预览
系统 SHALL 在素材库与模型编辑界面中为 `kind: "model"` 资产提供交互式 3D 预览，允许用户旋转和缩放查看 `.glb` 几何体，无需启动 Blender 渲染作业。

#### Scenario: 用户在素材库中预览静态模型
- **WHEN** 用户选中一个已编译的静态模型资产
- **THEN** 界面直接加载该资产的 `.glb` 文件并展示可旋转、可缩放的 3D 视图
- **AND** 不触发任何本机 Blender 进程
