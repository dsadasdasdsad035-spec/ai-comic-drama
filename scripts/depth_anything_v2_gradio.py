#!/usr/bin/env python3
"""
Local Gradio Depth Anything V2 video depth inference service.

Exposes a `/infer_video_depth` endpoint fully compatible with official
Video-Depth-Anything Gradio Space:
  - Inputs (5 positional): [input_video, max_len, target_fps, max_res, grayscale]
  - Returns (2 items): [preprocessed_video_path, depth_video_path]

Default listen address: http://127.0.0.1:7869
Override via --host / --port or DEPTH_GRADIO_HOST / DEPTH_GRADIO_PORT.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from pathlib import Path
from typing import Any


def _ensure_loopback_no_proxy() -> None:
    """Ensure Gradio's internal httpx self-check never routes 127.0.0.1 through macOS system proxy."""
    required = ("127.0.0.1", "localhost", "::1")
    for key in ("NO_PROXY", "no_proxy"):
        existing = [x.strip() for x in os.environ.get(key, "").split(",") if x.strip()]
        merged = list(existing)
        for host in required:
            if host not in merged:
                merged.append(host)
        os.environ[key] = ",".join(merged)


_ensure_loopback_no_proxy()

import gradio as gr
import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForDepthEstimation


DEFAULT_HOST = os.environ.get("DEPTH_GRADIO_HOST", "127.0.0.1")
DEFAULT_PORT = int(os.environ.get("DEPTH_GRADIO_PORT", "7869"))
DEFAULT_MODEL_ID = os.environ.get("DEPTH_MODEL_ID", "depth-anything/Depth-Anything-V2-Small-hf")
DEFAULT_COLORMAP = os.environ.get("DEPTH_COLORMAP", "inferno").strip().lower() or "inferno"
DEFAULT_DEVICE = os.environ.get("DEPTH_DEVICE", "auto").strip().lower() or "auto"
OUTPUT_ROOT = Path(
    os.environ.get(
        "DEPTH_GRADIO_OUTPUT_DIR",
        str(Path(tempfile.gettempdir()) / "depth_anything_v2_gradio_outputs"),
    )
).resolve()
OUTPUT_ROOT.mkdir(parents=True, exist_ok=True)
MAX_RETAINED_JOB_DIRS = 40


# ---- Pure-NumPy 256-entry RGB colormaps (inferno / turbo / viridis) ----

_COLORMAP_STOPS: dict[str, list[tuple[float, int, int, int]]] = {
    "inferno": [
        (0.00, 0, 0, 4),
        (0.08, 16, 7, 45),
        (0.16, 40, 11, 84),
        (0.25, 72, 12, 104),
        (0.33, 101, 21, 110),
        (0.42, 130, 32, 108),
        (0.50, 159, 42, 99),
        (0.58, 187, 55, 84),
        (0.67, 212, 72, 66),
        (0.75, 232, 96, 45),
        (0.83, 245, 125, 21),
        (0.91, 250, 164, 10),
        (0.96, 246, 210, 62),
        (1.00, 252, 255, 164),
    ],
    "viridis": [
        (0.00, 68, 1, 84),
        (0.12, 72, 36, 117),
        (0.25, 65, 68, 135),
        (0.37, 53, 95, 141),
        (0.50, 42, 120, 142),
        (0.62, 33, 145, 140),
        (0.75, 68, 191, 112),
        (0.87, 159, 218, 58),
        (1.00, 253, 231, 37),
    ],
    "turbo": [
        (0.00, 48, 18, 59),
        (0.12, 70, 98, 216),
        (0.25, 53, 171, 248),
        (0.37, 27, 229, 181),
        (0.50, 116, 254, 93),
        (0.62, 201, 239, 52),
        (0.75, 251, 185, 56),
        (0.87, 245, 105, 24),
        (0.95, 201, 41, 3),
        (1.00, 122, 4, 3),
    ],
}


def _build_lut(name: str) -> np.ndarray:
    stops = _COLORMAP_STOPS.get(name, _COLORMAP_STOPS["inferno"])
    xp = np.array([s[0] for s in stops], dtype=np.float32)
    grid = np.linspace(0.0, 1.0, 256, dtype=np.float32)
    lut = np.zeros((256, 3), dtype=np.uint8)
    for ch in range(3):
        fp = np.array([s[ch + 1] for s in stops], dtype=np.float32)
        lut[:, ch] = np.clip(np.rint(np.interp(grid, xp, fp)), 0, 255).astype(np.uint8)
    return lut


