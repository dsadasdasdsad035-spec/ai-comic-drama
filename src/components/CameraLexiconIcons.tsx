import React from 'react'

export type CameraLexiconGroupId = 'geometry' | 'depth' | 'camera' | 'lighting' | 'narrative'

export type CameraLexiconItemMeta = {
  id: string
  group: CameraLexiconGroupId
  shortLabel: string
  fullLabel: string
  desc: string
  /** 白模预演一键插入的导演提示词 */
  cueText: string
}

/**
 * 电影取景器微示意图元数据词典
 * 覆盖 5 大类专业词汇（构图几何 / 景深层次 / 戏剧机位与景别 / 光影构图 / 叙事反差与运镜）
 */
export const CAMERA_LEXICON_META: Record<string, CameraLexiconItemMeta> = {
  // 2.1 构图几何（Geometry）
  rule_of_thirds: {
    id: 'rule_of_thirds',
    group: 'geometry',
    shortLabel: '三分法',
    fullLabel: '三分法构图',
    desc: '三分法：把主体放在井字黄金交点，画面自然耐看、不呆板。',
    cueText: '三分法构图',
  },
  frame_in_frame: {
    id: 'frame_in_frame',
    group: 'geometry',
    shortLabel: '框式构图',
    fullLabel: '框式构图 (Frame in Frame)',
    desc: '框式构图：用门窗或走廊形成画中画，立刻锁定主体并拉出空间纵深。',
    cueText: '框式构图',
  },
  leading_lines: {
    id: 'leading_lines',
    group: 'geometry',
    shortLabel: '引导线',
    fullLabel: '引导线构图 (Leading Lines)',
    desc: '引导线：借道路、栏杆或建筑透视线把观众目光直引向主体。',
    cueText: '引导线构图',
  },
  diagonal_tension: {
    id: 'diagonal_tension',
    group: 'geometry',
    shortLabel: '对角线张力',
    fullLabel: '对角线张力 (Diagonal Tension)',
    desc: '对角线张力：用斜向主轴打破平衡，强化动作冲击与不安动势。',
    cueText: '对角线张力',
  },
  negative_space: {
    id: 'negative_space',
    group: 'geometry',
    shortLabel: '负空间留白',
    fullLabel: '负空间留白 (Negative Space)',
    desc: '负空间留白：大面积纯空环境衬托极小主体，营造孤独与情绪余韵。',
    cueText: '负空间留白',
  },
  looking_room: {
    id: 'looking_room',
    group: 'geometry',
    shortLabel: '视线留白',
    fullLabel: '视线留白 (Looking Room)',
    desc: '视线留白：在人物面朝方向留出呼吸空间，让视线有去处。',
    cueText: '视线留白',
  },
  triangular: {
    id: 'triangular',
    group: 'geometry',
    shortLabel: '三角构图',
    fullLabel: '三角构图 (Triangular)',
    desc: '三角构图：底宽顶尖的几何结构，带来稳重、庄严或三角关系张力。',
    cueText: '三角构图',
  },
  center_symmetry: {
    id: 'center_symmetry',
    group: 'geometry',
    shortLabel: '中心对称',
    fullLabel: '中心对称',
    desc: '中心对称：沿中轴左右镜像排布，突出仪式感、压迫感或绝对秩序。',
    cueText: '中心对称构图',
  },

  // 2.2 景深层次（Depth）
  blurred_foreground: {
    id: 'blurred_foreground',
    group: 'depth',
    shortLabel: '前景虚焦',
    fullLabel: '前景虚焦偷窥 (Blurred Foreground)',
    desc: '前景虚焦偷窥：用虚化前景遮挡边缘，制造偷窥感与强烈前后景层次。',
    cueText: '前景虚焦遮挡',
  },
  shallow_dof: {
    id: 'shallow_dof',
    group: 'depth',
    shortLabel: '极浅景深',
    fullLabel: '极浅景深 (Shallow DOF / Bokeh)',
    desc: '极浅景深：主体锐利、背景化作柔和散景光斑，把注意力全锁在人物。',
    cueText: '极浅景深虚化',
  },
  deep_focus: {
    id: 'deep_focus',
    group: 'depth',
    shortLabel: '深焦全景深',
    fullLabel: '深焦全景深 (Deep Focus)',
    desc: '深焦全景深：前景、中景、远景同等清晰，适合多人物同框调度。',
    cueText: '深焦全景深',
  },
  selective_focus: {
    id: 'selective_focus',
    group: 'depth',
    shortLabel: '局部聚焦',
    fullLabel: '局部聚焦 (Selective Focus)',
    desc: '局部聚焦：精准锁定手部、道具或眼神等关键细节，提示叙事线索。',
    cueText: '局部聚焦细节',
  },

  // 2.3 戏剧机位与景别（Shot & Angle）
  extreme_closeup: {
    id: 'extreme_closeup',
    group: 'camera',
    shortLabel: '大特写',
    fullLabel: '大特写',
    desc: '大特写（ECU）：撑满画幅的眼部或关键细节，放大微表情与心理冲击。',
    cueText: '大特写 ECU',
  },
  medium_closeup: {
    id: 'medium_closeup',
    group: 'camera',
    shortLabel: '中近景',
    fullLabel: '中近景',
    desc: '中近景（MCU）：胸肩以上半身画幅，兼顾表情细腻度与肢体姿态。',
    cueText: '中近景 MCU',
  },
  cowboy_shot: {
    id: 'cowboy_shot',
    group: 'camera',
    shortLabel: '牛仔镜',
    fullLabel: '牛仔镜七分身',
    desc: '牛仔镜（七分身）：头顶至大腿中段，展现气场与手部/腰间动作。',
    cueText: '牛仔镜七分身',
  },
  wide_shot: {
    id: 'wide_shot',
    group: 'camera',
    shortLabel: '全景',
    fullLabel: '全景',
    desc: '全景（WS）：完整交代全身动作与环境空间关系，适合动作与调度。',
    cueText: '全景 WS',
  },
  extreme_wide_shot: {
    id: 'extreme_wide_shot',
    group: 'camera',
    shortLabel: '大远景',
    fullLabel: '大远景',
    desc: '大远景（EWS）：以宏大场景为主、人物渺小，建立世界观与史诗尺度。',
    cueText: '大远景 EWS',
  },
  worms_eye: {
    id: 'worms_eye',
    group: 'camera',
    shortLabel: '贴地虫眼',
    fullLabel: "贴地虫眼 (Worm's-Eye)",
    desc: '贴地虫眼：机位贴近地面极度仰拍，赋予角色或建筑压倒性威慑力。',
    cueText: '贴地虫眼仰拍',
  },
  ultra_wide_16mm: {
    id: 'ultra_wide_16mm',
    group: 'camera',
    shortLabel: '极广角透视',
    fullLabel: '极广角强透视 (16mm Ultra-Wide)',
    desc: '极广角强透视：近大远小夸张拉伸空间，强化临场沉浸与紧迫感。',
    cueText: '16mm 极广角强透视',
  },
  telephoto_135mm: {
    id: 'telephoto_135mm',
    group: 'camera',
    shortLabel: '长焦压缩',
    fullLabel: '长焦压缩 (135mm Telephoto)',
    desc: '长焦压缩：拉近背景并压扁纵深距离，让人物与远景紧密贴合。',
    cueText: '135mm 长焦空间压缩',
  },
  following_shot: {
    id: 'following_shot',
    group: 'camera',
    shortLabel: '背影入画',
    fullLabel: '背影入画 (Following Shot)',
    desc: '背影入画：从角色背后望向前方未知空间，增强跟随探索代入感。',
    cueText: '背影入画跟随',
  },
  low_angle_up: {
    id: 'low_angle_up',
    group: 'camera',
    shortLabel: '低角仰拍',
    fullLabel: '低角度仰拍',
    desc: '低角度仰拍：机位低于视线向上拍，凸显人物高大、强势与英雄气场。',
    cueText: '低角度仰拍',
  },
  high_angle_down: {
    id: 'high_angle_down',
    group: 'camera',
    shortLabel: '高角俯拍',
    fullLabel: '高角度俯拍',
    desc: '高角度俯拍：自上而下审视主体，传达渺小、脆弱或被监控感。',
    cueText: '高角度俯拍',
  },
  ots: {
    id: 'ots',
    group: 'camera',
    shortLabel: '过肩 OTS',
    fullLabel: '过肩镜头 (OTS)',
    desc: '过肩镜头（OTS）：从前方人物肩膀后方拍摄对话者，拉强双人对峙代入感。',
    cueText: '过肩镜头 OTS',
  },
  dutch_angle: {
    id: 'dutch_angle',
    group: 'camera',
    shortLabel: '荷兰斜角',
    fullLabel: '荷兰斜角 (Dutch Angle)',
    desc: '荷兰斜角：地平线倾斜 14°，瞬间制造心理失衡、紧张或悬疑氛围。',
    cueText: '荷兰斜角',
  },

  // 2.4 光影构图（Lighting）
  chiaroscuro: {
    id: 'chiaroscuro',
    group: 'lighting',
    shortLabel: '明暗分割',
    fullLabel: '明暗分割 (Chiaroscuro)',
    desc: '明暗分割：画面一半深暗一半明亮，用强反差刻画内心挣扎与戏剧张力。',
    cueText: '明暗分割戏剧光',
  },
  silhouette_backlight: {
    id: 'silhouette_backlight',
    group: 'lighting',
    shortLabel: '逆光剪影',
    fullLabel: '逆光剪影 (Silhouette Backlight)',
    desc: '逆光剪影：强背光勾勒人物轮廓光晕，主体化作剪影，神秘而高级。',
    cueText: '逆光轮廓剪影',
  },
  warm_cool_split: {
    id: 'warm_cool_split',
    group: 'lighting',
    shortLabel: '冷暖撞色',
    fullLabel: '冷暖撞色纵深 (Warm-Cool Split)',
    desc: '冷暖撞色纵深：冷暖双色光斜向交汇，拉开空间层次与情绪对立。',
    cueText: '冷暖撞色光影',
  },
  spotlight_key: {
    id: 'spotlight_key',
    group: 'lighting',
    shortLabel: '主光聚焦',
    fullLabel: '主光聚焦 (Spotlight Key)',
    desc: '主光聚焦：顶部聚光灯锥形打亮中心主体，四周压暗聚焦舞台核心。',
    cueText: '顶部主光聚焦',
  },

  // 2.5 叙事反差与运镜（Contrast & Motion）
  scale_contrast: {
    id: 'scale_contrast',
    group: 'narrative',
    shortLabel: '巨物反差',
    fullLabel: '巨物反差 (Scale Contrast)',
    desc: '巨物反差：庞大巨物占据大半画幅对比渺小人物，制造震撼压迫感。',
    cueText: '巨物比例反差',
  },
  tight_headroom: {
    id: 'tight_headroom',
    group: 'narrative',
    shortLabel: '压迫顶框',
    fullLabel: '压迫顶框 (Tight Headroom)',
    desc: '压迫顶框：顶部留白极窄或重物压顶，营造窒息、受困与紧迫心理。',
    cueText: '压迫顶框构图',
  },
  dolly_in: {
    id: 'dolly_in',
    group: 'narrative',
    shortLabel: '推轨推进',
    fullLabel: '推 (Dolly In)',
    desc: '推轨推进（Dolly In）：镜头平稳向主体推进，逐步放大情绪与压迫感。',
    cueText: '慢推压迫 Dolly In',
  },
  dolly_out: {
    id: 'dolly_out',
    group: 'narrative',
    shortLabel: '拉轨拉远',
    fullLabel: '拉 (Dolly Out)',
    desc: '拉轨拉远（Dolly Out）：镜头从主体缓缓后撤，揭示周围宏大环境与抽离感。',
    cueText: '拉轨揭示环境 Dolly Out',
  },
  orbit: {
    id: 'orbit',
    group: 'narrative',
    shortLabel: '环绕运镜',
    fullLabel: '环绕 (Orbit)',
    desc: '环绕运镜（Orbit）：机位绕主体弧线旋转，凸显高光时刻与空间立体感。',
    cueText: '环绕运镜 Orbit',
  },
  handheld: {
    id: 'handheld',
    group: 'narrative',
    shortLabel: '手持微晃',
    fullLabel: '手持微晃 (Handheld)',
    desc: '手持微晃（Handheld）：轻微呼吸晃动取景框，带来纪实临场与紧张感。',
    cueText: '手持微晃跟拍',
  },
}

