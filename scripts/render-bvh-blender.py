#!/usr/bin/env python3
"""Blender 4.5 无头批量渲染 CMU BVH 动捕为 16:9 武术白模参考视频。

用法：
  blender --background --factory-startup --python-exit-code 1 \
          --python scripts/render-bvh-blender.py -- \
          --bvh /path/to/action.bvh \
          --output /path/to/out.mp4 \
          --poster /path/to/out.jpg \
          [--max-seconds 5.0] [--fps 24] [--ffmpeg ffmpeg]
"""

import argparse
import math
import os
import shutil
import subprocess
import sys
import tempfile

import bpy
from mathutils import Vector, Matrix


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    p = argparse.ArgumentParser()
    p.add_argument("--bvh", required=True)
    p.add_argument("--output", required=True)
    p.add_argument("--poster", required=True)
    p.add_argument("--max-seconds", type=float, default=5.0)
    p.add_argument("--fps", type=int, default=24)
    p.add_argument("--width", type=int, default=1280)
    p.add_argument("--height", type=int, default=720)
    p.add_argument("--ffmpeg", default="ffmpeg")
    return p.parse_args(argv)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def make_material(name, color, roughness=0.45, metallic=0.05):
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (*color, 1.0)
        bsdf.inputs["Roughness"].default_value = roughness
        bsdf.inputs["Metallic"].default_value = metallic
    return mat


def setup_world_and_lights():
    scene = bpy.context.scene
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.09, 0.10, 0.13, 1.0)
        bg.inputs["Strength"].default_value = 0.7

    # Key light
    key_data = bpy.data.lights.new("KeyLight", type="AREA")
    key_data.energy = 320.0
    key_data.size = 4.0
    key_obj = bpy.data.objects.new("KeyLight", key_data)
    bpy.context.collection.objects.link(key_obj)
    key_obj.location = (4.0, -4.5, 5.5)
    key_obj.rotation_euler = (math.radians(48), 0.0, math.radians(40))

    # Fill light
    fill_data = bpy.data.lights.new("FillLight", type="AREA")
    fill_data.energy = 110.0
    fill_data.size = 5.0
    fill_data.color = (0.82, 0.90, 1.0)
    fill_obj = bpy.data.objects.new("FillLight", fill_data)
    bpy.context.collection.objects.link(fill_obj)
    fill_obj.location = (-4.5, -2.5, 3.0)
    fill_obj.rotation_euler = (math.radians(65), 0.0, math.radians(-60))

    # Rim light
    rim_data = bpy.data.lights.new("RimLight", type="AREA")
    rim_data.energy = 260.0
    rim_data.size = 3.5
    rim_data.color = (1.0, 0.95, 0.88)
    rim_obj = bpy.data.objects.new("RimLight", rim_data)
    bpy.context.collection.objects.link(rim_obj)
    rim_obj.location = (-2.0, 5.0, 4.2)
    rim_obj.rotation_euler = (math.radians(125), 0.0, math.radians(20))


def create_ground_grid(floor_z=0.0):
    # Main studio floor
    bpy.ops.mesh.primitive_plane_add(size=24.0, location=(0.0, 0.0, floor_z))
    floor = bpy.context.active_object
    floor.name = "StudioFloor"
    floor_mat = make_material("FloorMat", (0.14, 0.15, 0.18), roughness=0.85, metallic=0.0)
    floor.data.materials.append(floor_mat)

    # Subtle grid lines for spatial reference
    grid_mat = make_material("GridMat", (0.28, 0.31, 0.37), roughness=0.6, metallic=0.0)
    for i in range(-6, 7):
        # X line
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(0.0, float(i), floor_z + 0.002))
        lx = bpy.context.active_object
        lx.scale = (12.0, 0.015, 0.003)
        lx.data.materials.append(grid_mat)
        # Y line
        bpy.ops.mesh.primitive_cube_add(size=1.0, location=(float(i), 0.0, floor_z + 0.002))
        ly = bpy.context.active_object
        ly.scale = (0.015, 12.0, 0.003)
        ly.data.materials.append(grid_mat)


