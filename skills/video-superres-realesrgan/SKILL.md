---
name: video-superres-realesrgan
description: 本地把 AI 生成的 480p/720p 视频超分到 1080p 或更高。默认引擎 waifu2x（nunif/PyTorch/MPS，upconv_7/art），可切 Real-ESRGAN。含安装、抽帧-超分-重编码管线、模型目录/闪退两个坑、双引擎实测速度与画质。适用于"把视频放大到 1080p""生成 480p 再超分""超分很慢怎么办""超分后画面变糊或闪烁"。
---

# 视频超分 · waifu2x（默认）/ Real-ESRGAN

把模型生成的 480p / 720p 视频本地超分到 1080p 或更高，省下高分辨率生成费用。
脚本是共用的一份 `scripts/superres.py`，**默认走 waifu2x**，`--engine realesrgan` 可切回 Real-ESRGAN。

> 技能名沿用 `video-superres-realesrgan`（历史名），内容已覆盖双引擎。

## 已装位置（同一台机器两人共用）

- **waifu2x（默认）**：`~/tools/nunif/`
  - `~/tools/nunif/.venv`：Python 3.12 虚拟环境（PyTorch，走 Apple MPS）
  - `~/tools/nunif/waifu2x/pretrained_models/`：预训练模型（`upconv_7/art`、`cunet/art`、`swin_unet/...`）
  - 调用：`cd ~/tools/nunif && .venv/bin/python -m waifu2x.cli ...`
- **Real-ESRGAN**：`~/tools/realesrgan/realesrgan-ncnn-vulkan`（已软链到 `/opt/homebrew/bin/`），模型在同目录 `models/`，含视频专用 `realesr-animevideov3`。
- **脚本**：`/Users/kristar/workspace/ai/aigc-skills/scripts/superres.py`，各人目录里有软链接。引擎、模型、工具路径从 `aigc-skills/config/<who>.json` 读（按 `AIGC_WHO` 或调用路径自动认人）。

## 一条命令

```bash
python3 superres.py <输入视频> [输出视频] [--short 1080]        # 默认 waifu2x
python3 superres.py <输入视频> [输出视频] --engine realesrgan   # 切 Real-ESRGAN
```

管线：ffmpeg 抽帧 → 引擎逐帧放大 → ffmpeg 按原帧率重编码 → 缩到目标尺寸 → **自动复制原音轨**（纯超分工具一般不带声音，这步很重要）。

常用选项：

- `--engine waifu2x|realesrgan` 默认 waifu2x
- `--short 1080` 目标短边，竖屏 1080 即 1080×1920
- `--model` 默认：waifu2x=`upconv_7/art`；realesrgan=`realesr-animevideov3`
- `--scale` waifu2x：2 或 4（默认 2）；realesrgan：2/3/4（默认自动选「够到目标的最小倍数」）
- `--gpu 0` waifu2x 设备（0=MPS，-1=CPU）；`--crf 16` 编码质量；`--jobs 1:2:2` realesrgan 线程
- `--dry-run` 只打印命令

## 双引擎实测（Apple M1，480×854 → x2 = 960×1708，24 帧）

| 方案 | 单帧 | 15 秒片(360帧) | 峰值内存 |
|---|---|---|---|
| **waifu2x upconv_7/art（默认）** | **0.44 s** | ~2.7 min | ~760 MB |
| waifu2x cunet/art | 1.18 s | ~7 min | ~790 MB |
| waifu2x swin_unet/art（CLI 默认，勿用） | 7.1 s | ~43 min | ~760 MB |
| waifu2x cunet/art（CPU） | 4.88 s | ~29 min | 5.4 GB |
| Real-ESRGAN（`--engine realesrgan`） | 0.55 s | ~3.3 min | 409 MB |

完整对比（含 video2x）见 `docs/视频超分方案对比-2026-11-26.md`。

**默认用 waifu2x `upconv_7/art`**：比 Real-ESRGAN 更快、画质相当；Real-ESRGAN 保留作备选。

## waifu2x 安装（新机器 / 重装）

```bash
# 1) 拉源码
git clone https://github.com/nagadomi/nunif.git ~/tools/nunif
cd ~/tools/nunif
# 2) Python 3.12 虚拟环境 + 依赖（GitHub 走代理）
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements-torch.txt -r requirements.txt
uv pip install --python .venv/bin/python pysocks
# 3) 下载预训练模型（GitHub release，需代理）
HTTPS_PROXY=socks5h://127.0.0.1:7897 .venv/bin/python -m waifu2x.download_models
# 4) 验证
.venv/bin/python -c "import torch;print(torch.__version__, torch.backends.mps.is_available())"
```

## 必须知道的坑

1. **waifu2x 一定要显式传 `--model-dir`。** 不带就默认 `swin_unet/art`，慢到约 7 秒/帧（43 分钟/15 秒片）。脚本已固定用 `upconv_7/art`；要换模型改配置或 `--model`。
2. **waifu2x 的 `scale4x` 在 `upconv_7` 模型上不可用**（该模型是 2x）。脚本 `--scale 4` 是用两次 2x 实现，不是单次 4x。
3. **Real-ESRGAN 必须显式传 `-m <工具目录>/models`。** 否则按相对路径找不到模型，不报错而是**直接段错误退出（-11）**，一帧不产出。脚本已修好。
4. **MoltenVK 偶尔闪退（-11）。** 脚本已内置「失败重试一次」。
5. waifu2x 首次加载模型/编译较慢，单帧计时含启动开销；批量视频摊薄后可忽略。

## 倍数怎么选

- waifu2x：整数倍只有 2 和 4，默认 **2**（最终 ffmpeg 用 lanczos 缩到目标短边，480→1080 是 960 再补到 1080，差距很小）。
- Real-ESRGAN：自动取「够到目标的最小整数倍」——480→1080 取 3（先到 1440 再缩），先过采样再缩下来更锐。

## 已知代价

- **逐帧处理，帧间不共享信息**，快速运动镜头可能轻微闪烁；静态/慢速镜头一般没问题。
- 超分是「让它看起来更锐」，不是「恢复真实细节」；人脸/毛发/织物效果好，纯文字和细密规则纹理容易出假细节。

## 输出后自检

```bash
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate -of csv=p=0 输出.mp4
ffprobe -v error -select_streams a:0 -show_entries stream=codec_name -of csv=p=0 输出.mp4
```

确认三件事：分辨率到目标、帧率与源一致、**音轨在**。再抽一帧和源对比看锐度是否真的提升（别只看文件大小）。