_COLORMAP_LUTS = {name: _build_lut(name) for name in _COLORMAP_STOPS}


# ---- FFmpeg / FFprobe helpers ----

def _find_binary(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    for candidate in (f"/opt/homebrew/bin/{name}", f"/usr/local/bin/{name}", f"/usr/bin/{name}"):
        if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
            return candidate
    raise RuntimeError(f"未找到可执行文件 {name}，请先安装 ffmpeg")


def _parse_fps_fraction(rate_str: str | None) -> tuple[float, str]:
    """Parse ffprobe frame rate string (e.g. '30000/1001' or '30') into (float_fps, exact_expr)."""
    if not rate_str:
        return 0.0, ""
    s = str(rate_str).strip()
    if "/" in s:
        num_s, den_s = s.split("/", 1)
        try:
            num = float(num_s)
            den = float(den_s)
            if den > 0 and num > 0:
                val = num / den
                if num.is_integer() and den.is_integer():
                    return val, f"{int(num)}/{int(den)}"
                return val, f"{val:.6f}"
        except ValueError:
            return 0.0, ""
        return 0.0, ""
    try:
        v = float(s)
        if v > 0:
            return v, (str(int(v)) if v.is_integer() else f"{v:.6f}")
        return 0.0, ""
    except ValueError:
        return 0.0, ""


def _parse_fps(rate_str: str | None) -> float:
    return _parse_fps_fraction(rate_str)[0]


def _pick_source_fps(st: dict[str, Any], duration: float) -> tuple[float, str]:
    """Select exact source frame rate from ffprobe stream metadata without artificial clamping."""
    avg_val, avg_expr = _parse_fps_fraction(st.get("avg_frame_rate"))
    r_val, r_expr = _parse_fps_fraction(st.get("r_frame_rate"))

    # Prefer avg_frame_rate when sane (accurate total_frames / duration even for VFR);
    # ignore bogus container timebases like 90000/1 or 1000/1.
    if 0.0 < avg_val <= 240.0 and avg_expr:
        return avg_val, avg_expr
    if 0.0 < r_val <= 240.0 and r_expr:
        return r_val, r_expr

    # Fallback: compute from nb_frames / duration if available
    try:
        nb_frames = int(st.get("nb_frames") or 0)
    except (TypeError, ValueError):
        nb_frames = 0
    if nb_frames > 0 and duration > 0:
        calc = nb_frames / duration
        if 0.0 < calc <= 240.0:
            return calc, f"{calc:.6f}"

    if avg_val > 0 and avg_expr:
        return avg_val, avg_expr
    if r_val > 0 and r_expr:
        return r_val, r_expr
    return 30.0, "30/1"


def probe_video(video_path: str) -> dict[str, Any]:
    ffprobe = _find_binary("ffprobe")
    cmd = [
        ffprobe,
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,avg_frame_rate,r_frame_rate,nb_frames,duration",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        video_path,
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"ffprobe 解析输入视频失败: {err or f'exit {proc.returncode}'}")
    try:
        info = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"ffprobe 输出 JSON 解析失败: {exc}") from exc

    streams = info.get("streams") or []
    if not streams:
        raise RuntimeError("输入文件中未找到视频流")
    st = streams[0]
    width = int(st.get("width") or 0)
    height = int(st.get("height") or 0)
    if width <= 0 or height <= 0:
        raise RuntimeError(f"输入视频分辨率无效: {width}x{height}")

    duration = 0.0
    for cand in (st.get("duration"), (info.get("format") or {}).get("duration")):
        try:
            val = float(cand)
            if val > 0:
                duration = val
                break
        except (TypeError, ValueError):
            pass

    fps, fps_expr = _pick_source_fps(st, duration)

    return {
        "width": width,
        "height": height,
        "fps": fps,
        "fps_expr": fps_expr,
        "duration": duration,
    }


def _even_dim(val: float) -> int:
    n = int(round(val))
    n = max(2, n)
    return n if n % 2 == 0 else n - 1


def compute_output_dims(src_w: int, src_h: int, max_res: int) -> tuple[int, int]:
    if max_res > 0 and max(src_w, src_h) > max_res:
        scale = max_res / float(max(src_w, src_h))
        return _even_dim(src_w * scale), _even_dim(src_h * scale)
    return _even_dim(src_w), _even_dim(src_h)


