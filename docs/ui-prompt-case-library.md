# 提示词案例库（Prompt Case Library）UI/UX 设计规范（v2.0 高级电影感暗黑画廊）

- **文档版本**：v2.0（对标 Higgsfield / Sora Explore / Midjourney Showcase 顶级电影感暗黑画廊）
- **负责人**：a 美工
- **更新日期**：2026-12-30
- **关联 PRD**：[prd-prompt-case-library.md](file:///Users/mjy/ai-comic-drama/docs/prd-prompt-case-library.md)
- **v2.0 高保真效果图**：[ui-prompt-case-library-v2-mockup.png](file:///Users/mjy/ai-comic-drama/docs/ui-prompt-case-library-v2-mockup.png)
- **目标范围**：升级 `SamplesGalleryPanel.tsx`（及 `#/cases` 独立路由）与对应 CSS，**100% 保留 PRD 全部能力、零删减**，严格复用平台 ChatGPT Dark / Light 语义 Token。

---

## 1. v2.0 审美升级核心（从“后台卡片”到“电影画廊”）

| 维度 | v1.0 传统样式（已废弃） | v2.0 高级电影感暗黑画廊（当前标准） |
| :--- | :--- | :--- |
| **作品画廊卡片** | 灰框卡片 + 底部厚重信息条 + 杂乱标签 | **无边框全画幅大圆角电影卡（`14px`）**：画面占 100% 面积，默认极静谧，仅底部柔和暗色渐变 + 精致细字标题；悬停微光放大（`scale(1.02)`）并静音播放 |
| **顶部导航与筛选** | 笨重分段框 + 密集边框胶囊 + 显眼后台按钮 | **极简毛玻璃单行条（`52px`）**：无框文字 Tab（纯白高亮 + 底部细指示线）+ 柔和磨砂胶囊搜索框 + 轻盈无框分类文字流；管理员入口极克制 |
| **案例详情页** | 传统 50/50 弹窗 + 厚重代码块边框 | **电影放映室（Cinema Lightbox）**：深邃毛玻璃沉浸遮罩（`blur(22px)`），左侧 **68%** 无边框大屏放映区，右侧 **360px** 高级杂志排版信息栏 + 胶片感参考素材条 |
| **留白与呼吸感** | 紧凑工具风，信息密度偏高 | 充沛留白、克制字重（`400/500`）、极微弱分割线（`rgba(255,255,255,0.06)`），让作品本身成为绝对视觉主角 |

---

## 2. 语义 Token 规范（100% 兼容平台双主题，零硬编码）

所有样式严格复用全站 CSS 变量，并通过 `node verify-style.mjs` 校验：
- **画布底色**：`var(--bg)`（Dark `#212121` / Light `#ffffff`），画廊区可叠加极微弱顶部环境光晕；
- **放映室/浮层底色**：`var(--bg-2)`（Dark `#171717` / Light `#f9f9f9`）与 `var(--panel)`（Dark `#2a2a2a` / Light `#f4f4f4`）；
- **极微弱分割线**：`var(--line)`（用于 Lightbox 内部分割，Dark 下保持低对比克制感）；
- **文字层级**：主标题 `var(--text)`、次级正文 `var(--text-2)`、元数据/规格 `var(--muted)` + `var(--font-mono)` + `tabular-nums`；
- **主行动按钮**：`var(--btn-primary-bg)` + `var(--btn-primary-ink)`（全站统一的高对比极简纯白/纯黑胶囊）；
- **品牌点缀**：`var(--accent)`（`#10a37f`）仅用于「✓ 已复制」微反馈、音频播放进度条与当前激活分类微点，绝不大面积滥用。

---

## 3. 页面整体结构与视觉细节

### 3.1 极简毛玻璃顶栏（单行 `52px`，`sticky top: 0`）
- 背景：`color-mix(in srgb, var(--bg) 82%, transparent)` + `backdrop-filter: blur(16px)`，底部仅 `1px solid var(--line)` 极细分割线。
- **左侧**：
  - 标题 `案例库`（`15px`, `font-weight: 600`, `letter-spacing: -0.01em`）；
  - **无框文字 Tab**：`全部` / `视频` / `图片` / `音乐` / `音频`（`gap: 20px`，`13px`）：
    - 未选中：`var(--muted)`，无边框无底色；
    - 选中：`var(--text)`，`font-weight: 500`，底部 `1.5px` 纯色细下划线。
- **中间 / 右侧**：
  - **磨砂胶囊搜索框**（宽 `280px`–`340px`，高 `32px`，`border-radius: 999px`，`background: var(--panel)`，无生硬粗边框，聚焦时 `border-color: var(--line-2)`）：占位文案 `搜索 流体、粒子、转场、景别…`，输入后实时防抖检索（`180ms`）。
  - **管理员专属入口（仅 `isAdmin` 渲染，极简克制）**：
    - 轻量纯文字微钮 `分类`（打开分类管理弹窗）；
    - 极简胶囊主按钮 `+ 新增`（`height: 30px`，`border-radius: 999px`，`var(--btn-primary-bg)`）。

### 3.2 轻盈分类流（单行 `38px`，无厚重边框）
- 紧贴顶栏下方，`padding: 10px 28px 6px`，`display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none`。
- 分类项默认**无边框**（`background: transparent; color: var(--muted); padding: 4px 12px; border-radius: 999px; font-size: 12.5px`）；
- 选中态：`background: var(--panel-2); color: var(--text); font-weight: 500`（干净利落，不堆砌高饱和色块）。

### 3.3 无界电影画廊（Immersive Cinema Grid）
- 容器：`padding: 14px 28px 40px`，响应式 4 列网格（`grid-template-columns: repeat(4, minmax(0, 1fr))`，`< 1280px` 3 列，`< 900px` 2 列），`gap: 16px`。
- **单张无界电影卡（`.cinema-card`）**：
  - **彻底去边框、去底栏**：`border: none`，`border-radius: 14px`，`aspect-ratio: 16 / 10`（比 16:9 略显电影宽幅呼吸感），`overflow: hidden`，`position: relative`，`background: var(--bg-2)`；
  - **画面为主角**：封面图/视频 `width: 100%; height: 100%; object-fit: cover; transition: transform 320ms cubic-bezier(0.22, 1, 0.36, 1)`；
  - **Hover 电影微动效**：画面轻柔放大 `scale(1.03)`，视频类案例静音自动播放（`muted loop playsInline`），左上角磨砂微标（如 `0:05` / `音频`）轻柔浮现；
  - **底部极克制暗幕文字**：`linear-gradient(to top, rgba(0,0,0,0.80) 0%, rgba(0,0,0,0.28) 45%, transparent 100%)`，底部 `12px 14px` 仅展示：
    - 1 行精致标题（`13px`, `font-weight: 500`, `#f3f3f3`, 单行截断）；
    - 极细副行（`11px`, `rgba(255,255,255,0.62)`）：`流体粒子 · 双提示词`；
  - **音乐 / 音频类卡片**：深邃暗色声波极简视觉 + 居中微光播放按钮（点击原位试听不跳弹窗）。

---

## 4. 电影放映室详情页（`CinemaLightboxModal`）

点击任意作品卡，平滑淡入全屏电影放映室（`z-index: 60`，遮罩 `rgba(8, 8, 10, 0.86)` + `backdrop-filter: blur(22px)`，点击外部或按 `Esc` 关闭）。

- **整体尺寸**：`width: min(1160px, 94vw)`，`height: min(650px, 88vh)`，`border-radius: 18px`，`background: var(--bg-2)`，`border: 1px solid var(--line)`，`box-shadow: 0 32px 90px rgba(0,0,0,0.72)`，`display: flex; overflow: hidden`。

### 4.1 左侧 `68%`：沉浸式无边框大屏放映区
- 独立深黑放映背景（`#0c0c0e`），作品视频/高清大图铺满主体，**无多余工具条干扰观影**；
- **顶部浮层（极简半透明）**：左上角返回/类型微标（如 `视频 · 流体粒子`）；
- **底部悬浮磨砂播控条**（悬停或暂停时清晰，播放时自动轻隐）：
  - 细长 `3px` 进度条 + 等宽时间码 `00:02 / 00:05` + 静音/全屏微图标；
  - 视频支持 `Range 206` 拖动，图片支持点击进入 100% 原始尺寸灯箱，音频/音乐展示居中极简动态波形播放器；
- **放映区底角信息条（极克制）**：左下角模型与规格（`Kling v3 · 16:9 · 5.0s`，`var(--font-mono)`），右下角纯白胶囊主按钮 **`↓ 下载成品`**。

### 4.2 右侧 `360px`：高级杂志排版复现信息栏
- 独立纵向滚动区域，`padding: 24px 22px`，`border-left: 1px solid var(--line)`，`background: var(--bg-2)`，大留白、极克制层次：
  1. **顶行（标题 + 管理员微操 + 关闭）**：
     - 顶部右上角一行极简微按钮：`编辑` / `删除`（仅 `admin` 可见，删除走站内暗色二次确认）+ `×` 关闭；
     - 案例标题（`17px`, `font-weight: 600`, `line-height: 1.4`, `var(--text)`）+ 下方紧凑无框浅色标签（`#流体` `#粒子特效` `#微距慢动作`）。
  2. **生成视频提示词（`video_prompt`，空则隐藏）**：
     - 杂志风极简区块头：左侧全大写/小号标签 `视频提示词`（`11.5px`, `var(--muted)`, `letter-spacing: 0.04em`），右侧极简 **`复制`** 按钮（点击后切换为 `var(--accent)` 绿色 `✓ 已复制`）；
     - 正文直接以干净的深色微底面呈现（`padding: 12px 14px`，`border-radius: 10px`，`background: var(--panel)`，无粗边框，`12.5px`，`line-height: 1.65`，`var(--text)`）。
  3. **生成图片提示词（`image_prompt`，空则隐藏）**：
     - 同上杂志风排版 + 右上角 **`复制`** 微按钮。
  4. **胶片感参考素材条（`reference_assets`，空则隐藏）**：
     - 区块头：`参考素材 · {N}`；
     - 采用 **胶片缩略卡列表**（横向或紧凑单列，每项高 `52px`，`border-radius: 10px`，`background: var(--panel)`，无厚重边框）：
       - **参考图 / 首尾帧（`image_ref` / `video_ref_image`）**：`40×40px` 圆角缩略图（点击放大预览）+ 角色/用途细字 + 右侧极简 `↓` 下载图标；
       - **参考音频（`ref_audio`）**：迷你声波图标 + 名称 + 原位 `▶` 试听与 `↓` 下载图标；
       - **参考视频（`ref_video`）**：缩略封面 + 播放图标（点击切换至左屏临时预览或弹层播放）+ `↓` 下载图标。

---

## 5. 管理员弹窗规范（仅 `admin` 可见）

与全站 L3 弹窗保持一致，去重边框、加大留白：
- **分类管理弹窗（`460px`）**：极简列表行（拖拽排序 + 原地重命名 + 关联案例数 + 删除前站内确认迁移提示）+ 底部单行添加。
- **新增 / 编辑案例弹窗（`660px`）**：分组清晰的轻量表单（基础信息 → 成品上传/URL → 视频/图片提示词 → 参考素材多条上传），底部固定 `取消` + `保存案例`。

---

## 6. 验收清单

- [ ] **电影画廊高级感**：画廊卡片彻底无边框、无底部厚重信息条，全画幅大圆角 + 柔和底幕细字 + 悬停微放大静音预览。
- [ ] **放映室双栏比例**：详情弹窗严格采用左 `68%` 无边框大屏放映 + 右 `360px` 杂志风信息栏，毛玻璃遮罩 `Esc` 关闭。
- [ ] **功能 100% 完整**：4 类型切换、动态分类、实时搜词、双提示词一键复制、参考图/音/视频预览与下载、管理员 CRUD 与权限隔离零删减。
- [ ] **双主题零硬编码**：100% 语义 Token，通过 `node verify-style.mjs`。
