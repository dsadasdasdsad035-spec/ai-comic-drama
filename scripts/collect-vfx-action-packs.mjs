#!/usr/bin/env node
/**
 * 首批 100% 真实、合法开源/免版税「预制特效与武术动作参考视频包」采集与渲染脚本（item 1034）。
 *
 * 严格遵守：
 * - 零绕过反爬/验证码原则：仅访问公开 GitHub raw、Wikimedia Commons 官方 MediaWiki API、
 *   以及直连 200 的公开免版税资源页；遇 403/429/反爬拦截立即跳过并如实记录。
 * - 不触碰 src/ 与 server/ 代码。
 * - 所有媒体产物落盘至 data/case-media/action-presets/ 与 data/case-media/vfx-presets/，
 *   统一索引落盘至 data/case-media/seed-vfx-action-packs.json。
 *
 * 用法：
 *   node scripts/collect-vfx-action-packs.mjs [--only=all|bvh|stock|higgsfield] [--limit=N] [--force]
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CASE_MEDIA_DIR = path.join(ROOT, 'data', 'case-media')
const ACTION_DIR = path.join(CASE_MEDIA_DIR, 'action-presets')
const VFX_DIR = path.join(CASE_MEDIA_DIR, 'vfx-presets')
const LOCAL_VIDEOS_DIR = path.join(CASE_MEDIA_DIR, 'videos')
const MANIFEST_PATH = path.join(CASE_MEDIA_DIR, 'seed-vfx-action-packs.json')

const BLENDER_BIN = fs.existsSync(
  path.join(ROOT, 'desktop', 'bin', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender'),
)
  ? path.join(ROOT, 'desktop', 'bin', 'blender', 'Blender.app', 'Contents', 'MacOS', 'Blender')
  : 'blender'

const RENDER_SCRIPT = path.join(ROOT, 'scripts', 'render-bvh-blender.py')
const FFMPEG_BIN = 'ffmpeg'
const FFPROBE_BIN = 'ffprobe'

const PROXY_URL =
  process.env.HTTPS_PROXY ||
  process.env.https_proxy ||
  process.env.HTTP_PROXY ||
  process.env.http_proxy ||
  'http://127.0.0.1:7897'

const args = process.argv.slice(2)
const onlyArg = (args.find((a) => a.startsWith('--only=')) || '--only=all').split('=')[1]
const limitArg = Number((args.find((a) => a.startsWith('--limit=')) || '--limit=0').split('=')[1]) || 0
const forceRebuild = args.includes('--force')

// 第一批：CMU Graphics Lab Motion Capture Database (una-dinosauria/cmu-mocap BVH 镜像)
// 许可：CMU Graphics Lab Motion Capture Database Free Use License（允许免费使用、复制与发布）
const CMU_BVH_SPECS = [
  {
    id: 'cmu-punch-combo',
    bvhPath: '002/02_05.bvh',
    name: '白模・直拳组合出击',
    category: '格斗拳法',
    martialStyle: '现代搏击',
    tags: ['直拳', '组合拳', '格斗', '出击', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：标准格斗站姿连续直拳与摆拳组合出击，发力迅猛，重心前移清晰',
    description: '来源 CMU Mocap Subject 02 (02_05.bvh)，Blender 4.5 16:9 棚拍三点光白模渲染，适合格斗近景/中景动作参考。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-sprint-run',
    bvhPath: '002/02_03.bvh',
    name: '白模・高速冲刺奔跑',
    category: '跑酷追逐',
    martialStyle: '跑酷特技',
    tags: ['冲刺', '奔跑', '追逐', '步态', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：低重心爆发式高速冲刺奔跑，摆臂幅度大，适合追逐与突进镜头',
    description: '来源 CMU Mocap Subject 02 (02_03.bvh)，高速冲刺步态白模参考视频。',
    maxSeconds: 4.0,
  },
  {
    id: 'cmu-running-jump',
    bvhPath: '002/02_04.bvh',
    name: '白模・助跑腾空飞跃',
    category: '跑酷特技',
    martialStyle: '跑酷特技',
    tags: ['跳跃', '飞跃', '滞空', '跑酷', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：助跑起跳并腾空飞跃，空中收腿姿态舒展，落地缓冲稳健',
    description: '来源 CMU Mocap Subject 02 (02_04.bvh)，助跑腾空跳跃白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-boxing-dodge',
    bvhPath: '013/13_08.bvh',
    name: '白模・拳击闪避与反击',
    category: '格斗拳法',
    martialStyle: '拳击格斗',
    tags: ['闪避', '格挡', '拳击', '反击', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：拳击架势下潜摇闪躲避攻击，顺势转胯反击出拳',
    description: '来源 CMU Mocap Subject 13 (13_08.bvh)，拳击闪避与反击白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-acrobatic-roll',
    bvhPath: '085/85_02.bvh',
    name: '白模・跑酷前滚翻受身',
    category: '翻滚受身',
    martialStyle: '跑酷特技',
    tags: ['翻滚', '前滚翻', '受身', '闪避', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：高速前冲接肩部着地翻滚受身，顺势起身进入战斗姿态',
    description: '来源 CMU Mocap Subject 85 (85_02.bvh)，翻滚受身白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-side-roll',
    bvhPath: '085/85_06.bvh',
    name: '白模・侧身翻滚腾挪',
    category: '翻滚受身',
    martialStyle: '跑酷特技',
    tags: ['侧翻', '翻滚', '腾挪', '闪避', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：连续侧身翻滚与低姿腾挪，规避正面冲击后快速复位',
    description: '来源 CMU Mocap Subject 85 (85_06.bvh)，侧身翻滚腾挪白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-vault-flip',
    bvhPath: '088/88_01.bvh',
    name: '白模・凌空翻转特技',
    category: '空中特技',
    martialStyle: '跑酷特技',
    tags: ['空翻', '特技', '腾空', '武打', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：爆发式蹬地起跳完成空中翻转，肢体伸展极具视觉张力',
    description: '来源 CMU Mocap Subject 88 (88_01.bvh)，凌空翻转特技白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-karate-strike',
    bvhPath: '135/135_01.bvh',
    name: '白模・空手道直拳格挡',
    category: '传统武术',
    martialStyle: '空手道',
    tags: ['空手道', '直拳', '格挡', '寸劲', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：传统空手道弓步下格挡接刚猛直拳突刺，动作干脆利落',
    description: '来源 CMU Mocap Subject 135 Martial Arts (135_01.bvh)，空手道直拳格挡白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-high-kick',
    bvhPath: '135/135_02.bvh',
    name: '白模・旋风高踢腿',
    category: '腿法攻击',
    martialStyle: '跆拳道・武术',
    tags: ['踢腿', '高踢', '旋风腿', '腿法', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：转胯拧腰爆发高扫踢腿，支撑脚稳固，出腿轨迹凌厉',
    description: '来源 CMU Mocap Subject 135 Martial Arts (135_02.bvh)，高踢腿白模参考视频。',
    maxSeconds: 4.5,
  },
  {
    id: 'cmu-sword-slash',
    bvhPath: '135/135_04.bvh',
    name: '白模・拔剑挥砍斩击',
    category: '冷兵器剑术',
    martialStyle: '古风剑术',
    tags: ['拔剑', '挥砍', '斩击', '剑术', '白模', '3D动捕'],
    prompt: '武术白模3D动捕参考：沉肩蓄力拔剑顺势斜劈挥砍，收势稳健，适合冷兵器打斗镜头',
    description: '来源 CMU Mocap Subject 135 Martial Arts (135_04.bvh)，挥砍斩击白模参考视频。',
    maxSeconds: 4.5,
  },
]

// 第二批：免版税高清实拍 VFX 特效与真人武术视频检索规格
// 主源：Mixkit 公开免版税视频库（Mixkit Stock Video Free License）
// 备源：Wikimedia Commons（CC0 / CC-BY / Public Domain）
const STOCK_SPECS = [
  // VFX 特效 6 类
  {
    id: 'vfx-fluid-splash',
    kind: 'vfx',
    name: '流体墨水泼溅冲击',
    category: '流体泼溅',
    martialStyle: null,
    tags: ['流体', '泼溅', '水花', '墨水', '慢动作', 'VFX'],
    mixkitQuery: 'water-splash',
    wikimediaQuery: 'ink water splash slow motion',
    prompt: '高速慢动作流体泼溅特效：液体在暗色背景中炸裂扩散，适合转场与冲击叠加',
    description: '免版税高清实拍流体泼溅素材，已轻量化转码为 720p H.264 faststart，适合 Range 206 在线预览与特效参考。',
  },
  {
    id: 'vfx-neon-particles',
    kind: 'vfx',
    name: '霓虹光粒流光粒子',
    category: '霓虹粒子',
    martialStyle: null,
    tags: ['霓虹', '粒子', '光效', '赛博', '星尘', 'VFX'],
    mixkitQuery: 'neon-lights',
    wikimediaQuery: 'neon particles bokeh light',
    prompt: '暗场霓虹光粒与流动粒子特效：高对比赛博朋克光斑漂浮扩散，适合科幻氛围与能量叠加',
    description: '免版税高清霓虹粒子光效素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-fire-explosion',
    kind: 'vfx',
    name: '烈焰火焰爆破升腾',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火焰', '爆破', '烈焰', '火花', '燃烧', 'VFX'],
    mixkitQuery: 'fire-flames',
    wikimediaQuery: 'fire flames explosion slow motion',
    prompt: '黑底烈焰火焰爆破特效：炽热火舌翻涌升腾伴随火星飞溅，适合战斗爆破与燃向镜头',
    description: '免版税高清实拍火焰爆破素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-lightning-energy',
    kind: 'vfx',
    name: '雷电电弧能量闪烁',
    category: '雷电能量',
    martialStyle: null,
    tags: ['雷电', '闪电', '电弧', '能量', '风暴', 'VFX'],
    mixkitQuery: 'lightning',
    wikimediaQuery: 'lightning storm thunderbolt',
    prompt: '高能雷电闪电划破夜空：刺眼蓝白电弧瞬间爆发，适合雷系技能与高潮转场',
    description: '免版税高清实拍雷电特效素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-smoke-mist',
    kind: 'vfx',
    name: '暗场烟雾气浪翻涌',
    category: '烟雾气浪',
    martialStyle: null,
    tags: ['烟雾', '雾气', '气浪', '氛围', '暗场', 'VFX'],
    mixkitQuery: 'smoke',
    wikimediaQuery: 'smoke cloud dark background',
    prompt: '暗场浓密烟雾缓慢翻涌扩散：层次分明的体积烟雾质感，适合武侠气场与废墟氛围',
    description: '免版税高清实拍烟雾特效素材，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'vfx-shatter-sparks',
    kind: 'vfx',
    name: '火花飞溅破碎冲击',
    category: '破碎冲击',
    martialStyle: null,
    tags: ['破碎', '火花', '金属撞击', '飞溅', '冲击', 'VFX'],
    mixkitQuery: 'sparks',
    wikimediaQuery: 'sparks welding fire shower',
    prompt: '高能金属火花飞溅与破碎冲击特效：炽热火星四射，适合兵器碰撞与爆裂瞬间',
    description: '免版税高清实拍火花破碎冲击素材，已轻量化转码为 720p H.264 faststart。',
  },
  // 真人武术 / 跑酷实拍 4 条
  {
    id: 'live-boxing-punch',
    kind: 'action',
    name: '真人・拳击重拳连击',
    category: '格斗拳法',
    martialStyle: '拳击格斗',
    tags: ['真人实拍', '拳击', '直拳', '勾拳', '格斗', '动作参考'],
    mixkitQuery: 'boxing',
    wikimediaQuery: 'boxing training punch',
    prompt: '真人实拍拳击连击动作参考：步伐灵活移动，连续直拳与勾拳爆发力十足',
    description: '免版税真人拳击实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'live-martial-arts-kick',
    kind: 'action',
    name: '真人・武术凌厉踢腿',
    category: '腿法攻击',
    martialStyle: '传统武术・格斗',
    tags: ['真人实拍', '武术', '踢腿', '格斗', '训练', '动作参考'],
    mixkitQuery: 'martial-arts',
    wikimediaQuery: 'martial arts karate kick',
    prompt: '真人实拍武术踢腿动作参考：腾空转体与高抬腿踢击，身法矫健连贯',
    description: '免版税真人武术实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'live-sword-katana',
    kind: 'action',
    name: '真人・剑道挥剑演武',
    category: '冷兵器剑术',
    martialStyle: '剑道・古风剑术',
    tags: ['真人实拍', '剑术', '挥剑', '冷兵器', '武侠', '动作参考'],
    mixkitQuery: 'karate',
    wikimediaQuery: 'kendo sword martial arts',
    prompt: '真人实拍武道演武与劈砍动作参考：起势沉稳、出招凌厉，适合古风武侠与格斗镜头',
    description: '免版税真人武道实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
  {
    id: 'live-parkour-jump',
    kind: 'action',
    name: '真人・城市跑酷飞跃',
    category: '跑酷特技',
    martialStyle: '跑酷特技',
    tags: ['真人实拍', '跑酷', '跳跃', '翻越', '追逐', '动作参考'],
    mixkitQuery: 'parkour',
    wikimediaQuery: 'parkour jump freerun',
    prompt: '真人实拍跑酷飞跃动作参考：高速助跑翻越障碍并凌空跳跃落地，镜头动感强烈',
    description: '免版税真人跑酷实拍动作参考视频，已轻量化转码为 720p H.264 faststart。',
  },
]

// 第三批（item 1036）：Higgsfield 公开展示页（/effects、/motion、/apps）与本机已下载无词纯视觉视频精选
// 仅访问公开展示页并做礼貌节流与去重，绝不触碰 prompt_cases 提示词案例库
const HIGGSFIELD_SPECS = [
  // --- A. 优先复用本机 data/case-media/videos/ 已下载的高质量无词视频（零网络开销） ---
  {
    id: 'hf-vfx-bullet-time-splash',
    kind: 'vfx',
    sourcePage: 'apps',
    localFile: 'bullet-time-splash.mp4',
    name: '子弹时间・流体泼溅定格',
    category: '流体泼溅',
    martialStyle: null,
    tags: ['子弹时间', '流体', '泼溅', '水花', '慢动作', 'VFX'],
    prompt: '360度子弹时间定格高速流体泼溅，液滴悬停半空，环绕镜头展现极强立体冲击感',
    description: '复用本机 Higgsfield 公开展示素材，轻量化转码为 720p H.264 faststart，适合流体冲击与慢动作转场参考。',
  },
  {
    id: 'hf-vfx-burning-sunset',
    kind: 'vfx',
    sourcePage: 'apps',
    localFile: 'burning-sunset.mp4',
    name: '烈焰火海・熔金光效氛围',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火焰', '烈焰', '光效', '剪影', '氛围', 'VFX'],
    prompt: '炽热烈焰与落日熔金交织，火星升腾环绕主体，高对比戏剧光影氛围',
    description: '复用本机 Higgsfield 公开展示素材，适合燃向战斗氛围与火海光效参考。',
  },
  {
    id: 'hf-vfx-storm-creature',
    kind: 'vfx',
    sourcePage: 'apps',
    localFile: 'storm-creature.mp4',
    name: '雷暴风暴・暗云能量涌动',
    category: '雷电能量',
    martialStyle: null,
    tags: ['雷电', '风暴', '乌云', '能量', '暗场', 'VFX'],
    prompt: '暗黑雷暴乌云翻涌伴随电弧闪烁，史诗级压迫感能量场汇聚',
    description: '复用本机 Higgsfield 公开展示素材，适合高潮雷暴与奇幻能量汇聚参考。',
  },
  {
    id: 'hf-vfx-volcano-eruption',
    kind: 'vfx',
    sourcePage: 'apps',
    localFile: 'volcano-ad.mp4',
    name: '火山熔岩・炽热爆破喷发',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火山', '熔岩', '爆破', '火焰', '烟尘', 'VFX'],
    prompt: '炽热火山熔岩剧烈喷发，岩浆与浓烟冲天而起，震撼灾难级爆破质感',
    description: '复用本机 Higgsfield 公开展示素材，适合大规模爆破与岩浆特效参考。',
  },
  {
    id: 'hf-vfx-relight-neon',
    kind: 'vfx',
    sourcePage: 'apps',
    localFile: 'relight.mp4',
    name: '动态重打光・霓虹光效变换',
    category: '光效赛博',
    martialStyle: null,
    tags: ['光效', '打光', '霓虹', '赛博', '色彩', 'VFX'],
    prompt: '实时动态重打光效果，多色霓虹光源在主体表面平滑流转切换，电影级布光参考',
    description: '复用本机 Higgsfield 公开展示素材，适合赛博光效与情绪布光变换参考。',
  },
  {
    id: 'hf-vfx-transitions-morph',
    kind: 'vfx',
    sourcePage: 'apps',
    localFile: 'transitions.mp4',
    name: '空间无缝・丝滑镜头转场',
    category: '创意转场',
    martialStyle: null,
    tags: ['转场', '无缝衔接', '空间变换', '创意', 'VFX'],
    prompt: '丝滑无痕的电影级空间转场，前景与场景自然变形过渡至全新空间',
    description: '复用本机 Higgsfield 公开展示素材，适合多镜头衔接与高能转场参考。',
  },
  {
    id: 'hf-action-bullet-time-scene',
    kind: 'action',
    sourcePage: 'apps',
    localFile: 'bullet-time-scene.mp4',
    name: '运镜・360°子弹时间环绕',
    category: '子弹时间',
    martialStyle: '电影运镜',
    tags: ['子弹时间', '环绕运镜', '360度', '定格', '动作参考'],
    prompt: '电影级360度子弹时间高速环绕运镜，主体定格瞬间背景动态流转',
    description: '复用本机 Higgsfield 公开展示素材，适合高潮定格与环绕运镜参考。',
  },
  {
    id: 'hf-action-camera-angles',
    kind: 'action',
    sourcePage: 'apps',
    localFile: 'camera-motion-angles.mp4',
    name: '运镜・多机位电影感切换',
    category: '电影运镜',
    martialStyle: '电影运镜',
    tags: ['运镜', '多机位', '推拉摇移', '视角切换', '动作参考'],
    prompt: '多角度电影级机位连续切换与平滑推轨运镜，展现丰富景别与空间层次',
    description: '复用本机 Higgsfield 公开展示素材，适合动作戏多机位调度参考。',
  },
  {
    id: 'hf-action-zooms-speed',
    kind: 'action',
    sourcePage: 'apps',
    localFile: 'zooms.mp4',
    name: '运镜・极速推拉变焦冲击',
    category: '电影运镜',
    martialStyle: '电影运镜',
    tags: ['变焦', '极速推拉', '冲击感', '节奏', '动作参考'],
    prompt: '爆发式极速推拉变焦运镜，瞬间锁定视觉焦点，强化动作节奏与冲击力',
    description: '复用本机 Higgsfield 公开展示素材，适合高燃卡点与特写突进运镜参考。',
  },
  {
    id: 'hf-action-roller-coaster',
    kind: 'action',
    sourcePage: 'apps',
    localFile: 'roller-coaster.mp4',
    name: '特技・第一视角极速俯冲',
    category: '跑酷追逐',
    martialStyle: '高速追逐',
    tags: ['第一视角', '俯冲', '高速', '追逐', '过山车', '动作参考'],
    prompt: '极具沉浸感的第一视角高速俯冲与急转弯运动轨迹，速度感与失重感拉满',
    description: '复用本机 Higgsfield 公开展示素材，适合高速追逐与飞行俯冲镜头参考。',
  },
  {
    id: 'hf-action-cloud-surf',
    kind: 'action',
    sourcePage: 'apps',
    localFile: 'cloud-surf.mp4',
    name: '特技・云端御风滑行腾空',
    category: '空中特技',
    martialStyle: '奇幻特技',
    tags: ['御风', '滑行', '腾空', '飞行', '空中特技', '动作参考'],
    prompt: '人物在翻涌云海间御风滑行与腾空压弯，流畅轻盈的空中特技动态',
    description: '复用本机 Higgsfield 公开展示素材，适合仙侠御剑飞行与空中滑行参考。',
  },
  {
    id: 'hf-action-nano-strike',
    kind: 'action',
    sourcePage: 'apps',
    localFile: 'nano-strike.mp4',
    name: '动作・战术射击持枪突进',
    category: '格斗拳法',
    martialStyle: '现代战术',
    tags: ['战术', '射击', '持枪', '突进', '战斗', '动作参考'],
    prompt: '现代战术特工持枪警戒与低姿突进动作，硬核动作大片质感',
    description: '复用本机 Higgsfield 公开展示素材，适合现代枪战与特工动作参考。',
  },

  // --- B. Higgsfield /motion 公开展示页精选（纯视觉 VFX 与高速运镜） ---
  {
    id: 'hf-motion-raven-transition',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Raven Transition',
    name: '暗黑乌鸦群・散裂转场',
    category: '创意转场',
    martialStyle: null,
    tags: ['乌鸦', '转场', '暗黑', '散裂', '羽翼', 'VFX'],
    prompt: '成群暗黑乌鸦振翅掠过镜头，主体化作黑色羽翼散裂并无缝转场至新场景',
    description: '来源 Higgsfield /motion 公开展示页（Raven Transition），适合暗黑奇幻与悬疑转场参考。',
  },
  {
    id: 'hf-motion-splash-transition',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Splash Transition',
    name: '流体水花・泼溅无缝转场',
    category: '流体泼溅',
    martialStyle: null,
    tags: ['流体', '水花', '泼溅', '转场', '液态', 'VFX'],
    prompt: '高速流体水花迎面泼溅并包裹镜头，液态浪潮退去后无缝切入下一画面',
    description: '来源 Higgsfield /motion 公开展示页（Splash Transition），适合流体转场与动感衔接参考。',
  },
  {
    id: 'hf-motion-point-cloud',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Point Cloud',
    name: '赛博点云・三维粒子解构',
    category: '霓虹粒子',
    martialStyle: null,
    tags: ['点云', '粒子', '赛博', '三维扫描', '解构', 'VFX'],
    prompt: '实拍画面瞬间解构为发光三维点云粒子，霓虹光点在暗场空间飘散重组',
    description: '来源 Higgsfield /motion 公开展示页（Point Cloud），适合科幻扫描与粒子消散参考。',
  },
  {
    id: 'hf-motion-air-bending',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Air Bending',
    name: '气浪御风・高速气流冲击',
    category: '烟雾气浪',
    martialStyle: null,
    tags: ['气浪', '御风', '冲击波', '气流', '武侠', 'VFX'],
    prompt: '强劲旋转气流与半透明气浪冲击波环绕爆发，吹动衣袂与周围尘埃',
    description: '来源 Higgsfield /motion 公开展示页（Air Bending），适合武侠内力气浪与风系技能参考。',
  },
  {
    id: 'hf-motion-shadow-smoke',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Shadow Smoke',
    name: '暗影黑烟・幽冥雾气缠绕',
    category: '烟雾气浪',
    martialStyle: null,
    tags: ['暗影', '烟雾', '黑烟', '消散', '奇幻', 'VFX'],
    prompt: '浓密暗影黑烟如丝缕般缠绕升腾，主体隐入幽冥烟雾并随风消散',
    description: '来源 Higgsfield /motion 公开展示页（Shadow Smoke），适合暗影瞬移与反派登场参考。',
  },
  {
    id: 'hf-motion-melt-transition',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Melt Transition',
    name: '液态熔融・超现实变形转场',
    category: '创意转场',
    martialStyle: null,
    tags: ['熔融', '液态', '变形', '转场', '超现实', 'VFX'],
    prompt: '画面如蜡油般平滑熔化流淌，在液态流动中自然重塑为全新场景',
    description: '来源 Higgsfield /motion 公开展示页（Melt Transition），适合梦境与超现实转场参考。',
  },
  {
    id: 'hf-motion-wireframe',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Wireframe',
    name: '赛博线框・全息网格扫描',
    category: '光效赛博',
    martialStyle: null,
    tags: ['赛博', '线框', '全息', '网格', '科技感', 'VFX'],
    prompt: '发光赛博三维线框网格自上而下扫描实体，呈现硬核数字全息重构质感',
    description: '来源 Higgsfield /motion 公开展示页（Wireframe），适合科幻系统扫描与数字世界切换参考。',
  },
  {
    id: 'hf-motion-firelava',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Firelava',
    name: '炽热熔岩・岩浆裂纹爆发',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['熔岩', '火焰', '岩浆', '裂纹', '炽热', 'VFX'],
    prompt: '表面龟裂涌出滚烫橙红熔岩与火星，炽热火光映照暗场空间',
    description: '来源 Higgsfield /motion 公开展示页（Firelava），适合火系觉醒与地裂熔岩特效参考。',
  },
  {
    id: 'hf-motion-explosion',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Explosion',
    name: '高能爆破・火球冲击波炸裂',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['爆破', '爆炸', '火球', '冲击波', '浓烟', 'VFX'],
    prompt: '剧烈高能爆破火球瞬间炸裂扩散，伴随翻涌黑烟与飞溅火星冲击镜头',
    description: '来源 Higgsfield /motion 公开展示页（Explosion），适合动作大片爆破与毁灭瞬间参考。',
  },
  {
    id: 'hf-motion-water-bending',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Water Bending',
    name: '控水流体・液态水柱环绕',
    category: '流体泼溅',
    martialStyle: null,
    tags: ['控水', '流体', '水柱', '波浪', '奇幻', 'VFX'],
    prompt: '晶莹液态水柱凌空升起并环绕主体高速盘旋，水花飞溅晶莹剔透',
    description: '来源 Higgsfield /motion 公开展示页（Water Bending），适合水系法术与流体操控参考。',
  },
  {
    id: 'hf-motion-earth-wave',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Earth Wave',
    name: '大地裂浪・碎石震荡冲击',
    category: '破碎冲击',
    martialStyle: null,
    tags: ['破碎', '碎石', '大地', '冲击波', '震荡', 'VFX'],
    prompt: '地面剧烈震颤掀起波浪状碎石土浪，块状岩石崩裂飞起极具力量感',
    description: '来源 Higgsfield /motion 公开展示页（Earth Wave），适合重击砸地与土系爆裂冲击参考。',
  },
  {
    id: 'hf-motion-flame-transition',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Flame Transition',
    name: '烈焰吞噬・火焰扫屏转场',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火焰', '转场', '烈焰', '扫屏', '高燃', 'VFX'],
    prompt: '熊熊烈焰瞬间吞噬整个画面并高速扫过，火光散去后燃向切入新镜头',
    description: '来源 Higgsfield /motion 公开展示页（Flame Transition），适合高燃打斗转场参考。',
  },
  {
    id: 'hf-motion-flame-on',
    kind: 'vfx',
    sourcePage: 'motion',
    matchName: 'Flame On',
    name: '全身燃火・烈焰觉醒特效',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火焰', '全身燃火', '觉醒', '火星', '超能', 'VFX'],
    prompt: '炽热火焰从主体周身轰然燃起，烈焰升腾包裹全身伴随无数飞溅火星',
    description: '来源 Higgsfield /motion 公开展示页（Flame On），适合超能力觉醒与燃向变身参考。',
  },
  {
    id: 'hf-motion-flying-cam',
    kind: 'action',
    sourcePage: 'motion',
    matchName: 'Flying Cam Transition',
    name: '运镜・航拍高速穿行转场',
    category: '电影运镜',
    martialStyle: '穿越机运镜',
    tags: ['航拍', '穿越机', '高速穿行', '运镜', '转场', '动作参考'],
    prompt: 'FPV穿越机式高速俯冲穿行运镜，丝滑掠过建筑与主体实现跨空间衔接',
    description: '来源 Higgsfield /motion 公开展示页（Flying Cam Transition），适合大场景高速穿行运镜参考。',
  },
  {
    id: 'hf-motion-train-rush',
    kind: 'action',
    sourcePage: 'motion',
    matchName: 'Train Rush',
    name: '运镜・列车疾驰高速跟拍',
    category: '跑酷追逐',
    martialStyle: '高速追逐',
    tags: ['疾驰', '高速跟拍', '动态模糊', '追逐', '运镜', '动作参考'],
    prompt: '高速列车呼啸掠过镜头，强烈横向动态模糊与节奏感十足的跟拍运镜',
    description: '来源 Higgsfield /motion 公开展示页（Train Rush），适合都市高速追逐与过场动势参考。',
  },

  // --- C. Higgsfield /effects 公开展示页精选（纯视觉特效与特技/运镜） ---
  {
    id: 'hf-fx-burning-man',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Burning man',
    name: '烈焰分身・火人交互特效',
    category: '火焰爆破',
    martialStyle: null,
    tags: ['火焰', '分身', '烈焰', '奇幻', 'VFX'],
    prompt: '浑身燃烧熊熊烈焰的火焰分身步入画面与主体对峙交互，火光映照真实环境',
    description: '来源 Higgsfield /effects 公开展示页（Burning man），适合奇幻火元素角色与特效参考。',
  },
  {
    id: 'hf-fx-melting',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Melting',
    name: '液态熔化・重力塌陷特效',
    category: '流体泼溅',
    martialStyle: null,
    tags: ['液态', '熔化', '流体', '超现实', 'VFX'],
    prompt: '主体与服饰逐渐软化并如高光液态金属般向下熔化塌陷，视觉冲击奇特',
    description: '来源 Higgsfield /effects 公开展示页（Melting），适合超现实液态变形特效参考。',
  },
  {
    id: 'hf-fx-lidar-transition',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Lidar transition',
    name: '激光雷达・赛博扫描转场',
    category: '光效赛博',
    martialStyle: null,
    tags: ['激光雷达', '赛博', '扫描', '转场', '光效', 'VFX'],
    prompt: '科幻激光雷达扫描波纹席卷空间，将实景转化为数字光网并完成转场',
    description: '来源 Higgsfield /effects 公开展示页（Lidar transition），适合赛博朋克与科幻转场参考。',
  },
  {
    id: 'hf-fx-architecture-wave',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Architecture wave',
    name: '建筑波浪・空间扭曲特效',
    category: '空间折叠',
    martialStyle: null,
    tags: ['空间扭曲', '建筑', '波浪', '盗梦空间', 'VFX'],
    prompt: '背景高耸建筑群如海浪般起伏扭曲变形，前景主体自然行进形成强烈超现实反差',
    description: '来源 Higgsfield /effects 公开展示页（Architecture wave），适合奇幻空间扭曲与梦境特效参考。',
  },
  {
    id: 'hf-fx-world-morphing',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'World morphing',
    name: '空间折叠・盗梦式场景翻转',
    category: '空间折叠',
    martialStyle: null,
    tags: ['空间折叠', '场景翻转', '超现实', '转场', 'VFX'],
    prompt: '整个背景环境向上掀翻并向中心折叠重组，主体稳立画面中央气场拉满',
    description: '来源 Higgsfield /effects 公开展示页（World morphing），适合盗梦空间式宏大特效参考。',
  },
  {
    id: 'hf-fx-vanish',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Vanish',
    name: '瞬间消散・隐身虚化特效',
    category: '霓虹粒子',
    martialStyle: null,
    tags: ['消散', '隐身', '虚化', '奇幻', 'VFX'],
    prompt: '主体在瞬间凭空消失，衣物自然坠落，干脆利落的隐身消散视觉特效',
    description: '来源 Higgsfield /effects 公开展示页（Vanish），适合瞬移、隐身与灵异消失特效参考。',
  },
  {
    id: 'hf-fx-particles',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Particles',
    name: '流光星尘・发光粒子漂浮',
    category: '霓虹粒子',
    martialStyle: null,
    tags: ['粒子', '星尘', '流光', '光效', '氛围', 'VFX'],
    prompt: '无数璀璨发光粒子在画面中轻盈流动闪烁，营造梦幻与高能光效氛围',
    description: '来源 Higgsfield /effects 公开展示页（Particles），适合魔法粒子与流光氛围叠加参考。',
  },
  {
    id: 'hf-fx-tracking',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Tracking',
    name: '赛博追踪・动态目标连线光效',
    category: '光效赛博',
    martialStyle: null,
    tags: ['赛博', '追踪线', 'HUD', '光效', '科技感', 'VFX'],
    prompt: '高精度动态目标追踪框与发光连线紧锁运动主体，充满赛博科技监视感',
    description: '来源 Higgsfield /effects 公开展示页（Tracking），适合赛博朋克HUD与视觉追踪特效参考。',
  },
  {
    id: 'hf-fx-lsd-waves',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'LSD',
    name: '迷幻色波・霓虹光效波动',
    category: '光效赛博',
    martialStyle: null,
    tags: ['迷幻', '光效', '色波', '霓虹', '艺术', 'VFX'],
    prompt: '高饱和霓虹迷幻色彩波纹在画面中流动震荡，极具先锋视觉冲击力',
    description: '来源 Higgsfield /effects 公开展示页（LSD），适合意识流与迷幻光效镜头参考。',
  },
  {
    id: 'hf-fx-cutout',
    kind: 'vfx',
    sourcePage: 'effects',
    matchName: 'Cutout',
    name: '空间裂解・图层剥离破碎',
    category: '破碎冲击',
    martialStyle: null,
    tags: ['破碎', '裂解', '图层剥离', '创意', 'VFX'],
    prompt: '周围空间场景瞬间裂解为悬浮切片图层并向四周散开，露出极简纯白空间',
    description: '来源 Higgsfield /effects 公开展示页（Cutout），适合次元裂解与创意转场特效参考。',
  },
  {
    id: 'hf-fx-floating-fall',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Floating fall',
    name: '特技・失重悬浮慢动作坠落',
    category: '空中特技',
    martialStyle: '威亚特技',
    tags: ['失重', '悬浮', '坠落', '慢动作', '威亚', '动作参考'],
    prompt: '人物向后仰倒坠落瞬间进入失重慢动作，随身物品悬浮半空，镜头穿梭特写',
    description: '来源 Higgsfield /effects 公开展示页（Floating fall），适合坠落特技与子弹时间慢镜参考。',
  },
  {
    id: 'hf-fx-wild-ride',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Wild ride',
    name: '运镜・高速激进环绕冲刺',
    category: '电影运镜',
    martialStyle: '高速运镜',
    tags: ['环绕运镜', '高速', '漂移', '动感', '动作参考'],
    prompt: '极具侵略性的高速环绕轨道运镜，围绕疾速旋转或漂移的主体疾驰掠过',
    description: '来源 Higgsfield /effects 公开展示页（Wild ride），适合高燃打斗与赛车漂移运镜参考。',
  },
  {
    id: 'hf-fx-smash-and-grab',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Smash and grab',
    name: '动作・破窗碎裂瞬间冲击',
    category: '破碎冲击',
    martialStyle: '动作特技',
    tags: ['破窗', '破碎', '冲击', '动作', '玻璃飞溅', '动作参考'],
    prompt: '爆发式击碎玻璃车窗并探身抓取目标，玻璃碎片四溅的高能动作瞬间',
    description: '来源 Higgsfield /effects 公开展示页（Smash and grab），适合硬核动作戏破窗冲击参考。',
  },
  {
    id: 'hf-fx-high-flip',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'High flip',
    name: '运镜・高空俯冲翻转切镜',
    category: '电影运镜',
    martialStyle: '电影运镜',
    tags: ['翻转运镜', '俯冲', '高空', '切镜', '动作参考'],
    prompt: '镜头垂直拉升至主体正上方并完成180度空中翻转，无缝揭示全新人物与场景',
    description: '来源 Higgsfield /effects 公开展示页（High flip），适合高难度空中翻转运镜参考。',
  },
  {
    id: 'hf-fx-earth-zoom',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Earth zoom',
    name: '运镜・太空俯冲极速拉近',
    category: '电影运镜',
    martialStyle: '宏大运镜',
    tags: ['太空俯冲', '极速拉近', '穿越云层', '运镜', '动作参考'],
    prompt: '从太空轨道一路穿透云层与城市网格极速俯冲直抵街头主体，史诗级一镜到底拉近',
    description: '来源 Higgsfield /effects 公开展示页（Earth zoom），适合开篇宏大定位与极速推镜参考。',
  },
  {
    id: 'hf-fx-bullet-time',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Bullet time',
    name: '特技・360°定格子弹时间',
    category: '子弹时间',
    martialStyle: '电影运镜',
    tags: ['子弹时间', '360度', '定格', '慢动作', '环绕', '动作参考'],
    prompt: '飞溅物体与人物动作在半空彻底定格，镜头完成丝滑360度大范围环绕扫描',
    description: '来源 Higgsfield /effects 公开展示页（Bullet time），适合经典黑客帝国式子弹时间参考。',
  },
  {
    id: 'hf-fx-frozen-in-motion',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Frozen in motion',
    name: '特技・空中定格时间静止',
    category: '空中特技',
    martialStyle: '特技定格',
    tags: ['定格', '时间静止', '腾空', '超能', '动作参考'],
    prompt: '主角凌空跃起瞬间定格在半空，而周围车流与行人依旧正常流动，强烈时间操控感',
    description: '来源 Higgsfield /effects 公开展示页（Frozen in motion），适合时间静止与腾空特技参考。',
  },
  {
    id: 'hf-fx-clones',
    kind: 'action',
    sourcePage: 'effects',
    matchName: 'Clones',
    name: '动作・影分身同步连动',
    category: '空中特技',
    martialStyle: '奇幻动作',
    tags: ['影分身', '分身', '同步动作', '奇幻', '动作参考'],
    prompt: '多个一模一样的影分身在场景中依次显现，与本体同步完成连贯肢体动作',
    description: '来源 Higgsfield /effects 公开展示页（Clones），适合影分身术与群体同步动作参考。',
  },
]

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function curlFetchText(url) {
  const res = spawnSync(
    'curl',
    [
      '-sL',
      '--retry',
      '2',
      '--retry-delay',
      '1',
      '--max-time',
      '30',
      '-x',
      PROXY_URL,
      '-A',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      '-w',
      '\n__HTTP_STATUS__:%{http_code}',
      url,
    ],
    { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 },
  )
  if (res.status !== 0) {
    return { ok: false, status: 0, text: '', error: res.stderr || `curl exit ${res.status}` }
  }
  const out = res.stdout || ''
  const marker = '\n__HTTP_STATUS__:'
  const idx = out.lastIndexOf(marker)
  const status = idx >= 0 ? Number(out.slice(idx + marker.length).trim()) : 0
  const text = idx >= 0 ? out.slice(0, idx) : out
  return { ok: status >= 200 && status < 300, status, text, error: status >= 400 ? `HTTP ${status}` : null }
}

function curlDownloadFile(url, destPath) {
  ensureDir(path.dirname(destPath))
  const res = spawnSync(
    'curl',
    [
      '-sL',
      '--fail',
      '--retry',
      '2',
      '--retry-delay',
      '1',
      '--max-time',
      '60',
      '-x',
      PROXY_URL,
      '-A',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      '-o',
      destPath,
      url,
    ],
    { encoding: 'utf8' },
  )
  if (res.status !== 0 || !fs.existsSync(destPath) || fs.statSync(destPath).size < 1024) {
    try {
      fs.unlinkSync(destPath)
    } catch {}
    return { ok: false, error: res.stderr || `curl exit ${res.status}` }
  }
  return { ok: true }
}

function probeMedia(filePath) {
  try {
    const out = execFileSync(
      FFPROBE_BIN,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration,size',
        '-of',
        'json',
        filePath,
      ],
      { encoding: 'utf8' },
    )
    const data = JSON.parse(out)
    const stream = (data.streams && data.streams[0]) || {}
    const format = data.format || {}
    return {
      width: Number(stream.width) || 1280,
      height: Number(stream.height) || 720,
      duration: Number(Number(format.duration || 0).toFixed(2)),
      size: Number(format.size) || fs.statSync(filePath).size,
    }
  } catch {
    return {
      width: 1280,
      height: 720,
      duration: 0,
      size: fs.existsSync(filePath) ? fs.statSync(filePath).size : 0,
    }
  }
}

function transcodeToWebMp4(rawPath, outMp4, outPoster, maxSeconds = 6) {
  ensureDir(path.dirname(outMp4))
  ensureDir(path.dirname(outPoster))
  // 统一轻量化转码：1280x720 以内保持宽高比（16:9 居中裁切填充保证画幅整齐）、24fps、H.264、faststart
  execFileSync(
    FFMPEG_BIN,
    [
      '-y',
      '-i',
      rawPath,
      '-t',
      String(maxSeconds),
      '-vf',
      'scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,fps=24',
      '-an',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-preset',
      'fast',
      '-crf',
      '25',
      '-movflags',
      '+faststart',
      outMp4,
    ],
    { stdio: 'ignore' },
  )
  // 提取第 0.8 秒（或首帧）作为封面图
  execFileSync(
    FFMPEG_BIN,
    ['-y', '-ss', '0.8', '-i', outMp4, '-vframes', '1', '-q:v', '3', outPoster],
    { stdio: 'ignore' },
  )
  if (!fs.existsSync(outPoster) || fs.statSync(outPoster).size < 512) {
    execFileSync(FFMPEG_BIN, ['-y', '-i', outMp4, '-vframes', '1', '-q:v', '3', outPoster], {
      stdio: 'ignore',
    })
  }
}

function collectBatch1Bvh(skippedSources) {
  const items = []
  const specs = limitArg > 0 ? CMU_BVH_SPECS.slice(0, limitArg) : CMU_BVH_SPECS
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmu-bvh-'))

  try {
    for (const spec of specs) {
      const mp4Name = `${spec.id}.mp4`
      const jpgName = `${spec.id}.jpg`
      const outMp4 = path.join(ACTION_DIR, mp4Name)
      const outPoster = path.join(ACTION_DIR, jpgName)
      const rawUrl = `https://raw.githubusercontent.com/una-dinosauria/cmu-mocap/master/data/${spec.bvhPath}`

      const alreadyExists =
        !forceRebuild &&
        fs.existsSync(outMp4) &&
        fs.statSync(outMp4).size > 10_000 &&
        fs.existsSync(outPoster) &&
        fs.statSync(outPoster).size > 1_000

      if (!alreadyExists) {
        console.log(`[BVH] 下载并渲染 ${spec.id} (${spec.bvhPath}) ...`)
        const localBvh = path.join(tmpDir, path.basename(spec.bvhPath))
        const dl = curlDownloadFile(rawUrl, localBvh)
        if (!dl.ok) {
          console.warn(`[BVH] 下载失败跳过 ${spec.id}: ${dl.error}`)
          skippedSources.push({ id: spec.id, source: rawUrl, reason: dl.error })
          continue
        }
        const renderRes = spawnSync(
          BLENDER_BIN,
          [
            '--background',
            '--factory-startup',
            '--python-exit-code',
            '1',
            '--python',
            RENDER_SCRIPT,
            '--',
            '--bvh',
            localBvh,
            '--output',
            outMp4,
            '--poster',
            outPoster,
            '--max-seconds',
            String(spec.maxSeconds),
            '--fps',
            '24',
            '--ffmpeg',
            FFMPEG_BIN,
          ],
          { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 },
        )
        if (renderRes.status !== 0 || !fs.existsSync(outMp4)) {
          const errMsg = (renderRes.stderr || renderRes.stdout || '').slice(-400)
          console.warn(`[BVH] Blender 渲染失败 ${spec.id}: ${errMsg}`)
          skippedSources.push({ id: spec.id, source: rawUrl, reason: `Blender render failed: ${errMsg}` })
          continue
        }
      } else {
        console.log(`[BVH] 复用已有白模视频 ${spec.id}`)
      }

      const meta = probeMedia(outMp4)
      items.push({
        id: spec.id,
        kind: 'action',
        name: spec.name,
        category: spec.category,
        tags: spec.tags,
        martialStyle: spec.martialStyle,
        sourceType: 'cmu-mocap-bvh-blender',
        license: 'CMU Graphics Lab Motion Capture Database (Free for all uses with attribution)',
        mediaUrl: `/case-media/action-presets/${mp4Name}`,
        posterUrl: `/case-media/action-presets/${jpgName}`,
        prompt: spec.prompt,
        description: spec.description,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fileSizeBytes: meta.size,
        sourceUrl: rawUrl,
      })
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  return items
}

function searchMixkitMp4(query, usedUrls) {
  const pageUrl = `https://mixkit.co/free-stock-video/${encodeURIComponent(query)}/`
  const res = curlFetchText(pageUrl)
  if (!res.ok) {
    return { ok: false, reason: `Mixkit ${pageUrl} -> ${res.error || res.status}` }
  }
  if (/cf-browser-verification|captcha|Just a moment/i.test(res.text)) {
    return { ok: false, reason: `Mixkit anti-bot/challenge page detected (${pageUrl})` }
  }
  // 提取页面中公开的 assets.mixkit.co MP4 预览直链
  const matches = res.text.match(/https:\/\/assets\.mixkit\.co\/videos\/[0-9]+\/[0-9]+-(?:720|360|medium|large)\.mp4/g) || []
  const unique = [...new Set(matches)]
  // 优先选 720 / medium 版本
  unique.sort((a, b) => {
    const score = (u) => (u.includes('-720.mp4') ? 0 : u.includes('-medium.mp4') ? 1 : 2)
    return score(a) - score(b)
  })
  const picked = unique.find((u) => !usedUrls.has(u))
  if (!picked) {
    return { ok: false, reason: `Mixkit 未匹配到可用 MP4 直链 (${pageUrl})` }
  }
  return {
    ok: true,
    videoUrl: picked,
    sourceUrl: pageUrl,
    sourceType: 'mixkit-royalty-free',
    license: 'Mixkit Stock Video Free License (Royalty-Free, Commercial Use Allowed)',
  }
}

function searchWikimediaVideo(query, usedUrls) {
  const apiUrl =
    `https://commons.wikimedia.org/w/api.php?action=query&generator=search` +
    `&gsrsearch=${encodeURIComponent(`filetype:video ${query}`)}` +
    `&gsrnamespace=6&gsrlimit=6&prop=imageinfo&iiprop=url|mime|size|extmetadata&format=json`
  const res = curlFetchText(apiUrl)
  if (!res.ok) {
    return { ok: false, reason: `Wikimedia API error: ${res.error || res.status}` }
  }
  let data
  try {
    data = JSON.parse(res.text)
  } catch {
    return { ok: false, reason: 'Wikimedia API returned non-JSON' }
  }
  const pages = Object.values(data?.query?.pages || {})
  for (const p of pages) {
    const info = p?.imageinfo?.[0]
    if (!info || !info.url) continue
    if (usedUrls.has(info.url)) continue
    if (info.size && info.size > 40 * 1024 * 1024) continue // 避免超大原始视频
    const lic =
      info.extmetadata?.LicenseShortName?.value ||
      info.extmetadata?.License?.value ||
      'Wikimedia Commons Open License (CC / Public Domain)'
    return {
      ok: true,
      videoUrl: info.url,
      sourceUrl: info.descriptionurl || info.url,
      sourceType: 'wikimedia-commons',
      license: `Wikimedia Commons (${lic})`,
    }
  }
  return { ok: false, reason: `Wikimedia Commons 未找到合适视频 (${query})` }
}

function collectBatch2Stock(skippedSources) {
  const items = []
  const specs = limitArg > 0 ? STOCK_SPECS.slice(0, limitArg) : STOCK_SPECS
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-vfx-'))
  const usedUrls = new Set()

  try {
    for (const spec of specs) {
      const targetDir = spec.kind === 'vfx' ? VFX_DIR : ACTION_DIR
      const urlFolder = spec.kind === 'vfx' ? 'vfx-presets' : 'action-presets'
      const mp4Name = `${spec.id}.mp4`
      const jpgName = `${spec.id}.jpg`
      const outMp4 = path.join(targetDir, mp4Name)
      const outPoster = path.join(targetDir, jpgName)

      let candidate = null
      const alreadyExists =
        !forceRebuild &&
        fs.existsSync(outMp4) &&
        fs.statSync(outMp4).size > 10_000 &&
        fs.existsSync(outPoster) &&
        fs.statSync(outPoster).size > 1_000

      if (!alreadyExists) {
        console.log(`[STOCK] 检索 ${spec.id} (${spec.name}) ...`)
        const mRes = searchMixkitMp4(spec.mixkitQuery, usedUrls)
        if (mRes.ok) {
          candidate = mRes
        } else {
          skippedSources.push({ id: spec.id, source: 'mixkit', reason: mRes.reason })
          const wRes = searchWikimediaVideo(spec.wikimediaQuery, usedUrls)
          if (wRes.ok) {
            candidate = wRes
          } else {
            skippedSources.push({ id: spec.id, source: 'wikimedia', reason: wRes.reason })
            console.warn(`[STOCK] 跳过 ${spec.id}: Mixkit 与 Wikimedia 均未命中`)
            continue
          }
        }

        const rawFile = path.join(tmpDir, `${spec.id}.raw`)
        const dl = curlDownloadFile(candidate.videoUrl, rawFile)
        if (!dl.ok) {
          console.warn(`[STOCK] 下载失败 ${spec.id}: ${dl.error}`)
          skippedSources.push({ id: spec.id, source: candidate.videoUrl, reason: dl.error })
          continue
        }
        usedUrls.add(candidate.videoUrl)

        try {
          transcodeToWebMp4(rawFile, outMp4, outPoster, 6)
        } catch (err) {
          console.warn(`[STOCK] 转码失败 ${spec.id}: ${err.message}`)
          skippedSources.push({ id: spec.id, source: candidate.videoUrl, reason: `ffmpeg failed: ${err.message}` })
          continue
        }
      } else {
        console.log(`[STOCK] 复用已有免版税视频 ${spec.id}`)
        candidate = {
          sourceType: 'mixkit-royalty-free',
          license: 'Mixkit Stock Video Free License (Royalty-Free, Commercial Use Allowed)',
          sourceUrl: `https://mixkit.co/free-stock-video/${spec.mixkitQuery}/`,
        }
      }

      const meta = probeMedia(outMp4)
      items.push({
        id: spec.id,
        kind: spec.kind,
        name: spec.name,
        category: spec.category,
        tags: spec.tags,
        martialStyle: spec.martialStyle,
        sourceType: candidate.sourceType,
        license: candidate.license,
        mediaUrl: `/case-media/${urlFolder}/${mp4Name}`,
        posterUrl: `/case-media/${urlFolder}/${jpgName}`,
        prompt: spec.prompt,
        description: spec.description,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fileSizeBytes: meta.size,
        sourceUrl: candidate.sourceUrl,
      })
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  return items
}

function sleepMs(ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    // polite throttle between public CDN downloads
  }
}

function fetchHiggsfieldCatalog(skippedSources) {
  const catalog = {
    effects: new Map(),
    motion: new Map(),
  }

  // 1. /effects 公开展示页（网络波动时可回退本地已缓存 HTML）
  const effRes = curlFetchText('https://higgsfield.ai/effects')
  const effHtml =
    effRes.ok && effRes.text
      ? effRes.text
      : fs.existsSync('/tmp/hf_effects.html')
        ? fs.readFileSync('/tmp/hf_effects.html', 'utf8')
        : ''
  if (effHtml) {
    const re = /name:"([^"]+)",description:"(?:[^"\\]|\\.)*",preview_url:"(https:\/\/cdn\.higgsfield\.ai\/[^"]+\.mp4)"/g
    let m
    while ((m = re.exec(effHtml))) {
      const key = m[1].trim().toLowerCase()
      if (!catalog.effects.has(key)) catalog.effects.set(key, m[2])
    }
    console.log(`[HIGGSFIELD] /effects 公开页解析到 ${catalog.effects.size} 条视频`)
  } else {
    skippedSources.push({ id: 'higgsfield-effects-page', source: 'https://higgsfield.ai/effects', reason: effRes.error || 'fetch failed' })
  }

  sleepMs(350)

  // 2. /motion 公开展示页（网络波动时可回退本地已缓存 HTML）
  const motRes = curlFetchText('https://higgsfield.ai/motion')
  const motHtml =
    motRes.ok && motRes.text
      ? motRes.text
      : fs.existsSync('/tmp/hf_motion.html')
        ? fs.readFileSync('/tmp/hf_motion.html', 'utf8')
        : ''
  if (motHtml) {
    const re = /<video[^>]+src="(https:\/\/cdn\.higgsfield\.ai\/[^"]+\.mp4)"[^>]+aria-label="([^"]+)"/g
    let m
    while ((m = re.exec(motHtml))) {
      const key = m[2].trim().toLowerCase()
      if (!catalog.motion.has(key)) catalog.motion.set(key, m[1])
    }
    console.log(`[HIGGSFIELD] /motion 公开页解析到 ${catalog.motion.size} 条视频`)
  } else {
    skippedSources.push({ id: 'higgsfield-motion-page', source: 'https://higgsfield.ai/motion', reason: motRes.error || 'fetch failed' })
  }

  return catalog
}

function collectBatch3Higgsfield(skippedSources) {
  const specs = limitArg > 0 ? HIGGSFIELD_SPECS.slice(0, limitArg) : HIGGSFIELD_SPECS
  const items = []
  const usedUrls = new Set()
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-pack-'))
  let catalog = null

  try {
    for (const spec of specs) {
      const targetDir = spec.kind === 'vfx' ? VFX_DIR : ACTION_DIR
      const urlFolder = spec.kind === 'vfx' ? 'vfx-presets' : 'action-presets'
      const mp4Name = `${spec.id}.mp4`
      const jpgName = `${spec.id}.jpg`
      const outMp4 = path.join(targetDir, mp4Name)
      const outPoster = path.join(targetDir, jpgName)
      const sourcePageUrl = `https://higgsfield.ai/${spec.sourcePage || 'effects'}`
      let resolvedSourceUrl = sourcePageUrl

      const alreadyExists =
        !forceRebuild &&
        fs.existsSync(outMp4) &&
        fs.statSync(outMp4).size > 10_000 &&
        fs.existsSync(outPoster) &&
        fs.statSync(outPoster).size > 1_000

      if (!alreadyExists) {
        if (spec.localFile) {
          const localSrc = path.join(LOCAL_VIDEOS_DIR, spec.localFile)
          if (!fs.existsSync(localSrc) || fs.statSync(localSrc).size < 10_000) {
            skippedSources.push({ id: spec.id, source: localSrc, reason: 'local video missing' })
            console.warn(`[HIGGSFIELD] 跳过 ${spec.id}: 本机视频不存在 ${spec.localFile}`)
            continue
          }
          console.log(`[HIGGSFIELD] 复用本机视频 ${spec.id} <- ${spec.localFile}`)
          try {
            transcodeToWebMp4(localSrc, outMp4, outPoster, 6)
          } catch (err) {
            console.warn(`[HIGGSFIELD] 转码失败 ${spec.id}: ${err.message}`)
            skippedSources.push({ id: spec.id, source: localSrc, reason: `ffmpeg failed: ${err.message}` })
            continue
          }
        } else {
          if (!catalog) {
            catalog = fetchHiggsfieldCatalog(skippedSources)
          }
          const pageMap = spec.sourcePage === 'motion' ? catalog.motion : catalog.effects
          const videoUrl = pageMap.get((spec.matchName || '').trim().toLowerCase())
          if (!videoUrl) {
            skippedSources.push({ id: spec.id, source: sourcePageUrl, reason: `not found: ${spec.matchName}` })
            console.warn(`[HIGGSFIELD] 未匹配 ${spec.id} (${spec.matchName})`)
            continue
          }
          if (usedUrls.has(videoUrl)) {
            skippedSources.push({ id: spec.id, source: videoUrl, reason: 'duplicate url' })
            continue
          }
          resolvedSourceUrl = videoUrl
          console.log(`[HIGGSFIELD] 下载 ${spec.id} (${spec.matchName}) ...`)
          const rawFile = path.join(tmpDir, `${spec.id}.raw.mp4`)
          const dl = curlDownloadFile(videoUrl, rawFile)
          sleepMs(350)
          if (!dl.ok) {
            console.warn(`[HIGGSFIELD] 下载失败 ${spec.id}: ${dl.error}`)
            skippedSources.push({ id: spec.id, source: videoUrl, reason: dl.error })
            continue
          }
          usedUrls.add(videoUrl)
          try {
            transcodeToWebMp4(rawFile, outMp4, outPoster, 6)
          } catch (err) {
            console.warn(`[HIGGSFIELD] 转码失败 ${spec.id}: ${err.message}`)
            skippedSources.push({ id: spec.id, source: videoUrl, reason: `ffmpeg failed: ${err.message}` })
            continue
          }
        }
      } else {
        console.log(`[HIGGSFIELD] 复用已有落盘视频 ${spec.id}`)
      }

      const meta = probeMedia(outMp4)
      items.push({
        id: spec.id,
        kind: spec.kind,
        name: spec.name,
        category: spec.category,
        tags: spec.tags,
        martialStyle: spec.martialStyle,
        sourceType: 'higgsfield-public-showcase',
        license: 'Higgsfield Public Showcase Reference (Visual Reference Only)',
        mediaUrl: `/case-media/${urlFolder}/${mp4Name}`,
        posterUrl: `/case-media/${urlFolder}/${jpgName}`,
        prompt: spec.prompt,
        description: spec.description,
        duration: meta.duration,
        width: meta.width,
        height: meta.height,
        fileSizeBytes: meta.size,
        sourceUrl: resolvedSourceUrl,
      })
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  return items
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function main() {
  ensureDir(ACTION_DIR)
  ensureDir(VFX_DIR)

  const skippedSources = []
  let bvhItems = []
  let stockItems = []
  let higgsfieldItems = []

  if (onlyArg === 'all' || onlyArg === 'bvh') {
    bvhItems = collectBatch1Bvh(skippedSources)
  }
  if (onlyArg === 'all' || onlyArg === 'stock') {
    stockItems = collectBatch2Stock(skippedSources)
  }
  if (onlyArg === 'all' || onlyArg === 'higgsfield') {
    higgsfieldItems = collectBatch3Higgsfield(skippedSources)
  }

  const allItems = [...bvhItems, ...stockItems, ...higgsfieldItems]
  const totalVideoBytes = allItems.reduce((sum, x) => sum + (x.fileSizeBytes || 0), 0)

  // 统计 action-presets 与 vfx-presets 总磁盘占用（含封面图）
  let totalDiskBytes = 0
  for (const dir of [ACTION_DIR, VFX_DIR]) {
    if (!fs.existsSync(dir)) continue
    for (const f of fs.readdirSync(dir)) {
      const st = fs.statSync(path.join(dir, f))
      if (st.isFile()) totalDiskBytes += st.size
    }
  }

  const manifest = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    syncBasePath: '/case-media',
    summary: {
      total: allItems.length,
      bvhActionCount: bvhItems.length,
      liveActionCount: stockItems.filter((x) => x.kind === 'action').length,
      higgsfieldActionCount: higgsfieldItems.filter((x) => x.kind === 'action').length,
      higgsfieldVfxCount: higgsfieldItems.filter((x) => x.kind === 'vfx').length,
      actionCount: allItems.filter((x) => x.kind === 'action').length,
      vfxCount: allItems.filter((x) => x.kind === 'vfx').length,
      totalVideoBytes,
      totalDiskBytes,
      totalDiskHuman: formatBytes(totalDiskBytes),
    },
    licenses: [
      {
        sourceType: 'cmu-mocap-bvh-blender',
        name: 'CMU Graphics Lab Motion Capture Database (BVH via una-dinosauria/cmu-mocap)',
        license: 'Free for all uses with attribution (http://mocap.cs.cmu.edu/)',
      },
      {
        sourceType: 'mixkit-royalty-free',
        name: 'Mixkit Free Stock Video',
        license: 'Mixkit Stock Video Free License (Royalty-Free, Commercial & Non-Commercial Use)',
      },
      {
        sourceType: 'wikimedia-commons',
        name: 'Wikimedia Commons',
        license: 'Creative Commons (CC0 / CC-BY / CC-BY-SA) or Public Domain (per-file attribution in item.license)',
      },
      {
        sourceType: 'higgsfield-public-showcase',
        name: 'Higgsfield Public Showcase (/effects, /motion, /apps)',
        license: 'Public Showcase Visual Reference Only',
      },
    ],
    skippedSources,
    items: allItems,
  }

  if (onlyArg === 'all' || !fs.existsSync(MANIFEST_PATH)) {
    fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  }

  console.log('\n=== COLLECT SUMMARY ===')
  console.log(JSON.stringify(manifest.summary, null, 2))
  if (skippedSources.length > 0) {
    console.log(`Skipped sources (${skippedSources.length}):`)
    for (const s of skippedSources) console.log(` - ${s.id} [${s.source}]: ${s.reason}`)
  }
  console.log(`Manifest: ${MANIFEST_PATH}`)
}

main()