# ---- Model manager ----

class DepthEstimator:
    def __init__(self, model_id: str, preferred_device: str = "auto") -> None:
        self.model_id = model_id
        self.preferred_device = preferred_device
        self.device: torch.device | None = None
        self.processor: Any = None
        self.model: Any = None
        self._lock = threading.Lock()

    def _pick_device(self) -> torch.device:
        pref = (self.preferred_device or "auto").lower()
        if pref == "mps":
            if torch.backends.mps.is_available():
                return torch.device("mps")
            print("[depth-gradio] MPS 不可用，自动回退到 CPU", flush=True)
            return torch.device("cpu")
        if pref == "cuda":
            if torch.cuda.is_available():
                return torch.device("cuda")
            return torch.device("cpu")
        if pref == "cpu":
            return torch.device("cpu")
        # auto
        if torch.backends.mps.is_available():
            return torch.device("mps")
        if torch.cuda.is_available():
            return torch.device("cuda")
        return torch.device("cpu")

    def ensure_loaded(self) -> None:
        if self.model is not None and self.processor is not None:
            return
        with self._lock:
            if self.model is not None and self.processor is not None:
                return
            t0 = time.perf_counter()
            device = self._pick_device()
            print(f"[depth-gradio] 正在加载模型 {self.model_id} (device={device})...", flush=True)
            try:
                processor = AutoImageProcessor.from_pretrained(self.model_id, local_files_only=True)
                model = AutoModelForDepthEstimation.from_pretrained(self.model_id, local_files_only=True)
            except Exception:
                processor = AutoImageProcessor.from_pretrained(self.model_id)
                model = AutoModelForDepthEstimation.from_pretrained(self.model_id)
            try:
                model = model.to(device)
            except Exception as exc:
                if device.type != "cpu":
                    print(f"[depth-gradio] 迁移模型到 {device} 失败 ({exc})，自动回退 CPU", flush=True)
                    device = torch.device("cpu")
                    model = model.to(device)
                else:
                    raise
            model.eval()
            self.device = device
            self.processor = processor
            self.model = model
            elapsed = time.perf_counter() - t0
            print(f"[depth-gradio] 模型加载完成，耗时 {elapsed:.2f}s (device={self.device})", flush=True)

    def warmup(self) -> None:
        self.ensure_loaded()
        with self._lock:
            t0 = time.perf_counter()
            dummy = Image.fromarray(np.zeros((256, 256, 3), dtype=np.uint8))
            _ = self._infer_batch_locked([dummy])
            elapsed = time.perf_counter() - t0
            print(f"[depth-gradio] 预热推理完成，耗时 {elapsed:.2f}s (device={self.device})", flush=True)

    def _infer_batch_locked(self, pil_images: list[Image.Image]) -> np.ndarray:
        assert self.processor is not None and self.model is not None and self.device is not None
        inputs = self.processor(images=pil_images, return_tensors="pt")
        try:
            inputs_dev = {k: v.to(self.device) for k, v in inputs.items()}
            with torch.inference_mode():
                outputs = self.model(**inputs_dev)
                predicted = outputs.predicted_depth
                if predicted.ndim == 2:
                    predicted = predicted.unsqueeze(0)
                return predicted.detach().to("cpu", dtype=torch.float32).numpy()
        except RuntimeError as exc:
            if self.device.type != "cpu":
                print(f"[depth-gradio] {self.device} 推理异常 ({exc})，自动回退 CPU", flush=True)
                self.device = torch.device("cpu")
                self.model = self.model.to(self.device)
                inputs_cpu = {k: v.to(self.device) for k, v in inputs.items()}
                with torch.inference_mode():
                    outputs = self.model(**inputs_cpu)
                    predicted = outputs.predicted_depth
                    if predicted.ndim == 2:
                        predicted = predicted.unsqueeze(0)
                    return predicted.detach().to("cpu", dtype=torch.float32).numpy()
            raise

    def infer_batch(self, pil_images: list[Image.Image]) -> np.ndarray:
        self.ensure_loaded()
        with self._lock:
            return self._infer_batch_locked(pil_images)


# ---- Video processing pipeline ----

