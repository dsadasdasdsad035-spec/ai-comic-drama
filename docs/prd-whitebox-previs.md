# 分镜白模动作预演模式设计方案（PRD）

- **文档版本**：v1.0
- **负责人**：a 产品
- **更新日期**：2026-12-28
- **关联技能**：`expert-blender`、`scenario-blender-blockout`、`scenario-blender-previs-storyboard`、`whitebox-to-video-pipeline`
- **目标仓库**：`ai-comic-drama`

---

## 1. 背景与核心价值

### 1.1 业务痛点
目前画布分镜卡片已包含完整的**画面描述、动作表演、景别、运镜与时长**，但直接调用视频大模型出片存在“盲盒抽卡”成本高、复杂走位和运镜难以一次到位的问题。

### 1.2 核心价值
复用平台已内置的 **Blender 4.5 无头渲染管线** 与 **画布参考视频（`reference_video`）能力**，新增 **「分镜白模动作预演模式（Whitebox Previs）」**：
- **先看动态预演，再花积分出片**：将分镜文字自动转成 3D 灰模人物动作 + 摄像机运镜 MP4，导演先确认构图、站位、动作幅度与运镜节奏；
- **参数微调 0 积分重渲**：调整站位、动作或运镜参数后重新渲染白模完全走本地/服务端 Blender，不消耗视频模型积分；
- **一键转参考视频**：满意后一键绑定为该分镜的 `reference_video`，让正式视频模型 1:1 继承白模动作与运镜，大幅降低返工率。

---

## 2. 核心 3 步闭环流程

1. **① 分镜语义转 Previs 脚本（结构化 JSON）**
   - 读取当前分镜卡片的 `prompt`（画面描述）、`action`（动作表演）、`shotSize`（景别）、`cameraMove`（运镜）、`seconds`（时长）及项目画幅（`16:9 / 9:16`）；
   - 由文本模型（或规则模板兜底）将其翻译为标准 **Previs JSON**（场景空间、人物起止站位与关键帧动作、摄像机运动轨迹），并持久化保存在分镜节点上供随时微调。
2. **② Blender 4.5 无头极速渲染**
   - 后端调用 Blender 4.5 预演脚本：自动搭建简化空间参照物（地面网格/长廊/室内/天台白模）+ 高辨识度比例人偶 + 三点轮廓光（确保视频模型能清晰识别动作剪影）；
   - 渲染输出标准 **`1280×720`（或 `720×1280`）、`24fps`、`H.264 yuv420p`** 白模动作预演 MP4，落盘至项目媒体目录。
3. **③ 画布预览与一键绑定 `reference_video`**
   - 分镜检查器（`Inspector`）内嵌播放白模预演视频；
   - 支持直接修改 Previs 参数（如把“推镜”改成“30° 环绕”，把“行走”改成“转身抬手”）点击 **「0 积分重渲」**；
   - 满意后点击 **「一键设为参考视频」**，自动挂载至该分镜的 `reference_video` 槽位，直接进入正式视频生成。

---

## 3. 标准化 Previs JSON 结构定义

```json
{
  "version": "1.0",
  "aspect": "16:9",
  "duration": 5,
  "fps": 24,
  "scene": {
    "preset": "corridor",
    "props": ["counter", "doorway"]
  },
  "characters": [
    {
      "id": "char_1",
      "name": "林小橘",
      "startPos": [0, 0, 0],
      "endPos": [0, 1.2, 0],
      "startYawDeg": 180,
      "endYawDeg": 0,
      "actions": [
        { "t": 0.0, "pose": "stand_back" },
        { "t": 1.8, "pose": "turn_around" },
        { "t": 3.5, "pose": "raise_right_hand" }
      ]
    }
  ],
  "camera": {
    "shotSize": "medium_shot",
    "moveType": "dolly_orbit",
    "focalLengthMm": 35,
    "startPos": [0, -4.2, 1.5],
    "endPos": [1.4, -2.4, 1.55],
    "lookAt": [0, 0.4, 1.35]
  }
}
```

