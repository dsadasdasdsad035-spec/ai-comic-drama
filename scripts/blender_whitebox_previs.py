#!/usr/bin/env python3
"""Blender 4.5 分镜白模动作预演渲染脚本（Whitebox Previs）。

调用方式：
    blender --background --factory-startup --python-exit-code 1 \
            --python scripts/blender_whitebox_previs.py -- \
            --input /path/to/previs.json \
            --frames-dir /path/to/frames \
            [--output /path/to/out.mp4] \
            [--thumb /path/to/thumb.jpg] \
            [--ffmpeg /path/to/ffmpeg]

设计要点：
- 严格消费 PRD §3 标准化 Previs JSON（scene / characters / camera / aspect / duration / fps）。
- 高对比中性灰白模人偶 + 空间参照物 + 三点轮廓光（Key / Fill / Rim），保证视频大模型（Seedance 2.5）
  能清晰读取人物剪影、空间景深与摄像机运镜轨迹。
- 默认优先 BLENDER_EEVEE_NEXT（Blender 4.5）低采样快速渲染，自动回退 BLENDER_EEVEE / BLENDER_WORKBENCH。
- 仅使用标准库与 Blender 内置 bpy / mathutils，无外部依赖。
"""

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
import traceback

import bpy
from mathutils import Euler, Vector

SENTINEL = "WHITEBOX_PREVIS "

ASPECT_RESOLUTIONS = {
    "16:9": (1280, 720),
    "9:16": (720, 1280),
    "4:3": (960, 720),
    "3:4": (720, 960),
    "1:1": (720, 720),
    "21:9": (1344, 576),
}

# 景别对应的默认相机距离（米）与默认焦距（mm）
SHOT_SIZE_DIST = {
    "extreme_wide": (9.0, 24.0),
    "wide_shot": (6.5, 28.0),
    "full_shot": (4.8, 35.0),
    "medium_shot": (3.4, 35.0),
    "medium_close_up": (2.3, 50.0),
    "close_up": (1.5, 65.0),
    "extreme_close_up": (0.95, 85.0),
}


def emit(payload):
    sys.stdout.write(SENTINEL + json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def smoothstep(t):
    t = clamp(t, 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def ease_value(t, mode="smoothstep"):
    t = clamp(t, 0.0, 1.0)
    m = str(mode or "smoothstep").strip().lower()
    if m == "linear":
        return t
    if m in ("ease_out_stop", "snap_stop", "freeze"):
        # 前 72% 快速推进后平滑减速定格，后 28% 保持静止形成急停定格感
        if t >= 0.72:
            return 1.0
        u = t / 0.72
        return 1.0 - (1.0 - u) ** 3
    return smoothstep(t)


def lerp(a, b, t):
    return a + (b - a) * t


def lerp_vec(a, b, t):
    return Vector((lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)))


def lerp_angle_deg(a, b, t):
    diff = ((b - a + 180.0) % 360.0) - 180.0
    return a + diff * t


def make_material(name, base_color, roughness=0.58, metallic=0.0, emission=0.0):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*base_color, 1.0)
        bsdf.inputs["Roughness"].default_value = roughness
        if "Metallic" in bsdf.inputs:
            bsdf.inputs["Metallic"].default_value = metallic
        if emission > 0.0 and "Emission Strength" in bsdf.inputs:
            bsdf.inputs["Emission Color"].default_value = (*base_color, 1.0)
            bsdf.inputs["Emission Strength"].default_value = emission
    return mat


def assign_material(obj, mat):
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)


def add_box(name, size, location, mat, parent=None, rotation=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=location, rotation=rotation)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[1], size[2])
    assign_material(obj, mat)
    if parent is not None:
        obj.parent = parent
    return obj


def add_cylinder(name, radius, depth, location, mat, parent=None, rotation=(0.0, 0.0, 0.0), vertices=20):
    bpy.ops.mesh.primitive_cylinder_add(
        vertices=vertices,
        radius=radius,
        depth=depth,
        location=location,
        rotation=rotation,
    )
    obj = bpy.context.active_object
    obj.name = name
    try:
        bpy.ops.object.shade_smooth()
    except Exception:
        pass
    assign_material(obj, mat)
    if parent is not None:
        obj.parent = parent
    return obj


def add_sphere(name, radius, location, mat, parent=None, segments=20, rings=12):
    bpy.ops.mesh.primitive_uv_sphere_add(
        segments=segments,
        ring_count=rings,
        radius=radius,
        location=location,
    )
    obj = bpy.context.active_object
    obj.name = name
    try:
        bpy.ops.object.shade_smooth()
    except Exception:
        pass
    assign_material(obj, mat)
    if parent is not None:
        obj.parent = parent
    return obj


def resolve_engine(scene, wanted="eevee"):
    aliases = {
        "eevee": ["BLENDER_EEVEE_NEXT", "BLENDER_EEVEE", "BLENDER_WORKBENCH"],
        "workbench": ["BLENDER_WORKBENCH", "BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"],
        "cycles": ["CYCLES", "BLENDER_EEVEE_NEXT"],
    }
    candidates = aliases.get((wanted or "eevee").lower(), [wanted, "BLENDER_EEVEE_NEXT", "BLENDER_WORKBENCH"])
    for cand in candidates:
        try:
            scene.render.engine = cand
            return cand
        except Exception:
            continue
    return scene.render.engine