def _resolve_input_video_path(input_video: Any) -> str:
    if input_video is None:
        return ""
    if isinstance(input_video, (str, Path)):
        return str(input_video)
    if isinstance(input_video, dict):
        vid = input_video.get("video")
        if isinstance(vid, (str, Path)):
            return str(vid)
        if isinstance(vid, dict):
            return str(vid.get("path") or vid.get("name") or "")
        return str(input_video.get("path") or input_video.get("name") or "")
    return ""


def _prune_old_outputs() -> None:
    try:
        dirs = sorted(
            (p for p in OUTPUT_ROOT.iterdir() if p.is_dir() and p.name.startswith("job_")),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )
        for old in dirs[MAX_RETAINED_JOB_DIRS:]:
            shutil.rmtree(old, ignore_errors=True)
    except Exception:
        pass


def _upscale_depth_to_uint8(
    depth_2d: np.ndarray,
    out_w: int,
    out_h: int,
    d_min: float,
    d_max: float,
) -> np.ndarray:
    denom = d_max - d_min
    if not np.isfinite(denom) or denom < 1e-6:
        norm = np.zeros_like(depth_2d, dtype=np.float32)
    else:
        norm = np.clip((depth_2d.astype(np.float32) - d_min) / denom, 0.0, 1.0)

    if norm.shape[0] != out_h or norm.shape[1] != out_w:
        tensor = torch.from_numpy(norm).unsqueeze(0).unsqueeze(0)
        resized = F.interpolate(tensor, size=(out_h, out_w), mode="bicubic", align_corners=False)
        norm = resized.squeeze(0).squeeze(0).clamp_(0.0, 1.0).numpy()

    return np.clip(np.rint(norm * 255.0), 0, 255).astype(np.uint8)


def _depth_u8_to_rgb(depth_u8: np.ndarray, grayscale: bool, lut: np.ndarray) -> np.ndarray:
    if grayscale:
        return np.repeat(depth_u8[:, :, None], 3, axis=2)
    return lut[depth_u8]


def _extract_rgb_frames(video_path: str, width: int, height: int) -> list[np.ndarray]:
    ffmpeg = _find_binary("ffmpeg")
    frame_bytes = width * height * 3
    cmd = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        video_path,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdout is not None and proc.stderr is not None
    frames: list[np.ndarray] = []
    try:
        while True:
            buf = proc.stdout.read(frame_bytes)
            if not buf:
                break
            if len(buf) < frame_bytes:
                break
            arr = np.frombuffer(buf, dtype=np.uint8).reshape((height, width, 3)).copy()
            frames.append(arr)
    finally:
        proc.stdout.close()
        stderr_text = proc.stderr.read().decode("utf-8", errors="replace").strip()
        proc.stderr.close()
        ret = proc.wait()

    if ret != 0:
        raise RuntimeError(f"ffmpeg 抽帧失败: {stderr_text or f'exit {ret}'}")
    return frames


def _format_fps_arg(fps: float | str) -> str:
    if isinstance(fps, str) and fps.strip():
        return fps.strip()
    return f"{float(fps):.6f}"


def _preprocess_video(
    input_path: str,
    preprocessed_path: str,
    out_w: int,
    out_h: int,
    out_fps: float | str,
    max_len: int,
) -> None:
    ffmpeg = _find_binary("ffmpeg")
    fps_arg = _format_fps_arg(out_fps)
    vf = f"fps={fps_arg},scale={out_w}:{out_h}:flags=bicubic"
    cmd = [
        ffmpeg,
        "-y",
        "-v",
        "error",
        "-i",
        input_path,
        "-vf",
        vf,
    ]
    if max_len > 0:
        cmd.extend(["-frames:v", str(max_len)])
    cmd.extend(
        [
            "-an",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "fast",
            "-crf",
            "20",
            "-movflags",
            "+faststart",
            preprocessed_path,
        ]
    )
    proc = subprocess.run(cmd, capture_output=True, text=True)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()
        raise RuntimeError(f"ffmpeg 预处理视频失败: {err or f'exit {proc.returncode}'}")


