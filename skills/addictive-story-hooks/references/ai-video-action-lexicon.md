# AI 视频高粘性英文物理动作词库与声画规范

本规范面向 `gflow`、`Seedance`、`Kling`、`Runway`、`Sora` 等主流 AI 视频模型。AI 视频模型拍不出抽象心理活动，所有"上瘾感"必须翻译为可渲染的**动作进行态、物理形变、反应延迟、外观锚点与精确声画卡点**。

## 一、 核心提示词转换铁律

### 1. 用"动作进行态"替代"静态结果"

- 差 (静态摆拍，无留存力): `two cats are happy after cooking`
- 优 (状态突变 + 瞬时反差): `mid-high-five paw celebration suddenly freezing mid-air, both cats snapping heads down to stare in wide-eyed shock`

### 2. 单镜单焦点 + 道具承载张力

- 每个 3-6 秒镜头只保留 **1 个核心视觉锚点** 和 **1 个清晰动作矢量**，避免多主体同时做复杂动作导致模型崩坏或观众找不到钩子。
- 优先让**道具物理状态变化**承担悬念（滴落的汗珠、跳动的倒计时、裂开的玻璃、抽出的刀锋、沸腾溢出的汤汁），比让角色站着说台词更稳、更有冲击力。

### 3. 跨镜一致性: 强制绑定 2 个"不完美外观锚点"

在多镜连续剧情中，只写"a young man"或"a white cat"极易漂移。每条短片在 S01 前必须为主角和核心道具锁定 **2 个具体、略带不完美特征的视觉锚点**，并在每一镜英文 Prompt 中简短复用:

- 角色示例: `scruffy orange tabby cat with a notched left ear and a frayed red rope collar`
- 人物示例: `tired mechanic in a grease-stained olive jacket with a cracked wristwatch on left wrist`
- 道具示例: `chipped enamel mug with a faded blue rim`, `rusted iron key tied with a knotted yellow string`

### 4. 禁用空洞形容词 -> 物理效果替换表

严禁在英文 Prompt 中堆砌模型无法执行的空洞情绪/审美词，必须改写为镜头、光线与物理细节:

| 禁用空洞词 | 替换为具体可拍的物理/镜头描述 |
| :--- | :--- |
| `stunning` / `amazing` / `perfect` | `crisp rim lighting catching airborne water droplets`, `razor-sharp micro-texture on wet metal` |
| `dramatic` / `intense` / `scary` | `harsh low-angle shadow stretching across the wall`, `tight handheld push-in with subtle lens shake` |
| `hilarious` / `funny` / `awkward` | `a beat of stiff deadpan silence followed by a sharp delayed double-take` |
| `nervous` / `panicked` / `anxious` | `trembling fingers gripping the ledge, a single bead of sweat sliding past the eyebrow` |
| `angry` / `furious` | `jaw clenching tight, eyebrows slamming downward, knuckles turning pale around the handle` |

---

## 二、 高粘性英文物理动作词库 (可直接嵌入 Prompt)

### 1. 临界失衡与极限险象 (适配 H1 / H11)

- `teetering precariously on the narrow edge, arms flailing for balance`
- `wobbling violently from side to side before tipping over in slow tension`
- `sliding inch by inch toward the cliff drop, stopping mere millimeters from falling`
- `heavy iron door grinding shut, shrinking the narrow gap as fingers strain to reach the key`
- `liquid meniscus swelling above the cup rim, trembling on the verge of spilling`

### 2. 动作抢跑、扑空与物理碰撞 (适配 H3 / H5 / H14)

- `explosive mid-air lunge, overshooting the target and face-planting straight into the mud`
- `tugging backward with full body weight until the rope snaps, launching both tumbling backward`
- `domino-style chain reaction toppling shelves one after another`
- `springing sideways in a frantic scramble, kicking up a burst of dust and loose pebbles`
- `launching upward on impact, body twisting helplessly in mid-air`

### 3. 喜剧与惊愕的"迟滞反应" (喜剧灵魂，适配 H2 / H8 / H10)

- `a half-second beat of stunned silence, then a snappy delayed double-take`
- `freezing dead in tracks, smile slowly collapsing into wide-eyed dread`
- `stiff mechanical head-turn inch by inch toward the looming shadow behind`
- `frozen in rigid shock with both paws clutching head, jaw dropping open`
- `smug smirk shattering instantly as eyes lock onto the revealed emblem`

### 4. 材质与状态剧变 (通感爽点，适配 H4 / H7 / H13)

- `dry fluffy fur instantly soaked and flattened against the body in a single splash`
- `fluffy tail puffing up twice its size in sudden alarm`
- `crisp translucent splash bursting upward like liquid glass`
- `hairline cracks spider-webbing rapidly across the tempered glass surface`
- `muddy crust blasting away under a clean water jet, revealing gleaming snow-white porcelain`
- `thick billowing white steam erupting upward the moment the heavy lid lifts`
- `fabric seam ripping open to expose pulsing blue-lit mechanical gears beneath`

### 5. 上帝视角信息差与模式中断运镜 (适配 H9 / H12 / H15 / H16)

- `sharp rack focus shifting from the cheerful foreground face to a glowing red dot in the blurred background`
- `whip pan snapping 180 degrees to expose the silent pursuer standing inches away`
- `abrupt cut from smooth rhythmic symmetry to jittery close-up chaos`
- `rapid crash-zoom onto the tiny hidden detail inside the doorway`
- `seamless match-cut continuing the exact downward strike from the previous frame`

---

## 三、 声画卡点锚定与 `+/-0.3s` 配音避让规范

高完播短片的节奏由**画面动作波峰 + 物理发声瞬间**共同锁定:

1. **单镜单主声点**: 在分镜表中为每一条 5-6 秒单镜明确标注 **1 个精确到 0.1 秒的物理发声瞬间**（例如 `1.8s 入水炸响`、`3.5s 蒜弹脑门脆响"咚"`、`4.2s 掀锅盖蒸汽嘶鸣`）。
2. **配音避让气口 (`+/-0.3s`)**: 所有角色台词或人声必须避开发声瞬间前后 **0.3 秒**，绝不让台词盖过最解压、最爆笑或最惊悚的物理音效。
3. **静默蓄力技巧**: 在关键反转或碰撞爆发前 **0.5 秒** 刻意拉静音（仅留呼吸、心跳或滴水声），再在卡点帧爆出清脆物理音效，可显著放大预期差冲击力。

## 四、 动作跨镜剪辑 (Action Match-Cut) 粘合模板

为了彻底消灭切镜瞬间的注意力断层，优先让一个高能物理动作横跨相邻两镜:

- **起势 -> 落地**: S(n) 镜 `4.5-5.0s` 举锤高悬 / 抬脚蓄力 / 伸手握门把 -> S(n+1) 镜 `0.0-1.0s` 锤落碎裂 / 踹门爆开 / 门内异象迎面扑来。
- **抛出 -> 命中**: S(n) 镜末尾物件飞离手心冲向画外 -> S(n+1) 镜开头物件从画外飞入精准砸中目标。
- **视线触发 -> 真相揭晓**: S(n) 镜末尾角色瞳孔骤缩猛抬头 -> S(n+1) 镜开头直接切主角视角的惊悚/荒诞全貌。
