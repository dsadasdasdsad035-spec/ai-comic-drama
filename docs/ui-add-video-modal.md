# 「添加视频」弹窗（`AssetVideoBoard`）极简高级暗黑 UI 设计规范

- **文档版本**：v2.0（高级暗黑毛玻璃极简版）
- **负责人**：a 美工
- **更新日期**：2026-12-30
- **高保真效果图**：[ui-add-video-modal-mockup.png](file:///Users/mjy/ai-comic-drama/docs/ui-add-video-modal-mockup.png)
- **核心红线**：**100% 保留「粘贴分享链接/口令下载（支持 DTK / yt-dlp）」与「上传本地视频」全部功能，零删减**；100% 沿用全站 ChatGPT Dark / Light 语义 Token（零硬编码色值），通过 `node verify-style.mjs`。

---

## 1. 现网问题诊断

1. **底部巨型空洞**：弹窗被设置了多余的固定高度/最小高度，导致下方出现大片空白黑块；
2. **说明文字冗长且右溢**：顶部两条大灰框说明文字过长，第一条直接冲出弹窗右边界；
3. **按钮冗余与视觉杂乱**：右上角已有 `×`，底部又多放了一个孤零零的「关闭」按钮；输入与上传挤在同一行，缺乏层次。

---

## 2. 极简高级布局规范

### 2.1 弹窗外壳（自适应紧凑尺寸）
- **尺寸**：`width: min(500px, 92vw)`，**`height: auto`（严禁设死 `min-height` / 固定高，彻底消除空洞）**；
- **材质**：`background: var(--bg-2)`，`border: 1px solid var(--line-2)`，`border-radius: 18px`，`box-shadow: 0 28px 80px rgba(0, 0, 0, 0.72)`；
- **遮罩**：`rgba(8, 8, 10, 0.74)` + `backdrop-filter: blur(12px)`，支持点击遮罩或按 `Esc` 关闭。

### 2.2 极简顶栏（`padding: 20px 22px 14px`）
- 左侧：标题 `添加视频`（`15.5px`, `font-weight: 600`, `var(--text)`）；
- 右侧：`28×28px` 圆形磨砂 `×` 关闭按钮（**彻底移除底部重复的「关闭」按钮**）。

### 2.3 主体双区（`padding: 0 22px 18px`，`gap: 16px`）
1. **链接 / 口令下载区**：
   - 精致圆角深黑输入槽（`height: 46px`，`border-radius: 12px`，`background: var(--panel)`，`border: 1px solid var(--line)`，聚焦时 `border-color: var(--line-2)`，内部 `padding: 5px 5px 5px 14px`）；
   - 左侧输入框：占位文案 `粘贴分享链接或整段口令（自动提取 URL）`（`13px`，`var(--text)`）；
   - 右侧内嵌主按钮：**纯白高对比胶囊 `链接下载`**（`height: 36px`，`border-radius: 9px`，`var(--btn-primary-bg)` + `var(--btn-primary-ink)`，`font-weight: 600`）。
2. **极细分隔线**：
   - 左右 `1px solid var(--line)` 细线 + 居中 `或`（`11.5px`，`var(--muted)`）。
3. **本地视频拖拽上传区**：
   - 精致圆角虚线框（`height: 112px`，`border-radius: 14px`，`border: 1px dashed var(--line-2)`，`background: rgba(255,255,255,0.02)`），支持点击选文件与直接拖拽；
   - 悬停/拖入态：边框提亮为 `var(--text)` + 柔和微底面；
   - 内容：极简上传图标 + 主文案 `拖拽或点击上传本地视频`（`13px`, `var(--text)`）+ 副文案 `支持 MP4 · MOV · WebM，自动写入本项目视频库`（`11.5px`, `var(--muted)`）。

### 2.4 底部极克制状态微条（`padding: 12px 22px 16px`，`border-top: 1px solid var(--line)`）
- 一行两端对齐，`font-size: 11.5px`，`overflow: hidden` 绝不溢出：
  - 左侧：解析引擎状态微点——`● DTK 就绪（抖音推荐）`（绿点 `var(--accent)`）+ `· yt-dlp 未启用`（`var(--muted)`）；
  - 右侧：极简文字链接 `解析器设置 ↗`（点击跳转设置页）。

---

## 3. 前端验收清单

- [ ] 弹窗高度 `auto` 紧凑自适应，零底部空洞、零文字右溢出、零重复「关闭」按钮。
- [ ] 「粘贴链接/口令下载」与「拖拽/点击上传本地视频」功能 100% 正常，100% 语义 Token 零硬编码。