def setup_scene(previs):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene

    aspect = str(previs.get("aspect") or "16:9").strip()
    width, height = ASPECT_RESOLUTIONS.get(aspect, (1280, 720))
    fps = int(clamp(int(previs.get("fps") or 24), 12, 30))
    duration = float(clamp(float(previs.get("duration") or 5.0), 1.0, 15.0))

    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.fps = fps
    scene.render.fps_base = 1.0
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.film_transparent = False

    engine = resolve_engine(scene, previs.get("engine") or "eevee")
    if engine.startswith("BLENDER_EEVEE") and hasattr(scene, "eevee"):
        if hasattr(scene.eevee, "taa_render_samples"):
            scene.eevee.taa_render_samples = 8
        if hasattr(scene.eevee, "use_gtao"):
            scene.eevee.use_gtao = False
        if hasattr(scene.eevee, "use_raytracing"):
            scene.eevee.use_raytracing = False
    elif engine == "BLENDER_WORKBENCH":
        if hasattr(scene.display, "shading"):
            scene.display.shading.light = "STUDIO"
            scene.display.shading.color_type = "MATERIAL"

    # 深中性炭灰摄影棚背景，让高对比浅灰人偶与三点轮廓光极具剪影可读性
    world = bpy.data.worlds.new("PrevisWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.045, 0.052, 0.062, 1.0)
        bg.inputs["Strength"].default_value = 0.9
    scene.world = world

    # 色彩管理保持高对比清晰灰阶
    try:
        scene.view_settings.view_transform = "Standard"
        scene.view_settings.exposure = 0.15
    except Exception:
        pass

    return scene, width, height, fps, duration, engine


def setup_three_point_lighting(scene, center, preset="three_point"):
    """支持三点布光（three_point）/ 逆光轮廓（backlight_rim）/ 侧逆戏剧光（side_dramatic）。"""
    cx, cy, cz = center
    mode = str(preset or "three_point").strip().lower()

    def add_area_light(name, loc, target, energy, color, size):
        ldata = bpy.data.lights.new(name=name, type="AREA")
        ldata.energy = energy
        ldata.color = color
        ldata.size = size
        if hasattr(ldata, "spread"):
            ldata.spread = math.radians(105.0)
        lobj = bpy.data.objects.new(name=name, object_data=ldata)
        lobj.location = loc
        direction = Vector(target) - Vector(loc)
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(lobj)
        return lobj

    if mode == "backlight_rim":
        # 逆光轮廓：压低正面主光，拉高后方强轮廓光，突出剪影与边缘高光
        add_area_light("KeyLight", (cx + 4.4, cy - 4.8, cz + 4.6), (cx, cy, cz + 1.1), energy=110.0, color=(0.88, 0.92, 1.0), size=4.0)
        add_area_light("FillLight", (cx - 5.0, cy - 3.2, cz + 2.6), (cx, cy, cz + 1.0), energy=65.0, color=(0.70, 0.82, 1.0), size=4.8)
        add_area_light("RimLight", (cx, cy + 5.0, cz + 3.8), (cx, cy, cz + 1.2), energy=1650.0, color=(0.95, 0.98, 1.0), size=2.4)
        add_area_light("RimLightB", (cx + 3.2, cy + 4.4, cz + 3.0), (cx, cy, cz + 1.1), energy=680.0, color=(0.90, 0.96, 1.0), size=2.2)
    elif mode == "side_dramatic":
        # 侧逆戏剧光：强单侧硬主光 + 极弱冷补光 + 侧后勾边，明暗反差大
        add_area_light("KeyLight", (cx + 5.2, cy - 1.2, cz + 3.6), (cx, cy, cz + 1.1), energy=760.0, color=(1.0, 0.94, 0.86), size=1.8)
        add_area_light("FillLight", (cx - 5.4, cy - 2.6, cz + 2.4), (cx, cy, cz + 1.0), energy=55.0, color=(0.68, 0.80, 1.0), size=4.5)
        add_area_light("RimLight", (cx - 3.4, cy + 4.6, cz + 4.0), (cx, cy, cz + 1.2), energy=980.0, color=(0.85, 0.94, 1.0), size=2.2)
    else:
        # Key: 前右上方暖中性主光（均衡曝光，保留白模灰阶体块不过曝）
        add_area_light(
            "KeyLight",
            (cx + 4.4, cy - 4.8, cz + 4.8),
            (cx, cy, cz + 1.1),
            energy=410.0,
            color=(1.0, 0.98, 0.94),
            size=3.6,
        )
        # Fill: 左侧柔和冷调补光（保留立体暗部但不死黑）
        add_area_light(
            "FillLight",
            (cx - 5.2, cy - 3.0, cz + 2.8),
            (cx, cy, cz + 1.0),
            energy=180.0,
            color=(0.78, 0.88, 1.0),
            size=4.5,
        )
        # Rim: 后上方高能轮廓光（核心勾边，突出人偶肩颈与四肢剪影）
        add_area_light(
            "RimLight",
            (cx - 1.6, cy + 5.2, cz + 4.2),
            (cx, cy, cz + 1.2),
            energy=920.0,
            color=(0.90, 0.97, 1.0),
            size=2.8,
        )
        # 辅助右侧轻轮廓光，避免环绕运镜时背光面发平
        add_area_light(
            "RimLightB",
            (cx + 3.8, cy + 4.0, cz + 3.2),
            (cx, cy, cz + 1.1),
            energy=320.0,
            color=(0.95, 0.97, 1.0),
            size=2.6,
        )


def build_floor_grid(scene, mat_floor, mat_grid, mat_accent):
    """铺设深灰地面与 1m 空间参照网格，强化摄像机推拉摇移时的透视速度感。"""
    root = bpy.data.objects.new("Env_GridRoot", None)
    scene.collection.objects.link(root)

    add_box("Env_Floor", (28.0, 28.0, 0.06), (0.0, 0.0, -0.03), mat_floor, parent=root)

    extent = 10
    step = 1.0
    line_t = 0.018
    for i in range(-extent, extent + 1):
        coord = i * step
        m = mat_accent if i == 0 else mat_grid
        add_box(f"Grid_X_{i}", (extent * 2.0, line_t, 0.006), (0.0, coord, 0.004), m, parent=root)
        add_box(f"Grid_Y_{i}", (line_t, extent * 2.0, 0.006), (coord, 0.0, 0.004), m, parent=root)
    return root


def build_scene_environment(scene, scene_cfg):
    preset = str((scene_cfg or {}).get("preset") or "corridor").strip().lower()
    props = [str(p).strip().lower() for p in ((scene_cfg or {}).get("props") or []) if p]

    mat_floor = make_material("Mat_Floor", (0.10, 0.11, 0.13), roughness=0.72)
    mat_grid = make_material("Mat_Grid", (0.20, 0.22, 0.26), roughness=0.6)
    mat_grid_axis = make_material("Mat_GridAxis", (0.14, 0.56, 0.45), roughness=0.45, emission=0.25)
    mat_wall = make_material("Mat_Wall", (0.18, 0.19, 0.22), roughness=0.75)
    mat_prop = make_material("Mat_Prop", (0.30, 0.32, 0.36), roughness=0.55)
    mat_prop_hi = make_material("Mat_PropHi", (0.42, 0.45, 0.49), roughness=0.48)

    build_floor_grid(scene, mat_floor, mat_grid, mat_grid_axis)

    env_root = bpy.data.objects.new("Env_Preset", None)
    scene.collection.objects.link(env_root)

    if preset in ("corridor", "hallway"):
        # 长廊：两侧墙体与柱列 + 远处门洞，极易体现推镜与纵深
        add_box("Corridor_WallL", (0.22, 16.0, 3.4), (-2.6, 2.0, 1.7), mat_wall, parent=env_root)
        add_box("Corridor_WallR", (0.22, 16.0, 3.4), (2.6, 2.0, 1.7), mat_wall, parent=env_root)
        for y in (-4.0, -1.0, 2.0, 5.0, 8.0):
            add_box(f"Col_L_{y}", (0.32, 0.32, 3.4), (-2.38, y, 1.7), mat_prop, parent=env_root)
            add_box(f"Col_R_{y}", (0.32, 0.32, 3.4), (2.38, y, 1.7), mat_prop, parent=env_root)
            add_box(f"Beam_{y}", (5.2, 0.26, 0.22), (0.0, y, 3.3), mat_prop, parent=env_root)
        # 远端门框
        add_box("FarDoor_L", (1.6, 0.24, 3.4), (-1.8, 9.2, 1.7), mat_wall, parent=env_root)
        add_box("FarDoor_R", (1.6, 0.24, 3.4), (1.8, 9.2, 1.7), mat_wall, parent=env_root)
        add_box("FarDoor_Top", (2.0, 0.24, 1.1), (0.0, 9.2, 2.85), mat_wall, parent=env_root)

    elif preset in ("interior_rain", "interior", "cafe", "room"):
        # 雨夜室内 / 猫咖室内：后墙 + 大窗框 + 吧台 + 桌椅体块
        add_box("Room_BackWall", (11.0, 0.22, 3.6), (0.0, 4.8, 1.8), mat_wall, parent=env_root)
        add_box("Room_LeftWall", (0.22, 10.0, 3.6), (-4.6, 0.2, 1.8), mat_wall, parent=env_root)
        # 窗框竖棂（暗示室内窗景）
        for x in (-3.2, -2.0, -0.8):
            add_box(f"WinMullion_{x}", (0.08, 0.14, 2.4), (x, 4.65, 1.8), mat_prop_hi, parent=env_root)
        add_box("WinSill", (3.0, 0.22, 0.12), (-2.0, 4.65, 0.65), mat_prop_hi, parent=env_root)
        # 默认吧台（靠右后方，不挡中央人物走位）
        add_box("Cafe_Counter", (2.8, 0.72, 1.05), (2.2, 2.5, 0.525), mat_prop, parent=env_root)
        add_box("Cafe_CounterTop", (2.92, 0.82, 0.06), (2.2, 2.5, 1.08), mat_prop_hi, parent=env_root)

    elif preset in ("street", "alley", "outdoor"):
        # 街头 / 巷道：两侧高低建筑白模 + 路灯杆
        add_box("Bldg_L1", (2.6, 5.2, 5.5), (-4.2, 1.5, 2.75), mat_wall, parent=env_root)
        add_box("Bldg_L2", (2.8, 4.4, 7.2), (-4.4, 7.0, 3.6), mat_wall, parent=env_root)
        add_box("Bldg_R1", (2.6, 4.8, 4.6), (4.2, 2.0, 2.3), mat_wall, parent=env_root)
        add_box("Bldg_R2", (2.8, 5.0, 6.4), (4.4, 7.4, 3.2), mat_wall, parent=env_root)
        for y in (-1.5, 4.0):
            add_cylinder(f"LampPole_{y}", 0.05, 3.8, (2.6, y, 1.9), mat_prop_hi, parent=env_root)
            add_box(f"LampArm_{y}", (0.7, 0.08, 0.08), (2.25, y, 3.75), mat_prop_hi, parent=env_root)

    elif preset in ("rooftop", "terrace"):
        # 天台：矮女儿墙护栏 + 远景高楼天际线
        add_box("Roof_ParapetBack", (9.6, 0.26, 1.15), (0.0, 4.2, 0.575), mat_prop, parent=env_root)
        add_box("Roof_ParapetLeft", (0.26, 8.4, 1.15), (-4.7, 0.2, 0.575), mat_prop, parent=env_root)
        add_box("Roof_ParapetRight", (0.26, 8.4, 1.15), (4.7, 0.2, 0.575), mat_prop, parent=env_root)
        add_box("Roof_HVAC", (1.4, 1.0, 1.1), (-3.2, 2.8, 0.55), mat_prop_hi, parent=env_root)
        # 远景天际线体块
        for idx, (bx, by, bh, bw) in enumerate([(-6.5, 11.5, 9.0, 2.6), (-2.2, 13.0, 12.0, 3.0), (2.8, 12.2, 8.5, 2.4), (6.8, 11.0, 10.5, 2.8)]):
            add_box(f"Skyline_{idx}", (bw, 2.2, bh), (bx, by, bh / 2.0 - 2.0), mat_wall, parent=env_root)

    else:
        # stage / studio：简洁弧形参照柱
        for idx, (px, py) in enumerate([(-3.6, 4.2), (3.6, 4.2), (-4.5, 0.5), (4.5, 0.5)]):
            add_cylinder(f"StagePillar_{idx}", 0.16, 3.2, (px, py, 1.6), mat_prop, parent=env_root)

    # 额外道具槽（props 列表）
    if "counter" in props and preset not in ("interior_rain", "interior", "cafe", "room"):
        add_box("Prop_Counter", (2.4, 0.68, 1.02), (1.9, 1.8, 0.51), mat_prop, parent=env_root)
        add_box("Prop_CounterTop", (2.5, 0.78, 0.05), (1.9, 1.8, 1.045), mat_prop_hi, parent=env_root)
    if "doorway" in props and preset not in ("corridor", "hallway"):
        add_box("Prop_DoorL", (0.18, 0.22, 2.2), (-0.55, 3.6, 1.1), mat_prop_hi, parent=env_root)
        add_box("Prop_DoorR", (0.18, 0.22, 2.2), (0.55, 3.6, 1.1), mat_prop_hi, parent=env_root)
        add_box("Prop_DoorTop", (1.28, 0.22, 0.18), (0.0, 3.6, 2.25), mat_prop_hi, parent=env_root)
    if "table" in props:
        add_box("Prop_TableTop", (1.3, 0.75, 0.06), (-1.4, 1.2, 0.75), mat_prop_hi, parent=env_root)
        for lx in (-0.55, 0.55):
            for ly in (-0.30, 0.30):
                add_cylinder(f"Prop_TableLeg_{lx}_{ly}", 0.03, 0.74, (-1.4 + lx, 1.2 + ly, 0.37), mat_prop, parent=env_root)
    if "chair" in props:
        add_box("Prop_ChairSeat", (0.46, 0.46, 0.06), (-1.4, 0.45, 0.46), mat_prop, parent=env_root)
        add_box("Prop_ChairBack", (0.46, 0.06, 0.48), (-1.4, 0.25, 0.72), mat_prop, parent=env_root)
    if "desk" in props:
        add_box("Prop_Desk", (1.5, 0.72, 0.76), (0.0, 1.6, 0.38), mat_prop, parent=env_root)


class MannequinRig:
    """高辨识度分节灰模人偶（根在脚底 Z=0，默认朝向 +Y）。"""

    def __init__(self, scene, char_cfg, index=0):
        self.cfg = char_cfg
        self.cid = str(char_cfg.get("id") or f"char_{index + 1}")
        self.height = float(clamp(float(char_cfg.get("height") or 1.72), 1.35, 2.05))
        scale = self.height / 1.72

        # 角色 1 用亮高对比中性浅灰，角色 2 用略深一档冷灰，双人对峙时主体层次一目了然
        body_rgb = (0.76, 0.79, 0.83) if index % 2 == 0 else (0.50, 0.54, 0.60)
        joint_rgb = (0.34, 0.37, 0.42) if index % 2 == 0 else (0.26, 0.29, 0.34)
        visor_rgb = (0.14, 0.72, 0.58) if index % 2 == 0 else (0.86, 0.62, 0.22)

        mat_body = make_material(f"Mat_{self.cid}_Body", body_rgb, roughness=0.42)
        mat_joint = make_material(f"Mat_{self.cid}_Joint", joint_rgb, roughness=0.52)
        mat_visor = make_material(f"Mat_{self.cid}_Visor", visor_rgb, roughness=0.30, emission=0.35)

        self.root = bpy.data.objects.new(f"Char_{self.cid}_Root", None)
        scene.collection.objects.link(self.root)
        self.root.scale = (scale, scale, scale)

        # 骨盆枢纽（Z = 0.92）
        self.pelvis = bpy.data.objects.new(f"Char_{self.cid}_Pelvis", None)
        self.pelvis.parent = self.root
        self.pelvis.location = (0.0, 0.0, 0.92)
        scene.collection.objects.link(self.pelvis)
        add_box(f"{self.cid}_HipMesh", (0.30, 0.19, 0.14), (0.0, 0.0, 0.0), mat_joint, parent=self.pelvis)

        # 上身躯干（挂在骨盆上）
        self.torso = bpy.data.objects.new(f"Char_{self.cid}_Torso", None)
        self.torso.parent = self.pelvis
        self.torso.location = (0.0, 0.0, 0.08)
        scene.collection.objects.link(self.torso)
        add_box(f"{self.cid}_ChestMesh", (0.38, 0.22, 0.44), (0.0, 0.0, 0.24), mat_body, parent=self.torso)

        # 头部枢纽 + 面向标识条（清楚看出角色朝向 +Y）
        self.head = bpy.data.objects.new(f"Char_{self.cid}_Head", None)
        self.head.parent = self.torso
        self.head.location = (0.0, 0.0, 0.50)
        scene.collection.objects.link(self.head)
        add_cylinder(f"{self.cid}_Neck", 0.055, 0.09, (0.0, 0.0, 0.02), mat_joint, parent=self.head)
        add_sphere(f"{self.cid}_HeadMesh", 0.115, (0.0, 0.0, 0.15), mat_body, parent=self.head)
        # 正面眼部指示条，极易区分正脸/背影/转身角度
        add_box(f"{self.cid}_Visor", (0.14, 0.04, 0.032), (0.0, 0.105, 0.16), mat_visor, parent=self.head)

        # 左/右大臂与前臂
        self.arm_l, self.forearm_l = self._build_arm(scene, "L", -0.24, mat_body, mat_joint)
        self.arm_r, self.forearm_r = self._build_arm(scene, "R", 0.24, mat_body, mat_joint)

        # 左/右大腿与小腿
        self.leg_l, self.shin_l = self._build_leg(scene, "L", -0.105, mat_body, mat_joint)
        self.leg_r, self.shin_r = self._build_leg(scene, "R", 0.105, mat_body, mat_joint)

        self.start_pos = [float(v) for v in (char_cfg.get("startPos") or [0.0, 0.0, 0.0])[:3]]
        self.end_pos = [float(v) for v in (char_cfg.get("endPos") or self.start_pos)[:3]]
        self.start_yaw = float(char_cfg.get("startYawDeg") if char_cfg.get("startYawDeg") is not None else 0.0)
        self.end_yaw = float(char_cfg.get("endYawDeg") if char_cfg.get("endYawDeg") is not None else self.start_yaw)
        self.action_speed = float(clamp(float(char_cfg.get("actionSpeed") or 1.0), 0.4, 2.2))
        raw_actions = char_cfg.get("actions") or [{"t": 0.0, "pose": "stand_idle"}]
        self.actions = sorted(
            [{"t": float(a.get("t", 0.0)), "pose": str(a.get("pose") or "stand_idle").strip().lower()} for a in raw_actions],
            key=lambda x: x["t"],
        )

    def _build_arm(self, scene, side, x_offset, mat_body, mat_joint):
        upper = bpy.data.objects.new(f"Char_{self.cid}_Arm_{side}", None)
        upper.parent = self.torso
        upper.location = (x_offset, 0.0, 0.42)
        scene.collection.objects.link(upper)
        add_sphere(f"{self.cid}_Shoulder_{side}", 0.058, (0.0, 0.0, 0.0), mat_joint, parent=upper)
        add_cylinder(f"{self.cid}_UpperArm_{side}", 0.048, 0.28, (0.0, 0.0, -0.14), mat_body, parent=upper)

        fore = bpy.data.objects.new(f"Char_{self.cid}_Forearm_{side}", None)
        fore.parent = upper
        fore.location = (0.0, 0.0, -0.28)
        scene.collection.objects.link(fore)
        add_sphere(f"{self.cid}_Elbow_{side}", 0.045, (0.0, 0.0, 0.0), mat_joint, parent=fore)
        add_cylinder(f"{self.cid}_LowerArm_{side}", 0.040, 0.26, (0.0, 0.0, -0.13), mat_body, parent=fore)
        add_sphere(f"{self.cid}_Hand_{side}", 0.046, (0.0, 0.0, -0.28), mat_joint, parent=fore)
        return upper, fore

    def _build_leg(self, scene, side, x_offset, mat_body, mat_joint):
        thigh = bpy.data.objects.new(f"Char_{self.cid}_Leg_{side}", None)
        thigh.parent = self.pelvis
        thigh.location = (x_offset, 0.0, -0.05)
        scene.collection.objects.link(thigh)
        add_sphere(f"{self.cid}_HipJoint_{side}", 0.062, (0.0, 0.0, 0.0), mat_joint, parent=thigh)
        add_cylinder(f"{self.cid}_Thigh_{side}", 0.066, 0.40, (0.0, 0.0, -0.20), mat_body, parent=thigh)

        shin = bpy.data.objects.new(f"Char_{self.cid}_Shin_{side}", None)
        shin.parent = thigh
        shin.location = (0.0, 0.0, -0.42)
        scene.collection.objects.link(shin)
        add_sphere(f"{self.cid}_Knee_{side}", 0.052, (0.0, 0.0, 0.0), mat_joint, parent=shin)
        add_cylinder(f"{self.cid}_Calf_{side}", 0.052, 0.40, (0.0, 0.0, -0.20), mat_body, parent=shin)
        add_box(f"{self.cid}_Foot_{side}", (0.095, 0.22, 0.07), (0.0, 0.05, -0.42), mat_joint, parent=shin)
        return thigh, shin

    def _pose_values(self, pose_name, t, phase_t):
        """返回某一动作姿态在时刻 t 的关节欧拉角（弧度）与骨盆 Z 偏移。"""
        v = {
            "pelvis_z": 0.92,
            "torso_x": 0.0,
            "torso_z": 0.0,
            "head_x": 0.0,
            "head_z": 0.0,
            "arm_l_x": 0.06,
            "arm_l_y": 0.08,
            "fore_l_x": 0.14,
            "arm_r_x": 0.06,
            "arm_r_y": -0.08,
            "fore_r_x": 0.14,
            "leg_l_x": 0.0,
            "shin_l_x": 0.0,
            "leg_r_x": 0.0,
            "shin_r_x": 0.0,
        }
        breath = math.sin(t * 2.1) * 0.02

        if pose_name in ("stand_idle", "stand_back"):
            v["torso_x"] = breath
            v["arm_l_x"] = 0.05 + breath
            v["arm_r_x"] = 0.05 - breath

        elif pose_name in ("walk_forward", "walk"):
            w = t * 5.2
            s = math.sin(w)
            c = math.cos(w)
            v["pelvis_z"] = 0.91 + abs(s) * 0.04
            v["torso_x"] = 0.07
            v["torso_z"] = -s * 0.09
            v["leg_l_x"] = s * 0.52
            v["shin_l_x"] = -max(0.0, -c) * 0.62
            v["leg_r_x"] = -s * 0.52
            v["shin_r_x"] = -max(0.0, c) * 0.62
            v["arm_l_x"] = -s * 0.42
            v["fore_l_x"] = 0.24 + max(0.0, -s) * 0.22
            v["arm_r_x"] = s * 0.42
            v["fore_r_x"] = 0.24 + max(0.0, s) * 0.22

        elif pose_name in ("run_sprint", "run"):
            w = t * 9.5
            s = math.sin(w)
            c = math.cos(w)
            v["pelvis_z"] = 0.86 + abs(s) * 0.075
            v["torso_x"] = 0.28
            v["torso_z"] = -s * 0.16
            v["head_x"] = -0.14
            v["leg_l_x"] = s * 0.92
            v["shin_l_x"] = -max(0.0, -c) * 1.15 - 0.15
            v["leg_r_x"] = -s * 0.92
            v["shin_r_x"] = -max(0.0, c) * 1.15 - 0.15
            v["arm_l_x"] = -s * 0.85
            v["fore_l_x"] = 1.25
            v["arm_r_x"] = s * 0.85
            v["fore_r_x"] = 1.25

        elif pose_name in ("turn_around", "turn"):
            p = smoothstep(phase_t)
            v["torso_z"] = math.sin(p * math.pi) * 0.28
            v["head_z"] = math.sin(p * math.pi) * 0.22
            v["arm_l_y"] = 0.14 + math.sin(p * math.pi) * 0.12
            v["arm_r_y"] = -0.14 - math.sin(p * math.pi) * 0.12

        elif pose_name in ("raise_right_hand", "raise_hand", "point"):
            p = smoothstep(min(1.0, phase_t * 1.4))
            v["torso_x"] = 0.04 * p
            v["torso_z"] = -0.12 * p
            v["head_z"] = 0.08 * p
            v["arm_r_x"] = lerp(0.06, 1.55, p)
            v["arm_r_y"] = lerp(-0.08, -0.22, p)
            v["fore_r_x"] = lerp(0.14, 0.55, p)
            v["arm_l_x"] = 0.10
            v["fore_l_x"] = 0.25

        elif pose_name in ("sit_talk", "sit"):
            g = math.sin(t * 3.1)
            v["pelvis_z"] = 0.54
            v["torso_x"] = 0.08 + math.sin(t * 1.8) * 0.03
            v["head_x"] = math.sin(t * 2.6) * 0.06
            v["head_z"] = math.sin(t * 1.4) * 0.10
            v["leg_l_x"] = 1.42
            v["shin_l_x"] = -1.42
            v["leg_r_x"] = 1.38
            v["shin_r_x"] = -1.38
            v["arm_l_x"] = 0.45 + g * 0.18
            v["fore_l_x"] = 0.85 + g * 0.15
            v["arm_r_x"] = 0.52 - g * 0.22
            v["fore_r_x"] = 0.92 - g * 0.18

        elif pose_name in ("confront", "face_off"):
            pulse = math.sin(t * 2.4)
            v["pelvis_z"] = 0.90
            v["torso_x"] = 0.12 + pulse * 0.02
            v["torso_z"] = -0.16
            v["head_z"] = 0.14
            v["arm_r_x"] = 0.72 + pulse * 0.16
            v["arm_r_y"] = -0.16
            v["fore_r_x"] = 0.65 + pulse * 0.12
            v["arm_l_x"] = 0.25
            v["fore_l_x"] = 0.48
            v["leg_l_x"] = 0.18
            v["leg_r_x"] = -0.18
            v["shin_r_x"] = -0.14

        return v

    def apply_at(self, t, duration):
        frac = smoothstep(t / max(0.001, duration))
        pos = lerp_vec(self.start_pos, self.end_pos, frac)
        yaw_deg = lerp_angle_deg(self.start_yaw, self.end_yaw, frac)

        self.root.location = (pos.x, pos.y, pos.z)
        self.root.rotation_euler = Euler((0.0, 0.0, math.radians(yaw_deg)), "XYZ")

        # 找当前所在动作区间，在切换前后 0.45s 内做平滑过渡
        acts = self.actions
        cur_idx = 0
        for idx, a in enumerate(acts):
            if t >= a["t"]:
                cur_idx = idx
            else:
                break

        cur_a = acts[cur_idx]
        next_t = acts[cur_idx + 1]["t"] if cur_idx + 1 < len(acts) else duration
        span = max(0.25, next_t - cur_a["t"])
        phase_t = clamp((t - cur_a["t"]) / span, 0.0, 1.0)
        anim_t = t * self.action_speed
        vals = self._pose_values(cur_a["pose"], anim_t, clamp(phase_t * self.action_speed, 0.0, 1.0))

        if cur_idx > 0:
            prev_a = acts[cur_idx - 1]
            blend_dur = 0.45
            dt = t - cur_a["t"]
            if dt < blend_dur:
                w = smoothstep(dt / blend_dur)
                prev_vals = self._pose_values(prev_a["pose"], anim_t, 1.0)
                vals = {k: lerp(prev_vals[k], vals[k], w) for k in vals}

        self.pelvis.location.z = vals["pelvis_z"]
        self.torso.rotation_euler = Euler((vals["torso_x"], 0.0, vals["torso_z"]), "XYZ")
        self.head.rotation_euler = Euler((vals["head_x"], 0.0, vals["head_z"]), "XYZ")

        self.arm_l.rotation_euler = Euler((vals["arm_l_x"], vals["arm_l_y"], 0.0), "XYZ")
        self.forearm_l.rotation_euler = Euler((vals["fore_l_x"], 0.0, 0.0), "XYZ")
        self.arm_r.rotation_euler = Euler((vals["arm_r_x"], vals["arm_r_y"], 0.0), "XYZ")
        self.forearm_r.rotation_euler = Euler((vals["fore_r_x"], 0.0, 0.0), "XYZ")

        self.leg_l.rotation_euler = Euler((vals["leg_l_x"], 0.0, 0.0), "XYZ")
        self.shin_l.rotation_euler = Euler((vals["shin_l_x"], 0.0, 0.0), "XYZ")
        self.leg_r.rotation_euler = Euler((vals["leg_r_x"], 0.0, 0.0), "XYZ")
        self.shin_r.rotation_euler = Euler((vals["shin_r_x"], 0.0, 0.0), "XYZ")


def resolve_camera_endpoints(cam_cfg, chars):
    """根据 shotSize / moveType / anglePreset / moveScale 与显式 startPos/endPos/lookAt 推导平滑运镜起止点。"""
    cam_cfg = cam_cfg or {}
    shot_size = str(cam_cfg.get("shotSize") or "medium_shot").strip().lower()
    move_type = str(cam_cfg.get("moveType") or "dolly_in").strip().lower()
    angle_preset = str(cam_cfg.get("anglePreset") or "eye_level").strip().lower()
    easing = str(cam_cfg.get("easing") or "smoothstep").strip().lower()
    move_scale = float(clamp(float(cam_cfg.get("moveScale") or 1.0), 0.3, 2.0))
    roll_deg = float(clamp(float(cam_cfg.get("rollDeg") or 0.0), -30.0, 30.0))
    default_dist, default_lens = SHOT_SIZE_DIST.get(shot_size, (3.4, 35.0))
    focal = float(clamp(float(cam_cfg.get("focalLengthMm") or default_lens), 18.0, 135.0))

    # 默认目标看第一角色中点高度
    if cam_cfg.get("lookAt") and len(cam_cfg["lookAt"]) >= 3:
        look_at = Vector([float(v) for v in cam_cfg["lookAt"][:3]])
    elif chars:
        c0 = chars[0]
        mid = lerp_vec(c0.start_pos, c0.end_pos, 0.5)
        look_at = Vector((mid.x, mid.y, 1.32))
    else:
        look_at = Vector((0.0, 0.4, 1.32))

    has_start = isinstance(cam_cfg.get("startPos"), list) and len(cam_cfg["startPos"]) >= 3
    has_end = isinstance(cam_cfg.get("endPos"), list) and len(cam_cfg["endPos"]) >= 3

    if has_start and has_end:
        start_pos = Vector([float(v) for v in cam_cfg["startPos"][:3]])
        end_pos = Vector([float(v) for v in cam_cfg["endPos"][:3]])
    else:
        base_z = 1.48
        side_x = 0.0
        dist_mul = 1.0
        if angle_preset == "low_angle":
            base_z = 0.65
        elif angle_preset == "high_angle":
            base_z = 2.85
        elif angle_preset == "top_down":
            base_z = max(4.2, default_dist * 1.15)
            dist_mul = 0.18
        elif angle_preset == "ots":
            base_z = 1.56
            side_x = 0.68
            dist_mul = 0.85

        eff_dist = default_dist * dist_mul
        if move_type == "static":
            start_pos = Vector((look_at.x + side_x, look_at.y - eff_dist, base_z))
            end_pos = start_pos.copy()
        elif move_type == "dolly_in":
            d0 = eff_dist * (1.0 + 0.28 * move_scale)
            d1 = max(0.6, eff_dist * (1.0 - 0.28 * move_scale))
            start_pos = Vector((look_at.x + side_x, look_at.y - d0, base_z + 0.05))
            end_pos = Vector((look_at.x + side_x, look_at.y - d1, base_z))
        elif move_type == "dolly_out":
            d0 = max(0.6, eff_dist * (1.0 - 0.28 * move_scale))
            d1 = eff_dist * (1.0 + 0.32 * move_scale)
            start_pos = Vector((look_at.x + side_x, look_at.y - d0, base_z))
            end_pos = Vector((look_at.x + side_x, look_at.y - d1, base_z + 0.10))
        elif move_type in ("pan_left", "pan_right"):
            start_pos = Vector((look_at.x + side_x, look_at.y - eff_dist, base_z))
            end_pos = start_pos.copy()
        elif move_type == "track_side":
            span = 1.6 * move_scale
            start_pos = Vector((look_at.x + side_x - span, look_at.y - eff_dist, base_z))
            end_pos = Vector((look_at.x + side_x + span, look_at.y - eff_dist, base_z))
        else:  # dolly_orbit
            start_pos = Vector((look_at.x + side_x - 0.35 * move_scale, look_at.y - eff_dist * (1.0 + 0.18 * move_scale), base_z))
            end_pos = Vector((look_at.x + side_x + 1.45 * move_scale, look_at.y - max(0.6, eff_dist * (1.0 - 0.22 * move_scale)), base_z + 0.08))

    return start_pos, end_pos, look_at, focal, move_type, easing, move_scale, roll_deg


def update_camera(cam_obj, start_pos, end_pos, look_at, move_type, frac, easing="smoothstep", move_scale=1.0, roll_deg=0.0):
    p = ease_value(frac, easing)
    if move_type == "dolly_orbit":
        # 弧形推进环绕，确保轨迹自然不穿人
        v0 = start_pos - look_at
        v1 = end_pos - look_at
        r0 = math.hypot(v0.x, v0.y)
        r1 = math.hypot(v1.x, v1.y)
        a0 = math.atan2(v0.y, v0.x)
        a1 = math.atan2(v1.y, v1.x)
        da = ((a1 - a0 + math.pi) % (2.0 * math.pi)) - math.pi
        if abs(da) < 0.15:
            da = math.radians(32.0 * move_scale)
        r = lerp(r0, r1, p)
        ang = a0 + da * p
        z = lerp(start_pos.z, end_pos.z, p)
        loc = Vector((look_at.x + r * math.cos(ang), look_at.y + r * math.sin(ang), z))
        aim = look_at
    elif move_type == "pan_left":
        loc = lerp_vec(start_pos, end_pos, p)
        aim = look_at + Vector((lerp(1.25 * move_scale, -1.25 * move_scale, p), 0.0, 0.0))
    elif move_type == "pan_right":
        loc = lerp_vec(start_pos, end_pos, p)
        aim = look_at + Vector((lerp(-1.25 * move_scale, 1.25 * move_scale, p), 0.0, 0.0))
    else:
        loc = lerp_vec(start_pos, end_pos, p)
        aim = look_at

    cam_obj.location = loc
    direction = aim - loc
    if direction.length > 1e-4:
        quat = direction.to_track_quat("-Z", "Y")
        if abs(roll_deg) > 1e-3:
            from mathutils import Quaternion
            roll_q = Quaternion((0.0, 0.0, 1.0), math.radians(roll_deg))
            quat = quat @ roll_q
        cam_obj.rotation_euler = quat.to_euler()


def resolve_ffmpeg(explicit=None):
    if explicit and os.path.exists(explicit):
        return explicit
    for cand in (
        os.environ.get("FFMPEG_PATH"),
        "/opt/homebrew/opt/ffmpeg-full/bin/ffmpeg",
        "/opt/homebrew/bin/ffmpeg",
        "/usr/local/bin/ffmpeg",
        "/usr/bin/ffmpeg",
        shutil.which("ffmpeg"),
    ):
        if cand and os.path.exists(cand):
            return cand
    return "ffmpeg"


def encode_mp4(ffmpeg_bin, frames_dir, fps, out_mp4):
    os.makedirs(os.path.dirname(os.path.abspath(out_mp4)), exist_ok=True)
    cmd = [
        ffmpeg_bin,
        "-y",
        "-framerate",
        str(fps),
        "-i",
        os.path.join(frames_dir, "%04d.png"),
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "22",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        out_mp4,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg 编码失败：{res.stderr[-800:]}")


def parse_args(argv):
    parser = argparse.ArgumentParser(description="Blender 4.5 Whitebox Previs Renderer")
    parser.add_argument("--input", "-i", help="Previs JSON 文件路径")
    parser.add_argument("--output", "-o", help="输出 MP4 路径（可选；若提供则自动调用 ffmpeg 编码）")
    parser.add_argument("--frames-dir", help="PNG 帧序列输出目录")
    parser.add_argument("--thumb", help="输出首帧/代表帧缩略图路径（jpg）")
    parser.add_argument("--ffmpeg", help="ffmpeg 可执行文件路径")
    parser.add_argument("positional", nargs="*", help="兼容位置参数：<input.json> [output.mp4]")
    args = parser.parse_args(argv)
    if not args.input and args.positional:
        args.input = args.positional[0]
    if not args.output and len(args.positional) >= 2:
        args.output = args.positional[1]
    if not args.input:
        raise ValueError("必须通过 --input 提供 Previs JSON 文件路径")
    return args


def run(args):
    with open(args.input, "r", encoding="utf-8") as fh:
        previs = json.load(fh)

    scene, width, height, fps, duration, engine = setup_scene(previs)
    build_scene_environment(scene, previs.get("scene") or {})

    raw_chars = previs.get("characters") or []
    if not raw_chars:
        raw_chars = [
            {
                "id": "char_1",
                "name": "主角",
                "startPos": [0.0, 0.0, 0.0],
                "endPos": [0.0, 0.6, 0.0],
                "startYawDeg": 180.0,
                "endYawDeg": 0.0,
                "actions": [{"t": 0.0, "pose": "stand_idle"}],
            }
        ]
    rigs = [MannequinRig(scene, cfg, idx) for idx, cfg in enumerate(raw_chars[:4])]

    # 场景中心（给布光对焦）
    center_x = sum((r.start_pos[0] + r.end_pos[0]) * 0.5 for r in rigs) / max(1, len(rigs))
    center_y = sum((r.start_pos[1] + r.end_pos[1]) * 0.5 for r in rigs) / max(1, len(rigs))
    lighting_preset = (previs.get("scene") or {}).get("lightingPreset") or "three_point"
    setup_three_point_lighting(scene, (center_x, center_y, 0.0), lighting_preset)

    # 摄像机
    cam_data = bpy.data.cameras.new("PrevisCam")
    start_pos, end_pos, look_at, focal, move_type, easing, move_scale, roll_deg = resolve_camera_endpoints(
        previs.get("camera") or {}, rigs
    )
    cam_data.lens = focal
    cam_data.clip_start = 0.05
    cam_data.clip_end = 150.0
    cam_obj = bpy.data.objects.new("PrevisCam", cam_data)
    scene.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    total_frames = max(2, int(round(duration * fps)))
    temp_dir = None
    frames_dir = args.frames_dir
    if not frames_dir:
        temp_dir = tempfile.mkdtemp(prefix="whitebox_previs_frames_")
        frames_dir = temp_dir
    os.makedirs(frames_dir, exist_ok=True)

    emit(
        {
            "type": "start",
            "engine": engine,
            "width": width,
            "height": height,
            "fps": fps,
            "duration": duration,
            "totalFrames": total_frames,
        }
    )

    try:
        for frame_idx in range(total_frames):
            frac = frame_idx / max(1, total_frames - 1)
            t = frac * duration
            for rig in rigs:
                rig.apply_at(t, duration)
            update_camera(cam_obj, start_pos, end_pos, look_at, move_type, frac, easing, move_scale, roll_deg)
            scene.frame_set(frame_idx + 1)
            out_png = os.path.join(frames_dir, f"{frame_idx:04d}.png")
            scene.render.filepath = out_png
            bpy.ops.render.render(write_still=True)
            if frame_idx == 0 or (frame_idx + 1) % max(1, fps // 2) == 0 or frame_idx == total_frames - 1:
                emit({"type": "progress", "frame": frame_idx + 1, "total": total_frames})

        ffmpeg_bin = resolve_ffmpeg(args.ffmpeg)
        if args.output:
            encode_mp4(ffmpeg_bin, frames_dir, fps, args.output)

        if args.thumb:
            os.makedirs(os.path.dirname(os.path.abspath(args.thumb)), exist_ok=True)
            pick_idx = min(total_frames - 1, max(0, int(total_frames * 0.25)))
            src_png = os.path.join(frames_dir, f"{pick_idx:04d}.png")
            if os.path.exists(src_png):
                subprocess.run(
                    [ffmpeg_bin, "-y", "-i", src_png, "-q:v", "3", args.thumb],
                    capture_output=True,
                    timeout=30,
                )

        emit(
            {
                "type": "done",
                "frames": total_frames,
                "width": width,
                "height": height,
                "fps": fps,
                "duration": duration,
                "engine": engine,
                "output": args.output or "",
                "thumb": args.thumb or "",
            }
        )
    finally:
        if temp_dir and os.path.isdir(temp_dir):
            shutil.rmtree(temp_dir, ignore_errors=True)


def main():
    argv = sys.argv
    user_args = argv[argv.index("--") + 1 :] if "--" in argv else []
    try:
        args = parse_args(user_args)
        run(args)
    except Exception as exc:
        emit(
            {
                "type": "error",
                "message": str(exc),
                "traceback": traceback.format_exc()[-3000:],
            }
        )
        sys.exit(1)


if __name__ == "__main__":
    main()