def build_mannequin_on_armature(arm_obj):
    """在每根骨骼上挂接干净的白模胶囊/关节球，形成高对比度动作白模人偶。"""
    body_mat = make_material("MannequinWhite", (0.86, 0.87, 0.89), roughness=0.38, metallic=0.02)
    joint_mat = make_material("MannequinJoint", (0.42, 0.46, 0.54), roughness=0.45, metallic=0.1)
    head_mat = make_material("MannequinHead", (0.92, 0.92, 0.94), roughness=0.32, metallic=0.02)

    bpy.context.view_layer.objects.active = arm_obj
    arm_data = arm_obj.data

    # Compute typical bone length to normalize limb radius
    lengths = [b.length for b in arm_data.bones if b.length > 1e-4]
    median_len = sorted(lengths)[len(lengths) // 2] if lengths else 0.2
    base_r = max(median_len * 0.16, 0.025)

    for bone in arm_data.bones:
        blen = bone.length
        if blen < 1e-4:
            continue
        bname = bone.name.lower()

        # Joint sphere at bone head
        bpy.ops.mesh.primitive_uv_sphere_add(segments=12, ring_count=8, radius=base_r * 1.08)
        j = bpy.context.active_object
        j.name = f"Joint_{bone.name}"
        j.data.materials.append(joint_mat)
        j.parent = arm_obj
        j.parent_type = "BONE"
        j.parent_bone = bone.name
        # In BONE parenting, local origin is at bone tail, so offset -blen along Y puts it at bone head
        j.location = (0.0, -blen, 0.0)

        # Limb segment
        is_head = "head" in bname
        is_torso = any(k in bname for k in ("spine", "chest", "thorax", "hips", "pelvis", "back"))
        if is_head:
            bpy.ops.mesh.primitive_uv_sphere_add(segments=16, ring_count=12, radius=max(blen * 0.65, base_r * 2.2))
            limb = bpy.context.active_object
            limb.data.materials.append(head_mat)
            limb.location = (0.0, -blen * 0.45, 0.0)
        else:
            radius = base_r * (1.75 if is_torso else 0.92)
            bpy.ops.mesh.primitive_cylinder_add(vertices=14, radius=radius, depth=blen)
            limb = bpy.context.active_object
            limb.data.materials.append(body_mat)
            # Cylinder default axis is Z; align to bone Y axis
            limb.rotation_euler = (math.radians(90.0), 0.0, 0.0)
            limb.location = (0.0, -blen * 0.5, 0.0)

        limb.name = f"Limb_{bone.name}"
        limb.parent = arm_obj
        limb.parent_type = "BONE"
        limb.parent_bone = bone.name


def compute_armature_bounds(arm_obj, sample_frames):
    scene = bpy.context.scene
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    centers = []
    for f in sample_frames:
        scene.frame_set(f)
        bpy.context.view_layer.update()
        fmin = Vector((1e9, 1e9, 1e9))
        fmax = Vector((-1e9, -1e9, -1e9))
        for pb in arm_obj.pose.bones:
            for pt in (pb.head, pb.tail):
                w = arm_obj.matrix_world @ pt
                for idx in range(3):
                    mins[idx] = min(mins[idx], w[idx])
                    maxs[idx] = max(maxs[idx], w[idx])
                    fmin[idx] = min(fmin[idx], w[idx])
                    fmax[idx] = max(fmax[idx], w[idx])
        centers.append((fmin + fmax) * 0.5)
    return mins, maxs, centers


def setup_camera(mins, maxs, centers):
    scene = bpy.context.scene
    center = (mins + maxs) * 0.5
    size = maxs - mins
    char_height = max(size.z, 1.2)
    span = max(size.x, size.y, char_height)
    dist = max(span * 1.45, char_height * 2.35, 3.4)

    # Target empty at character center
    target = bpy.data.objects.new("CamTarget", None)
    bpy.context.collection.objects.link(target)
    target.location = (center.x, center.y, mins.z + char_height * 0.52)

    cam_data = bpy.data.cameras.new("MainCamera")
    cam_data.lens = 38.0
    cam_obj = bpy.data.objects.new("MainCamera", cam_data)
    bpy.context.collection.objects.link(cam_obj)
    # 3/4 front-right angle for clear martial arts silhouette
    cam_obj.location = (
        center.x + dist * 0.62,
        center.y - dist * 0.82,
        mins.z + char_height * 0.68 + dist * 0.16,
    )

    track = cam_obj.constraints.new(type="TRACK_TO")
    track.target = target
    track.track_axis = "TRACK_NEGATIVE_Z"
    track.up_axis = "UP_Y"

    scene.camera = cam_obj
    return cam_obj


def configure_render(width, height, fps):
    scene = bpy.context.scene
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    if "BLENDER_EEVEE_NEXT" in engines:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
        scene.eevee.taa_render_samples = 8
    elif "BLENDER_EEVEE" in engines:
        scene.render.engine = "BLENDER_EEVEE"
        scene.eevee.taa_render_samples = 8
    else:
        scene.render.engine = "BLENDER_WORKBENCH"

    scene.render.resolution_x = width
    scene.render.resolution_y = height
    scene.render.resolution_percentage = 100
    scene.render.fps = fps
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.view_settings.view_transform = "Standard"


def main():
    args = parse_args()
    clear_scene()

    # Import BVH with automatic CMU scale (CMU BVH is in inches/decimeters ~0.056 -> ~1.7m height)
    bpy.ops.import_anim.bvh(
        filepath=args.bvh,
        global_scale=0.056,
        use_fps_scale=True,
        update_scene_fps=False,
        update_scene_duration=True,
    )

    arm_obj = next((o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None)
    if arm_obj is None:
        raise RuntimeError(f"No armature imported from {args.bvh}")

    scene = bpy.context.scene
    scene.render.fps = args.fps

    # Determine frame range from action
    f_start = 1
    f_end = int(scene.frame_end)
    if arm_obj.animation_data and arm_obj.animation_data.action:
        r0, r1 = arm_obj.animation_data.action.frame_range
        f_start = max(1, int(math.floor(r0)))
        f_end = max(f_start + 12, int(math.ceil(r1)))

    max_frames = max(24, int(round(args.max_seconds * args.fps)))
    if f_end - f_start + 1 > max_frames:
        f_end = f_start + max_frames - 1

    # Normalize armature height to ~1.75m and place feet on Z=0
    sample_step = max(1, (f_end - f_start) // 12)
    sample_frames = list(range(f_start, f_end + 1, sample_step))
    mins, maxs, _ = compute_armature_bounds(arm_obj, sample_frames)
    raw_h = max(maxs.z - mins.z, 0.1)
    if raw_h < 0.8 or raw_h > 3.0:
        scale_fix = 1.75 / raw_h
        arm_obj.scale = (arm_obj.scale.x * scale_fix, arm_obj.scale.y * scale_fix, arm_obj.scale.z * scale_fix)
        bpy.context.view_layer.update()
        mins, maxs, _ = compute_armature_bounds(arm_obj, sample_frames)

    # Shift so lowest point sits on Z=0 and X/Y centered at origin
    cx = (mins.x + maxs.x) * 0.5
    cy = (mins.y + maxs.y) * 0.5
    arm_obj.location.x -= cx
    arm_obj.location.y -= cy
    arm_obj.location.z -= mins.z
    bpy.context.view_layer.update()

    mins, maxs, centers = compute_armature_bounds(arm_obj, sample_frames)

    build_mannequin_on_armature(arm_obj)
    setup_world_and_lights()
    create_ground_grid(floor_z=0.0)
    setup_camera(mins, maxs, centers)
    configure_render(args.width, args.height, args.fps)

    scene.frame_start = f_start
    scene.frame_end = f_end

    tmp_dir = tempfile.mkdtemp(prefix="bvh_render_")
    try:
        scene.render.filepath = os.path.join(tmp_dir, "frame_")
        bpy.ops.render.render(animation=True)

        # Encode H.264 MP4 with faststart for Range 206 streaming
        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        os.makedirs(os.path.dirname(os.path.abspath(args.poster)), exist_ok=True)

        frame_pattern = os.path.join(tmp_dir, "frame_%04d.png")
        cmd = [
            args.ffmpeg,
            "-y",
            "-framerate",
            str(args.fps),
            "-start_number",
            str(f_start),
            "-i",
            frame_pattern,
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "fast",
            "-crf",
            "23",
            "-movflags",
            "+faststart",
            args.output,
        ]
        subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        # Extract poster from ~25% into the clip (more dynamic pose than frame 1)
        poster_frame = f_start + max(0, int((f_end - f_start) * 0.25))
        poster_src = os.path.join(tmp_dir, f"frame_{poster_frame:04d}.png")
        if not os.path.exists(poster_src):
            poster_src = os.path.join(tmp_dir, f"frame_{f_start:04d}.png")
        subprocess.run(
            [args.ffmpeg, "-y", "-i", poster_src, "-q:v", "3", args.poster],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        print(f"RENDER_OK output={args.output} frames={f_end - f_start + 1} fps={args.fps}")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    main()