def _encode_rgb_frames_to_mp4(
    rgb_iter: Any,
    output_path: str,
    width: int,
    height: int,
    fps: float | str,
) -> None:
    ffmpeg = _find_binary("ffmpeg")
    fps_arg = _format_fps_arg(fps)
    cmd = [
        ffmpeg,
        "-y",
        "-v",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{width}x{height}",
        "-r",
        fps_arg,
        "-i",
        "pipe:0",
        "-r",
        fps_arg,
        "-an",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-movflags",
        "+faststart",
        output_path,
    ]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=subprocess.PIPE)
    assert proc.stdin is not None and proc.stderr is not None
    write_err: Exception | None = None
    try:
        for rgb in rgb_iter:
            proc.stdin.write(np.ascontiguousarray(rgb, dtype=np.uint8).tobytes())
    except Exception as exc:
        write_err = exc
    finally:
        try:
            proc.stdin.close()
        except Exception:
            pass
        stderr_text = proc.stderr.read().decode("utf-8", errors="replace").strip()
        proc.stderr.close()
        ret = proc.wait()

    if write_err is not None:
        raise RuntimeError(f"写入 ffmpeg 深度视频流失败: {write_err} ({stderr_text})") from write_err
    if ret != 0:
        raise RuntimeError(f"ffmpeg 合成深度 MP4 失败: {stderr_text or f'exit {ret}'}")
    if not os.path.isfile(output_path) or os.path.getsize(output_path) == 0:
        raise RuntimeError("ffmpeg 生成的深度 MP4 文件为空")