- **内置标准动作库（P0 首期覆盖高频动作）**：`stand_idle`（站立）、`walk_forward`（前行）、`run_sprint`（奔跑）、`turn_around`（转身）、`raise_right_hand`（抬手展示/指向）、`sit_talk`（坐姿交谈）、`confront`（双人对峙）。
- **内置标准运镜库**：`static`（固定）、`dolly_in`（推镜）、`dolly_out`（拉镜）、`pan_left / pan_right`（摇镜）、`track_side`（横向跟拍）、`dolly_orbit`（推进环绕）。

---

## 4. 前端交互设计（P0 + P1）

### 4.1 P0：单镜白模预演（分镜检查器 `Inspector` 内嵌）
- 在分镜右侧检查器的视频生成区块上方，新增 **「白模预演（Previs）」** 折叠卡片：
  - **未生成态**：显示 **「生成白模预演」** 按钮（标注 `Blender 3D · 预演重渲 0 积分`）；
  - **已生成态**：
    - 内嵌 MP4 播放器（支持循环播放）；
    - 轻量参数微调条：下拉快速切换 **场景模板**、**人物动作**、**运镜方式** 与 **时长**，点击 **「0 积分重渲」** 立即刷新；
    - 醒目主按钮：**「一键设为参考视频（reference_video）」**（绑定成功后展示绿色已挂载徽标）。

### 4.2 P1：整集连续白模预演（Animatic 动态分镜片）
- 在分镜画布顶栏新增 **「整集白模预演」** 按钮：
  - 一键批量渲染当前分集尚未生成白模的分镜，并用 `ffmpeg` 自动按顺序拼接成完整的 **整集白模 Animatic 预演片**（可选叠加已生成的台词配音轨与字幕），让导演在花大额视频积分前先审完一整集的节奏与运镜衔接。

---

## 5. 后端 API 契约

| 接口 | 方法 | 核心职责与入参/出参 |
| :--- | :---: | :--- |
| `/api/projects/:id/shots/:shotId/whitebox-previs` | `POST` | **首次生成（语义解析 + Blender 渲染）**：读取分镜文本生成 `previsJson`（支持前端直接透传覆盖），调用 Blender 渲染 MP4 落盘并返回 `{ previsJson, videoUrl, duration, width, height }` |
| `/api/projects/:id/shots/:shotId/whitebox-previs/rerender` | `POST` | **0 积分参数微调重渲**：直接接收前端修改后的 `previsJson`，跳过 LLM 仅重新调用 Blender 渲染并覆盖/新增预演视频 |
| `/api/projects/:id/episodes/:ep/whitebox-animatic` | `POST` | **（P1）整集白模 Animatic 拼接**：批量补齐缺失单镜白模并用 `ffmpeg` 拼接整集连续预演 MP4 |

---

## 6. 分阶段实施排期与验收标准

### 阶段划分
- **P0（单镜白模预演闭环）**：
  1. 后端实现分镜语义转 Previs JSON + Blender 4.5 参数化人偶/运镜渲染脚本 + 2 个单镜接口；
  2. 前端分镜检查器新增「白模预演」卡片、参数微调与「一键设为 `reference_video`」联动。
- **P1（整集 Animatic 预演）**：
  1. 整集批量白模渲染与 `ffmpeg` 音画拼接预览。

### 验收标准（Acceptance Criteria）
- [ ] **单镜一键预演**：在画布任意分镜点击「生成白模预演」，无需手写代码即可在数秒内产出 `720p / 24fps / h264` 可播白模 MP4。
- [ ] **0 积分参数微调重渲**：修改运镜（如推镜 → 环绕）或人物动作后点击「重渲」，产出新白模视频且不触发视频模型扣费。
- [ ] **参考视频无缝衔接**：点击「一键设为参考视频」后，该白模 MP4 正确挂载至分镜 `reference_video` 槽位，可直接触发正式图生/参考生视频出片。
- [ ] **健康度**：全程 `0` PageError / `0` Console Error，复用全站 ChatGPT Dark / Light 语义 Token。