type IconProps = {
  id: string
  active?: boolean
  size?: 'md' | 'sm'
  className?: string
}

/**
 * 电影取景器微示意图（Micro-Diagram SVG）
 * 统一 viewBox="0 0 28 18"、1.25px 细描边、三层透明度层级（外框 0.32 / 辅助虚线 0.24 / 主体焦点 0.92）
 * 100% currentColor + 语义 Token，零硬编码色值
 */
export function CameraLexiconIcon({ id, active = false, size = 'md', className = '' }: IconProps) {
  const width = size === 'sm' ? 24 : 28
  const height = size === 'sm' ? 16 : 18
  const accentColor = active ? 'var(--accent)' : 'currentColor'

  const renderGlyph = () => {
    switch (id) {
      // ===== 2.1 构图几何 =====
      case 'rule_of_thirds':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M10 1.5V16.5M18 1.5V16.5M1.5 6.5H26.5M1.5 11.5H26.5" opacity="0.28" strokeWidth="1" />
            <circle cx="18" cy="6.5" r="1.8" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'frame_in_frame':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect x="6.5" y="4" width="15" height="10" rx="1" stroke={accentColor} opacity="0.92" />
            <circle cx="14" cy="7.5" r="1.5" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
            <path d="M10.5 13.5c.6-2 2-3 3.5-3s2.9 1 3.5 3" opacity="0.92" />
          </>
        )
      case 'leading_lines':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M2.5 15.5L14 6.5L25.5 15.5" opacity="0.86" />
            <path d="M7.5 15.5L14 6.5L20.5 15.5" opacity="0.24" strokeDasharray="2 2" />
            <circle cx="14" cy="6.5" r="1.6" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'diagonal_tension':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M3 15L25 3" stroke={accentColor} opacity="0.92" />
            <path d="M3 11.5L19 3" opacity="0.24" strokeDasharray="2 2" />
            <circle cx="17.5" cy="7" r="1.8" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
          </>
        )
      case 'negative_space':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="21.5" cy="12.5" r="1.7" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'looking_room':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="8" cy="7.5" r="1.8" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
            <path d="M5.5 14c.5-2 1.5-3 2.5-3s2 1 2.5 3" opacity="0.92" />
            <path d="M11.5 7.5H23" opacity="0.32" strokeDasharray="2 2" />
            <path d="M20.5 5.5L23 7.5L20.5 9.5" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'triangular':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <polygon
              points="14,3.8 22.5,14.2 5.5,14.2"
              fill="currentColor"
              fillOpacity="0.16"
              stroke={accentColor}
              opacity="0.92"
            />
          </>
        )
      case 'center_symmetry':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M14 2V16" opacity="0.28" strokeDasharray="2 2" />
            <rect x="5.5" y="5" width="5.5" height="8" rx="0.8" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
            <rect x="17" y="5" width="5.5" height="8" rx="0.8" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
          </>
        )

      // ===== 2.2 景深层次 =====
      case 'blurred_foreground':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect
              x="2.2"
              y="2.2"
              width="9.5"
              height="13.6"
              rx="1.2"
              fill="currentColor"
              fillOpacity="0.16"
              opacity="0.32"
              strokeDasharray="2 2"
            />
            <circle cx="19" cy="9" r="2.6" stroke={accentColor} fill="currentColor" fillOpacity="0.16" opacity="0.92" />
          </>
        )
      case 'shallow_dof':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="6.5" cy="5.5" r="1.2" opacity="0.24" />
            <circle cx="22" cy="6" r="1.4" opacity="0.24" />
            <circle cx="8" cy="12.5" r="1.3" opacity="0.24" />
            <circle cx="21" cy="12.5" r="1.1" opacity="0.24" />
            <circle cx="14" cy="9" r="2.7" stroke={accentColor} fill="currentColor" fillOpacity="0.16" opacity="0.92" />
          </>
        )
      case 'deep_focus':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M5.5 14.5V6.5" stroke={accentColor} opacity="0.92" />
            <circle cx="5.5" cy="5" r="1.2" opacity="0.92" />
            <path d="M14 14.5V8.5" opacity="0.92" />
            <circle cx="14" cy="7" r="1.1" opacity="0.92" />
            <path d="M22 14.5V10.2" opacity="0.92" />
            <circle cx="22" cy="9" r="1" opacity="0.92" />
          </>
        )
      case 'selective_focus':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M8.5 5.5H6.5V7.5M19.5 5.5H21.5V7.5M8.5 12.5H6.5V10.5M19.5 12.5H21.5V10.5" stroke={accentColor} opacity="0.92" />
            <circle cx="14" cy="9" r="1.6" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )

      // ===== 2.3 戏剧机位与景别 =====
      case 'extreme_closeup':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M4.5 9C7 5.5 10.5 4.5 14 4.5S21 5.5 23.5 9C21 12.5 17.5 13.5 14 13.5S7 12.5 4.5 9Z" opacity="0.92" />
            <circle cx="14" cy="9" r="2.2" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'medium_closeup':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="14" cy="6.8" r="2.4" fill="currentColor" fillOpacity="0.16" stroke={accentColor} opacity="0.92" />
            <path d="M8 16c1-3.2 3.2-4.8 6-4.8s5 1.6 6 4.8" opacity="0.92" />
          </>
        )
      case 'cowboy_shot':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="14" cy="5.2" r="1.7" fill="currentColor" fillOpacity="0.16" stroke={accentColor} opacity="0.92" />
            <path d="M10.5 10.5c.6-1.8 1.8-2.6 3.5-2.6s2.9.8 3.5 2.6M11.5 10.5l-.6 5.5M16.5 10.5l.6 5.5" opacity="0.92" />
          </>
        )
      case 'wide_shot':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M2.5 13.2H25.5" opacity="0.28" />
            <circle cx="14" cy="7.2" r="1.2" fill={accentColor} stroke={accentColor} opacity="0.92" />
            <path d="M14 8.6V12M12.3 10H15.7M14 12l-1.2 2.2M14 12l1.2 2.2" opacity="0.92" />
          </>
        )
      case 'extreme_wide_shot':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M2.5 12.2L8.5 7.8L13.5 11L19 6.8L25.5 12.2" opacity="0.32" />
            <path d="M2.5 13.5H25.5" opacity="0.24" />
            <circle cx="14" cy="12.2" r="0.9" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'worms_eye':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M3 15H25" opacity="0.28" />
            <path d="M8.5 15L11.5 3.5H16.5L19.5 15" opacity="0.92" />
            <path d="M14 13.5V6.5M12 8.5L14 6.5L16 8.5" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'ultra_wide_16mm':
        return (
          <>
            <path d="M2.5 2.5Q14 1 25.5 2.5Q27 9 25.5 15.5Q14 17 2.5 15.5Q1 9 2.5 2.5Z" opacity="0.36" />
            <path d="M4 4L11 7.5M24 4L17 7.5M4 14L11 10.5M24 14L17 10.5" opacity="0.28" strokeDasharray="2 2" />
            <circle cx="14" cy="9" r="2.2" stroke={accentColor} fill="currentColor" fillOpacity="0.16" opacity="0.92" />
          </>
        )
      case 'telephoto_135mm':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect x="6.5" y="4.2" width="3.5" height="9.6" rx="0.6" opacity="0.35" />
            <rect x="12.2" y="4.2" width="3.5" height="9.6" rx="0.6" fill="currentColor" fillOpacity="0.16" stroke={accentColor} opacity="0.92" />
            <rect x="18" y="4.2" width="3.5" height="9.6" rx="0.6" opacity="0.55" />
          </>
        )
      case 'following_shot':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M3 12L11 7.5M25 12L17 7.5" opacity="0.24" strokeDasharray="2 2" />
            <circle cx="14" cy="7.5" r="2.1" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
            <path d="M9.2 15.5c.8-2.6 2.6-3.8 4.8-3.8s4 1.2 4.8 3.8" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'low_angle_up':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M4 14.5H24" opacity="0.24" />
            <path d="M14 13.5V4.8M10.5 8.2L14 4.8L17.5 8.2" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'high_angle_down':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M4 3.5H24" opacity="0.24" />
            <path d="M14 4.5V13.2M10.5 9.8L14 13.2L17.5 9.8" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'ots':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path
              d="M2.5 16c.8-4.2 3.2-6.2 6.5-6.2 1.8 0 3.2.8 4.2 2.2V16Z"
              fill="currentColor"
              fillOpacity="0.16"
              opacity="0.38"
              strokeDasharray="2 2"
            />
            <circle cx="19" cy="6.6" r="2" fill="currentColor" fillOpacity="0.16" stroke={accentColor} opacity="0.92" />
            <path d="M15.4 13.8c.7-2 2-3 3.6-3s2.9 1 3.6 3" opacity="0.92" />
          </>
        )
      case 'dutch_angle':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.24" />
            <g transform="rotate(-14 14 9)">
              <rect x="5" y="4.5" width="18" height="9" rx="1.2" stroke={accentColor} opacity="0.92" />
              <path d="M6.5 10.5H21.5" opacity="0.55" />
            </g>
          </>
        )

      // ===== 2.4 光影构图 =====
      case 'chiaroscuro':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M14 1.5H3.5A2 2 0 0 0 1.5 3.5V14.5A2 2 0 0 0 3.5 16.5H14Z" fill="currentColor" fillOpacity="0.22" stroke="none" />
            <path d="M14 2V16" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'silhouette_backlight':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="14" cy="9" r="5" opacity="0.32" strokeDasharray="2 2" stroke={accentColor} />
            <circle cx="14" cy="9" r="2.6" fill="currentColor" stroke="currentColor" opacity="0.92" />
          </>
        )
      case 'warm_cool_split':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <path d="M4.5 2.5L13 15.5" stroke={accentColor} opacity="0.92" />
            <path d="M8.5 2.5L16.5 15.5" opacity="0.28" strokeDasharray="2 2" />
            <path d="M23.5 2.5L15 15.5" opacity="0.88" />
          </>
        )
      case 'spotlight_key':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <polygon points="11.5,2.2 16.5,2.2 21.5,15.5 6.5,15.5" fill="currentColor" fillOpacity="0.14" stroke="none" />
            <path d="M11.5 2.2L6.5 15.5M16.5 2.2L21.5 15.5" opacity="0.35" strokeDasharray="2 2" />
            <circle cx="14" cy="11.2" r="2" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )

      // ===== 2.5 叙事反差与运镜 =====
      case 'scale_contrast':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect x="12.5" y="3" width="12" height="12" rx="1.6" fill="currentColor" fillOpacity="0.16" opacity="0.92" />
            <circle cx="6.5" cy="12.8" r="1.4" fill={accentColor} stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'tight_headroom':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect x="2" y="2" width="24" height="4.8" rx="1" fill="currentColor" fillOpacity="0.22" opacity="0.85" />
            <circle cx="14" cy="9.8" r="2" stroke={accentColor} opacity="0.92" />
            <path d="M10 15.5c.8-2 2.2-3 4-3s3.2 1 4 3" opacity="0.92" />
          </>
        )
      case 'dolly_in':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect x="8.5" y="5.5" width="11" height="7" rx="1" opacity="0.92" />
            <path d="M3.5 3.5L7.5 6M24.5 3.5L20.5 6M3.5 14.5L7.5 12M24.5 14.5L20.5 12" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'dolly_out':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <rect x="9.5" y="6" width="9" height="6" rx="1" opacity="0.72" />
            <path d="M7.5 6L3.8 3.8M3.8 6.2V3.8H6.2" stroke={accentColor} opacity="0.92" />
            <path d="M20.5 6L24.2 3.8M24.2 6.2V3.8H21.8" stroke={accentColor} opacity="0.92" />
            <path d="M7.5 12L3.8 14.2M20.5 12L24.2 14.2" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'orbit':
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <ellipse cx="14" cy="9" rx="8.5" ry="4" stroke={accentColor} opacity="0.88" strokeDasharray="3 2" />
            <circle cx="14" cy="9" r="1.7" fill="currentColor" opacity="0.92" />
            <path d="M20.5 6.8L22.5 8.5L20.2 10" stroke={accentColor} opacity="0.92" />
          </>
        )
      case 'handheld':
        return (
          <>
            <rect x="2" y="2.2" width="24" height="13.6" rx="2" opacity="0.26" strokeDasharray="2 2" />
            <g transform="rotate(3 14 9)">
              <rect x="3" y="3" width="22" height="12" rx="1.8" stroke={accentColor} opacity="0.88" strokeDasharray="3 2" />
            </g>
            <circle cx="14" cy="9" r="1.5" fill="currentColor" opacity="0.92" />
          </>
        )
      default:
        return (
          <>
            <rect x="1.5" y="1.5" width="25" height="15" rx="2" opacity="0.32" />
            <circle cx="14" cy="9" r="2" stroke={accentColor} opacity="0.92" />
          </>
        )
    }
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 28 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`lex-svg ${className}`.trim()}
      aria-hidden="true"
    >
      {renderGlyph()}
    </svg>
  )
}