def create_app(estimator: DepthEstimator, colormap_name: str = DEFAULT_COLORMAP) -> gr.Blocks:
    cmap = colormap_name if colormap_name in _COLORMAP_LUTS else "inferno"
    lut = _COLORMAP_LUTS[cmap]

    def infer_video_depth(
        input_video: Any,
        max_len: int | float = 0,
        target_fps: int | float = -1,
        max_res: int | float = 1280,
        grayscale: bool = False,
    ) -> tuple[str, str]:
        t0 = time.perf_counter()
        video_path = _resolve_input_video_path(input_video)
        if not video_path or not os.path.isfile(video_path):
            raise gr.Error("输入视频无效或文件不存在")

        try:
            max_len_int = int(round(float(max_len))) if max_len is not None else 0
            target_fps_val = float(target_fps) if target_fps is not None else -1.0
            max_res_int = int(round(float(max_res))) if max_res is not None else 1280
            grayscale_flag = bool(grayscale)
        except (TypeError, ValueError) as exc:
            raise gr.Error(f"推理参数无效: {exc}") from exc

        try:
            meta = probe_video(video_path)
            src_w, src_h, src_fps = meta["width"], meta["height"], meta["fps"]
            src_fps_expr = meta.get("fps_expr") or f"{src_fps:.6f}"
            if target_fps_val <= 0:
                out_fps = float(src_fps)
                out_fps_expr = src_fps_expr
            elif src_fps > 0 and target_fps_val >= src_fps:
                out_fps = float(src_fps)
                out_fps_expr = src_fps_expr
            else:
                out_fps = float(target_fps_val)
                out_fps_expr = f"{out_fps:.6f}"
            if not np.isfinite(out_fps) or out_fps <= 0:
                out_fps = 30.0
                out_fps_expr = "30/1"
            out_w, out_h = compute_output_dims(src_w, src_h, max_res_int)

            job_dir = OUTPUT_ROOT / f"job_{int(time.time())}_{uuid.uuid4().hex[:8]}"
            job_dir.mkdir(parents=True, exist_ok=True)
            preprocessed_path = str(job_dir / "preprocessed.mp4")
            depth_path = str(job_dir / "depth.mp4")

            _preprocess_video(
                input_path=video_path,
                preprocessed_path=preprocessed_path,
                out_w=out_w,
                out_h=out_h,
                out_fps=out_fps_expr,
                max_len=max_len_int,
            )

            pre_meta = probe_video(preprocessed_path)
            enc_w, enc_h = pre_meta["width"], pre_meta["height"]
            frames = _extract_rgb_frames(preprocessed_path, enc_w, enc_h)
            if not frames:
                raise RuntimeError("预处理后未能提取到有效视频帧")

            batch_size = 4 if (estimator.device and estimator.device.type in ("mps", "cuda")) else 2
            raw_depths: list[np.ndarray] = []
            for start in range(0, len(frames), batch_size):
                batch_pil = [Image.fromarray(f) for f in frames[start : start + batch_size]]
                preds = estimator.infer_batch(batch_pil)
                for idx in range(preds.shape[0]):
                    raw_depths.append(preds[idx].astype(np.float16))

            # Global robust normalization across the clip for temporal stability
            lows = [float(np.percentile(d, 1.0)) for d in raw_depths]
            highs = [float(np.percentile(d, 99.0)) for d in raw_depths]
            global_min = float(np.median(lows)) if len(raw_depths) > 4 else min(lows)
            global_max = float(np.median(highs)) if len(raw_depths) > 4 else max(highs)
            if not np.isfinite(global_min) or not np.isfinite(global_max) or (global_max - global_min) < 1e-6:
                global_min = min(float(np.min(d)) for d in raw_depths)
                global_max = max(float(np.max(d)) for d in raw_depths)

            def render_rgb_frames():
                for depth_fp16 in raw_depths:
                    depth_u8 = _upscale_depth_to_uint8(depth_fp16, enc_w, enc_h, global_min, global_max)
                    yield _depth_u8_to_rgb(depth_u8, grayscale_flag, lut)

            _encode_rgb_frames_to_mp4(render_rgb_frames(), depth_path, enc_w, enc_h, out_fps_expr)
            _prune_old_outputs()

            elapsed = time.perf_counter() - t0
            print(
                f"[depth-gradio] 完成推理: {len(frames)} 帧 {enc_w}x{enc_h}@{out_fps:.3f}fps ({out_fps_expr}) "
                f"max_len={max_len_int} grayscale={grayscale_flag} cmap={cmap} device={estimator.device} 耗时={elapsed:.2f}s",
                flush=True,
            )
            return preprocessed_path, depth_path
        except gr.Error:
            raise
        except Exception as exc:
            print(f"[depth-gradio] 推理失败: {exc}", file=sys.stderr, flush=True)
            raise gr.Error(f"深度视频推理失败: {exc}") from exc

    with gr.Blocks(title="Depth Anything V2 Local Video Depth") as demo:
        gr.Markdown(
            f"### Depth Anything V2 本地深度视频推理服务\n"
            f"- 模型：`{estimator.model_id}` | 伪彩：`{cmap}` | 接口：`/infer_video_depth`"
        )
        with gr.Row():
            input_video = gr.Video(label="Input Video")
            preprocessed_video = gr.Video(label="Preprocessed video")
            depth_video = gr.Video(label="Generated Depth Video")
        with gr.Row():
            max_len = gr.Slider(
                label="max process length",
                minimum=-1,
                maximum=100000,
                value=0,
                step=1,
            )
            target_fps = gr.Slider(
                label="target FPS",
                minimum=-1,
                maximum=120,
                value=-1,
                step=1,
            )
            max_res = gr.Slider(
                label="max side resolution",
                minimum=480,
                maximum=1920,
                value=1280,
                step=1,
            )
            grayscale = gr.Checkbox(label="grayscale", value=False)
        run_btn = gr.Button("Generate Depth Video", variant="primary")
        run_btn.click(
            fn=infer_video_depth,
            inputs=[input_video, max_len, target_fps, max_res, grayscale],
            outputs=[preprocessed_video, depth_video],
            api_name="infer_video_depth",
        )

    return demo


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Local Gradio Depth Anything V2 video depth service")
    parser.add_argument("--host", default=DEFAULT_HOST, help=f"Listen host (default: {DEFAULT_HOST})")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT, help=f"Listen port (default: {DEFAULT_PORT})")
    parser.add_argument("--model", default=DEFAULT_MODEL_ID, help=f"HuggingFace model id (default: {DEFAULT_MODEL_ID})")
    parser.add_argument(
        "--colormap",
        default=DEFAULT_COLORMAP,
        choices=sorted(_COLORMAP_LUTS.keys()),
        help=f"Colormap when grayscale=False (default: {DEFAULT_COLORMAP})",
    )
    parser.add_argument(
        "--device",
        default=DEFAULT_DEVICE,
        choices=["auto", "mps", "cpu", "cuda"],
        help=f"Torch device (default: {DEFAULT_DEVICE})",
    )
    parser.add_argument("--warmup-only", action="store_true", help="Load & warm up the model, then exit")
    parser.add_argument("--no-warmup", action="store_true", help="Skip startup model warmup")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    estimator = DepthEstimator(model_id=args.model, preferred_device=args.device)

    if args.warmup_only:
        estimator.warmup()
        return

    if not args.no_warmup:
        estimator.warmup()

    demo = create_app(estimator, colormap_name=args.colormap)
    demo.queue(default_concurrency_limit=1)
    demo.launch(
        server_name=args.host,
        server_port=args.port,
        show_error=True,
        allowed_paths=[str(OUTPUT_ROOT)],
        quiet=False,
    )


if __name__ == "__main__":
    main()
