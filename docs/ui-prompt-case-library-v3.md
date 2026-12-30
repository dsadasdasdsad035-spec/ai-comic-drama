# 提示词案例库（Prompt Case Library）v3.0 极致电影画廊视觉升级方案

- **文档版本**：v3.0（对标 Sora Explore / Midjourney Showcase / Cosmos 顶级暗黑瀑布流画廊）
- **负责人**：a 美工
- **更新日期**：2026-12-30
- **关联追踪项**：`item:1023`
- **目标修改文件（供前端参考）**：`src/promptLens/SamplesGalleryPanel.tsx`、`src/promptLens/promptCases.css`
- **v3.0 高保真暗色效果图**：[ui-prompt-case-library-v3-mockup.png](file:///Users/mjy/ai-comic-drama/docs/ui-prompt-case-library-v3-mockup.png)
- **核心红线**：**100% 保留现有全部功能（搜索、4 类型筛选、动态分类、电影放映室双栏详情、双提示词复制、参考素材预览下载、管理员 CRUD）零删减**；100% 复用平台语义 Token（零硬编码色值），通过 `node verify-style.mjs`。

---

## 1. 现网诊断：为什么当前版本显得不够高级？

审视当前 `src/promptLens/promptCases.css` 与已入库的 **36 条精品多模态案例**（10 段 16:9 电影视频 + 20 张竖版/方版 Soul 电影摄影图 + 2 张定妆/场景图 + 4 条配乐/音效），核心视觉瓶颈有 4 点：

1. **等高网格强行裁切构图**：当前 `.pcl-grid` 统一强裁为扁平横框，导致 20 张极具冲击力的竖版 Soul 电影级摄影图被腰斩，画面失去杂志画廊的节奏感与高级张力。
2. **顶栏生硬横线 + 灰底缺乏深邃感**：当前 `.pcl-topbar` 底部拉着一条横贯全屏的 `border-bottom: 1px solid var(--line)`，叠加中灰底色，仍有明显的“后台管理页”割裂感。
3. **卡片表面信息常驻过噪**：标题、副标题、时长徽标默认常驻压在画面上，打断了观画的纯粹感。
4. **缺少「悬停 1 秒复制」的极速体验**：高频创作者在画廊里看中某张电影图或视频，需要点开弹窗才能复制提示词，少了一步顺手的悬停快捷复制。

---

## 2. v3.0 极致电影画廊核心升级规范

### 2.1 极致纯净画布 & 悬浮毛玻璃顶栏（去分割线）
- **画布底色**：`.pcl-root` 切换为更深邃的 `var(--bg-2)`（Dark `#171717` / Light `#f9f9f9`），消除灰蒙蒙的工具感。
- **悬浮无分割线顶栏（`.pcl-topbar`）**：
  - **彻底移除 `border-bottom`**，改为底部极柔和渐隐暗幕（`linear-gradient(to bottom, var(--bg-2) 60%, transparent)`），滚动时内容如电影胶片般从顶栏下方丝滑掠过；
  - 左侧仅留极简无框文字 Tab：`全部` / `视频` / `图片` / `音乐` / `音频`（纯白高亮 + 底部极细 `1.5px` 指示线）；
  - 中间居中悬浮 **极简毛玻璃胶囊搜索条**（`width: clamp(280px, 32vw, 440px)`，`height: 36px`，`border-radius: 999px`，`backdrop-filter: blur(20px)`，`border: 1px solid var(--line)`）；
  - 右侧仅在管理员态轻量呈现 `分类` 与纯白胶囊 `+ 新增`。
- **轻盈无框分类流**：紧贴顶栏下方居中/左对齐横向流，去掉多余小圆点，选中态仅以极淡微底面（`var(--panel-2)`）+ 纯白文字区分。

### 2.2 真瀑布流（CSS Masonry）自然混排横竖画幅
- **容器布局**：将等高 CSS Grid 升级为 **响应式 CSS Columns 瀑布流**：
  ```css
  .pcl-masonry {
    column-count: 4;
    column-gap: 14px;
    padding: 8px 28px 48px;
  }
  @media (max-width: 1280px) { .pcl-masonry { column-count: 3; } }
  @media (max-width: 860px)  { .pcl-masonry { column-count: 2; } }
  @media (max-width: 560px)  { .pcl-masonry { column-count: 1; } }
  ```
- **自然画幅保留（零裁切）**：
  - **16:9 电影视频**：自然横向宽幅展示（`width: 100%; height: auto`）；
  - **竖版 / 方版 Soul 电影摄影图**：完整保留 `3:4` / `4:5` / `1:1` 原始电影构图（`display: block; width: 100%; height: auto`）；
  - **音乐 / 音频**：精致的暗黑极简声波卡片（`aspect-ratio: 16 / 9`，居中极细声波纹 + 原位试听微钮）。

### 2.3 「默认 0 遮挡 · 悬停微光浮现」的纯净卡片交互
- **卡片外壳（`.pcl-card`）**：
  - `break-inside: avoid; margin-bottom: 14px; border-radius: 14px; overflow: hidden; position: relative;`
  - 仅加极细腻的 `1px solid color-mix(in srgb, var(--text) 7%, transparent)` 微光边缘（取代生硬灰框），悬停时微光提亮至 `14%`，画面柔和景深放大 `scale(1.03)`（`transition: transform 380ms cubic-bezier(0.22, 1, 0.36, 1)`）。
- **默认态极致纯净**：
  - 图片类默认 **0 文字、0 遮罩、0 徽标**，100% 呈现完整摄影画面；
  - 视频类仅在左上角保留极淡 `0:05` 磨砂时长微点（`opacity: 0.72`）。
- **悬停态优雅浮现（`opacity: 0 → 1`）**：
  - **右上角**：悬浮磨砂 **`复制提示词`** 微钮（点击阻止冒泡、直接复制主提示词并变为品牌绿 `✓ 已复制`）；
  - **底部**：柔和渐隐暗幕浮现单行精致标题 + 分类名（视频同步静音自动预览播放）。

### 2.4 电影放映室详情（`CinemaLightboxModal`）再进化
- 保持左 **68%** 纯黑无边框大屏放映 + 右 **360px** 杂志风大留白信息栏：
  - 取消弹窗内多余的二级边框，全部改用充沛留白（`gap: 20px`）+ 极淡 `1px` 分割线；
  - 右侧提示词区字号 `13px`、`line-height: 1.7`，阅读如高端摄影画册；
  - 底部胶片参考素材条支持点击缩略图原位放大与一键下载。

---

## 3. 前端落地验收清单

- [ ] **真瀑布流混排**：36 条精品案例中 16:9 电影视频与竖版 Soul 电影摄影图按原始画幅自然错落排布，无强行裁切。
- [ ] **极致纯净画布**：无顶栏生硬横线、无默认文字压图，仅在悬停时柔和放大并浮现标题与右上角「一键复制提示词」微钮。
- [ ] **功能与主题**：搜索、4 类型筛选、动态分类、放映室详情、参考素材预览下载、管理员 CRUD 100% 保留；双主题零硬编码，通过 `node verify-style.mjs`。
