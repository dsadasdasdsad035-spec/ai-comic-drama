---
name: hell-grind-production-pipeline
description: >
  End-to-end industrial AI feature film production methodology distilled from
  Higgsfield Studio's 95-minute open-source AI movie HELL GRIND (2026 Cannes
  Marche du Film). Use for AI film pre-production asset design (3-view headless
  character sheets, 10-shot stress tests, voice and behavior locks, multi-state
  splitting, 3/4 location sheets and walk-through reverse angles), GEO SPATIAL
  LAYOUT mapping, 15-section rigid video prompt assembly, separated dialogue
  audio, deadline edge-case hacks (mid-action openings, crowds, doorway
  thresholds, giant scale laws), surgical 1-line batch iteration (10-15 rule),
  and parallel post-production (edit, cleanup, color unification, direct
  lip-sync sound).
---

# Hell Grind Production Pipeline

Complete end-to-end AI filmmaking methodology distilled from Higgsfield Studio's 95-minute open-source AI feature film **HELL GRIND** (screened at the 2026 Cannes Marche du Film, License: `OWL-P-NL-1.0`).

---

## 1. Project Metrics & Model Stack

### Production Scale
- **Runtime**: 95 minutes (95:59). Every frame is AI-generated (no cameras, no live actors, no physical sets).
- **Team & Schedule**: 15 people (director group + prompt engineers each owning a block of scenes), budget under $500K, 14 days of active video generation after asset lock and before post-production.
- **Asset Scale**: 115,446+ generation records / 115,586 assets managed in Higgsfield Cinema Studio and Canvas across scene folders (`Assets`, `1. COLD OPEN`, `Flashbacks`, `Credits`, `Regenerations`, `Series`, `Scene 13` through `Scene 74C`).
- **Scalability**: The pipeline is rule-driven, not headcount-driven. It scales down cleanly to a team of one.

### Core Model & Tooling Stack

| Production Role | Model / Tool | Primary Use |
|---|---|---|
| Video & Lip-Synced Speech | **Seedance 2.0** | Shot generation, direct diegetic dialogue, SFX |
| Base Faces & Cinematic Locations | **Soul Cinema** (plus Soul 2.0 / AI Cast) | Pore-level skin realism, atmospheric film locations |
| Point Image Edits & Texture Pass | **Nano Banana Pro (NBP)** & **Seedream 4.5** | Local wardrobe/scar/blood edits, texture revival |
| In-Frame Text, Props & Reverse Angles | **GPT Image 2** | Product-realistic props, typography, location view changes |
| Central Asset Hub | **Higgsfield Canvas & Cinema Studio** | Visual boards grouped by zone with team notes |
| Prompt Engineering | **Claude + Modular Skills** | Full project folder context + `Lira`, `Acting System`, `CINEDANCE V4` |

### Core Problem Solved
Video generation models have **no memory across shots**. Incomplete descriptions cause identity drift, teleporting characters, broken geography, drifting voices, and mismatched grades. This pipeline eliminates guesswork through locked assets, explicit spatial maps, behavior-based acting, and a rigid 15-section prompt skeleton.

---

## 2. Pre-Production: Assets & Locking Rules

Every asset is a strict pair: **Text Descriptor** (pasted word-for-word into every prompt) + **Image Reference** (visual anchor), stored under one unified `@tag` dictionary across documents, prompts, and UI (e.g., `@roco`, `@roco_wet`, `@loc_cave_front`).

### 2.1 The 3-View Headless Character Sheet
Build every character sheet with three panels:
1. **Large 3/4 portrait close-up** of the face (turned slightly, not straight-on).
2. **Front full-body view WITH NO HEAD** - removing the head from the small full-body figure forces video models to sample facial identity exclusively from the high-resolution portrait on wide shots.
3. **Back full-body view** - locks rear silhouette, hair back, and wardrobe details.

### 2.2 Face Generation & "Keep Sheets Boring on Purpose"
- Generate base faces in **Soul Cinema** (best skin texture, creative variation per prompt).
- **Pick believable over beautiful**: an idealized face looks plastic and fake once animated in video.
- **Mandatory eye catch-lights**: even dark eyes need a visible light reflection in the pupil; without it, the face looks dead and cannot act in video.
- **Neutral sheet discipline**: neutral grey backdrop, flat lighting, pore-level real skin, zero retouching. Never bake film grain, cinematic lenses, or heavy grading into character sheets; cinematic lighting belongs in location assets and video prompts.

### 2.3 Point Edits Only (The Single-Pass Rule)
- Add clothing changes, scars, dirt, or blood as point edits in **Nano Banana Pro** or **Seedream 4.5**, then manually composite **ONLY the changed region via mask** onto the original sheet in a graphics editor.
- **Hard Rule**: Never run a full character image through a generative model twice. Every full extra pass destroys skin pores, drifts color, and turns faces symmetrical, plastic, and lifeless.

### 2.4 The 10-Shot Stress Test
Before locking any asset, generate **10 test shots** across different poses, lighting conditions, co-stars, and real scene lighting:
- Require **10/10 instant recognizability**, including when sharing the frame with other characters (solo-stable assets often break in two-shots).
- If the test fails, fix the **text descriptor**, not the model, and re-test.

### 2.5 Voice Lock (Not an Image Asset)
Seedance holds 3-4 distinct voices per character within one tonality only when explicitly locked:
- Lock register, tempo, accent, and vocal manner in pre-production.
- Paste verbatim into the `AUDIO` block every time the character speaks; never adapt per scene.
- Stress-test voice stability across takes just like visual assets.

```text
Voice: deep, gravelly bass-baritone; slow, calculated pacing; London street accent; menacing calm - he never raises his voice.
```

### 2.6 Behavior Profile Lock
Write one source-of-truth **behavior profile paragraph** per character before shooting: movement weight, hand habits, nervous tics, eye behavior, and exact breakdown patterns under pressure.
- Adapt this core profile to each scene's posture and action.
- **Transfer, never delete**: if a habit is physically blocked (e.g., a pacer sitting on a sofa), transfer that nervous energy into swaying, finger-tapping, or jagged gestures.

### 2.7 Separate Asset Per State
Never mix states inside a single description. Splitting states is cheaper than fighting cross-shot bleed:
- **Characters**: `@roco`, `@roco_wet`, `@roco_blood`, each with its own sheet and descriptor.
- **Locations**: day, night, and rain are three separate assets.
- **Props**: e.g., the key artifact had three versions - (1) full close-up version, (2) small bloodied palm-reveal version, and (3) "hidden" clenched-fist version forbidding the crystal and permitting only blue light between fingers.

### 2.8 Building Locations for Camera Coverage
- **Shoot in 3/4 view, never flat frontal**: frontal pictures become flat wallpaper on wides and force hallucinated surroundings past the frame edges. A 3/4 view encodes depth for near-360 coverage.
- **Plant spatial anchors**: every room needs landmarks (column, lamp, sofa) so blocking says "at the lamp, facing the door" rather than "in the room".
- **Single light logic**: one primary light source, one shadow direction, never two suns.
- **Two ways to generate reverse angles**:
  1. **Image edit**: generate the reverse corner in **GPT Image 2** or **Nano Banana Pro** (with explicit mirrored layout), matching the original soft focus.
  2. **Video walk-through extraction**: generate a slow empty-room walk-through video in **Seedance** (which extrapolates the other walls consistently with your sheet), screenshot the needed angle, and run a texture/lighting pass in **Seedream 4.5** or **Nano Banana Pro**.

### 2.9 Explicit Reference Role Binding & Anti-Inheritance
Name the exact role of every `@tag` in `ACTIVE REFERENCES` and always attach an explicit anti-inheritance ban to location references:

```text
@roco for character reference - bare-chested, the crystal sheathing his right arm from wrist to shoulder, blood dried under his nose.
@jax for character reference - carrying two food trays.
@rein for character reference - tablet in her left hand, screen alive.
@loc_training_room for location reference - take only the space and the texture: raw concrete, black rock walls, the round mat, the hard light above it. Do not use as a starting frame, do not inherit the composition, the angle or the grade.
```

---

## 3. The 15-Section Rigid Video Prompt Skeleton

Prompts can run **3,000-4,000 words** when complex; length is not the enemy, **overloaded beats are** (keep every timing beat to **max 3 short sentences**). Follow all 15 sections in order:

1. `SCENE CONTEXT` - Mandatory header `EXACT N CHARACTERS - NO DUPLICATES: [NAMES]`, plus location, time of day, situation, and take duration.
2. `ACTIVE REFERENCES` - Character and location `@tags` with explicit roles, states, and location anti-inheritance ban.
3. `LOCATION MAP` - Pure spatial geography (`GEO SPATIAL LAYOUT`), copied unchanged across every shot of the scene.
4. `FIRST FRAME AND SPATIAL BLOCKING` - Exact frame-1 positions (no empty establishing beat or frame-1 camera sweep unless intentional).
5. `FORMAT MODE` - Single continuous take or explicit hard cuts, duration, real time, no speed ramps.
6. `OPTICS` - Field of view / lens feel, camera height, distance to subject, focus depth.
7. `CAMERA` - Physical camera behavior woven into action + explicit forbidden moves (no push, no zoom, no whip).
8. `ACTION TIMING` - Second-by-second beats (`0.0-1.0s`, `1.0-4.0s`, etc.), max 3 short present-tense sentences per beat.
9. `PHYSICS` - Real weight, inertia, contact shadows, liquid/fabric/breath mechanics.
10. `LIGHTING` - Single motivated light source, direction, shadow falloff, no camera-side beauty fill.
11. `AUDIO` - Diegetic ambience, SFX, verbatim voice descriptors, exact quoted lines, silence locks; mandatory `SFX only. No music. No subtitles.`
12. `CHARACTER ACTING` - Per character: emotional state, want, what is hidden, dominant body rhythm, visible habits, and what shifts across the shot.
13. `STYLE` - Verbatim `Style Prefix` constant.
14. `QUALITY` - 8K detail, pore-level skin, temporal stability, zero jitter/flicker, reference lock at all distances.
15. `POSITIVE CONSTRAINTS` - Exact character and prop counts (`"exactly ONE mannequin, NEVER render a second one"`), anatomical/side locks, scale laws, axis lock, plus closing technical tags.

### Complete 15-Section Worked Example (Training Hall - 12s Continuous Take)

```text
SCENE CONTEXT
EXACT 3 CHARACTERS - NO DUPLICATES: ROCO, JAX, REIN. Underground base, training hall, day. ROCO has been drilling alone for hours; JAX and REIN come in late with food and find the room wrecked. One continuous 12-second shot, no cuts.

ACTIVE REFERENCES
@roco for character reference - bare-chested, the crystal sheathing his right arm from wrist to shoulder, blood dried under his nose.
@jax for character reference - carrying two food trays.
@rein for character reference - tablet in her left hand, screen alive.
@loc_training_room for location reference - take only the space and the texture: raw concrete, black rock walls, the round mat, the hard light above it. Do not use as a starting frame, do not inherit the composition, the angle or the grade.

LOCATION MAP
The round training mat sits at the center of the hall under one hard overhead light. The door is in the far wall at frame-LEFT, about eight metres from the mat. Five smashed mannequins lie scattered at CENTER-RIGHT, one still rocking on its base. A bench with two trays stands at frame-RIGHT, two metres off the mat. The camera lives on the door side of the room and never crosses that line.

FIRST FRAME AND SPATIAL BLOCKING
First frame is already the full room: ROCO planted at the center of the mat, torso angled to frame-LEFT, gaze down on the broken mannequins; the open door at frame-LEFT with JAX and REIN just inside it, trays in hand, two metres apart. No empty establishing beat, no camera move on frame one.

FORMAT MODE
Single continuous take, 12 seconds, real time, no cuts, no speed ramps.

OPTICS
~40 degree wide, camera low at chest height, six metres from the mat, deep enough focus to hold the door and the mannequins in one read; the crystal arm stays sharp.

CAMERA
Calm breathing handheld that holds its framing - a slow reframe of a few degrees when ROCO turns his head, nothing more. No push, no zoom, no whip.

ACTION TIMING
0.0-1.0s - the room holds: positions fixed, one mannequin still rocking.
1.0-4.0s - the door swings; JAX and REIN step in and stop at the edge of the mat, trays held.
4.0-8.0s - ROCO's eyes find them before his head turns; chest pumping in short pulls, the blood untouched, the jaw setting once.
8.0-12.0s - he speaks; the smile cracks on all three at once; nobody steps toward anybody.

PHYSICS
The crystal arm has real weight - it drags the right shoulder low and swings a beat behind the body. The rocking mannequin loses momentum and settles. Trays carry liquid: the cups tilt and steady when JAX stops. Breath is audible work, not decoration.

LIGHTING
One hard overhead source above the mat: ROCO lit from above, eye sockets in shadow, the crystal catching a cold edge; the door area falls two stops darker; no fill from the camera side.

AUDIO
Diegetic only - the hum of the hall, one mannequin creaking to a stop, footsteps and trays. ROCO voice (verbatim): "A worn-out voice in his twenties, dry and low, humour used as armour." His line, and nothing else: "You're late." Nobody else speaks. No music.

CHARACTER ACTING
ROCO - burnt out and still going; wants one more clean hit before anyone sees him fail; hides that the arm is winning; heavy planted rhythm, slow recovery; re-arms his face when the door opens.
JAX - carries the reaction: the grin holds a half-beat too long, then drops as he reads the room.
REIN - reads the damage before the person: eyes sweep the broken mannequins, then the arm, then his face; the tablet lowers without her noticing.

STYLE
[Style Prefix, pasted word for word]

QUALITY
8K detail, pore-level skin, no jitter, no flicker; the three faces stay exactly their references at every distance.

POSITIVE CONSTRAINTS
Exactly three people in the hall, and no one else. Exactly ONE crystal arm, on ROCO's right arm, wrist to shoulder - never on the left, never spreading past the shoulder. FIVE smashed mannequins, never re-rendered as intact, never multiplied. Two trays, never more. The camera stays on the door side of the room for all twelve seconds. Photoreal. NON-IP. 16:9. 12s. SFX only. NO CGI. Cinematic.
```

### Verbatim Style Prefix Constant & Closing Tags

Paste verbatim into `STYLE`:

```text
Style: 8K IMAX. Photorealistic - no 3D render, no game engine, no game-cutscene aesthetic.
Cinematography: floating immersive camera that lives with the actors; natural motivated light; painterly composed frames, strong silhouettes against the light.
Lighting: Natural light only - contre-jour backlight, camera on shadow side, atmospheric haze throughout. Key light from sky and windows only.
Color: 60:30:10 - dominant / secondary / accent.
Camera: Physical cine lens. 180-degree shutter motion blur.
Skin: Pore-level realism - vellus hair, asymmetric moles, capillary flush, pore-shadow matching on-set light.
Acting: Hollywood - micro-pauses before reactions, precise eye-line, wet living eyes with catch-lights, visible breath and chest rise.
Physics: Gravity and inertia respected - mass has real weight, correct contact shadows. No floating props.
Composition: Rule of thirds + golden ratio. Every person moving from frame one.
Continuity: Characters, props, environment identical across every cut. No identity drift.
Technical: 24fps smooth motion. 8K detail. No jitter.
Audio: Environmental SFX only. No music. No subtitles.
```

Mandatory closing line in `POSITIVE CONSTRAINTS`:

```text
Photoreal. NON-IP. [aspect ratio]. [duration]s. SFX only. NO CGI. Cinematic.
```

---

## 4. Spatial Geography (`GEO SPATIAL LAYOUT`) & 1st-Second Seam Lock

Write `GEO SPATIAL LAYOUT` once per scene (pure spatial map - no heroes, no actions) and paste unchanged into every shot's `LOCATION MAP`:

```text
GEO SPATIAL LAYOUT (locked across every shot - pure spatial map):
- PLATFORM = raised circular ritual stone disc at the edge of a cliff.
- ALTAR-MONOLITH: at the cliff edge, MID-RIGHT position relative to the platform.
- RITUAL CENTER: CENTER-LEFT, ~3 m from the altar.
- 180-DEGREE AXIS: camera ALWAYS stays on the corpse-field side - it NEVER crosses the line.
- BACK-LIGHTING: crimson horizon glow comes from BEHIND the platform, rim-lighting silhouettes from camera's perspective.
```

**Spatial Rules**:
- Use camera-relative directions only (`frame-LEFT`, `frame-RIGHT`, `CENTER-RIGHT`), never character-relative left/right.
- Anchor positions to landmarks with approximate distances in meters.
- Declare the camera side and 180-degree axis explicitly; after every cut, re-state who stands where and where they look.
- Stage static dialogue in a **corner of the room**, not an open hall, to limit the model's freedom to rearrange characters.

### First-Second Wide Shot & Audio-Tail Seam Hack
Open new scenes with a `~1.0s` static wide shot so the model locks positions and light before action starts. Add a short syllable (`"hm"`) or feed the tail of the previous clip's closing line into that first second so rhythm and tone glue across the cut:

```text
FIRST FRAME AND SPATIAL BLOCKING
SHOT 1 (~1.0s) - a wide that FIXES THE POSITIONS and does nothing else: ROCO planted at the center of the mat, five smashed mannequins at CENTER-RIGHT, the door open at frame-LEFT with JAX and REIN one step inside it, trays in hand. No camera move, no action beat.

AUDIO
Over that first second, the tail of the previous clip's line arrives on REIN's lips as she walks in: "...I've got the coordinates." ROCO's eyes find her before his head turns.

ACTION TIMING
1.0s onward - ROCO answers into the same rhythm, dry and worn: "You're late."
```

---

## 5. Living Acting & Separated Dialogue Audio

*(For full acting theory, master profile format, and bad-acting atlas, read `references/acting-system.md`.)*

### Production Acting Rules
- **Behavior over emotion labels**: ban `"sad"`, `"angry"`, `"shocked"`. Write muscle physics (jaw clenching, shallow chest pulls, shoulder drag, nostril flare) + `INNER (unspoken)` intention lines.
- **Goal + Obstacle + Tactical Shift**: `jokes -> fails -> pushes -> fails -> begs`, every shift visible in posture, pause, or tempo.
- **Phased blinking & micro-life**: write explicit blink rhythms (`one lazy blink, a quick DOUBLE-BLINK, one HARD reset-blink`), eyes arriving before head turns, and one micro-event every 1-2s. Describe stillness as **held tension**, never `"nobody moves"`.
- **Three life-giving separators**: (1) listener reacts mid-sentence before speaker finishes, (2) emotional tail (uneven breath/hands) persists into the next clip, (3) keep hands busy so **stopping the task** is the strongest dramatic accent.

### Separated Dialogue Audio Rules
- Build every spoken beat in order: `Voice + emotion -> quoted line -> physical action -> facial reaction`.
- **Hard separation**: spoken text lives **ONLY in `AUDIO`**; zero speech words inside `ACTION TIMING`.
- **Anti-ad-lib lock**: everyone speaks ONLY the quoted line; non-speakers stay completely silent; visual laughs/breaths in action explicitly specify `"with no sound"`.
- **Mix & Seams**: close-mic clean voices, ambience underneath ducking on speech; phonetic transcription for rare names; open follow-up clips with the previous closing line when emotional continuity matters.

---

## 6. Wording Safety, Deadline Edge-Case Hacks & Batch Iteration

### Wording & Ban Dictionary

| Avoid | Use Instead | Why |
|---|---|---|
| `dark` | `low key` | Prevents crushed exposure / model penalty |
| `jolting` | `rapid motion` | Prevents erratic frame jitter |
| Any numeric age / `"kid"` / `"teen"` (any language) | Role, wardrobe, action | Avoids strict minor content-filter blocks |
| `does NOT fall on his back` | `falls on his stomach` | Models ignore negation or render negated verb |
| `nobody moves` / `frozen` | `held tension`, `chest rises slowly` | Prevents mannequin-like frozen frames |

### Four Deadline-Born Edge-Case Hacks
1. **Complex Action Opens Mid-Action**: never put a complex stunt in the middle of a clip. Open frame 1 **already mid-action** (`"he is ALREADY mid-swing, the door ALREADY cracking"`) and move the approach into a separate shot.
2. **Crowds as One Composite Asset**: treat a crowd as one composite "character" asset with height/wardrobe ranges, plus 1-2 lead-extra assets for close-ups. State explicit counts (`"20+"`) on medium shots.
3. **Threshold Space Transitions**: load both `@loc` assets in one prompt and bridge them across a doorway with sharp light/palette contrast (`"a warm amber room, a cold blue corridor beyond the arch"`).
4. **Giants & Scale Law**: pair an explicit physical comparison with a human figure in frame and a frame-crop constraint:

```text
POSITIVE CONSTRAINTS
THE SCALE LAW - VISIBLE PROOF IN THE PICTURE: the stone guardian stands THIRTY METRES tall - his head is lost in the darkness of the dome, his open palm is as wide as a family car, and ROCO at his foot reaches just above the ankle. In every frame the guardian's silhouette is at least FIVE TIMES the height of the human figure beside him, and the frame cannot hold both his feet and his head at once. A guardian that reads as a large man, or fits comfortably in frame next to a standing human = failed shot.
```

### Batching, Surgical Iteration & The 10-15 Rule
- Organize prompts in scene-block shotlist files sharing constant descriptors and Style Prefix.
- **Change only ONE line per iteration** and log every take (`Shot ID`, `Version`, `Single Line Changed`, `Verdict`, `Next Action`).
- **10-to-15 Rule**: if a shot fails to converge in 10-15 tries, stop rewriting words and **simplify the shot** (split in two, drop an action, or change angle).

---

## 7. Parallel Post-Production

1. **Parallel Editing**: edit scenes as batches arrive so the editor orders missing cutaways or wider coverage immediately.
2. **Aggressive Pacing & Edge Trim**: AI takes feel slow; cut aggressively and trim the **first and last 0.5 seconds** where edge drift occurs.
3. **Cleanup Pass (Strictly Before Color)**: retouch small artifacts frame-by-frame (extra fingers, boiling textures, fake signage); regenerate broken shots from the saved prompt with one surgical line changed. **Priority #1: face and hand close-ups.**
4. **Color Unification**: first unify neighboring shots (each generation has its own baked grade) to match the look baked into pre-production location assets.
5. **Direct Lip-Sync Sound**: clean Seedance's direct lip-synced dialogue (denoise, match timbre, place in room acoustics); use studio ADR only for unusable clips. Lay continuous room ambiences to glue cuts together; add music exclusively in post.

---

## 8. The Five Core Laws

1. **Assets first**: lock and 10-shot stress-test every character, location, and prop before generating a single scene shot.
2. **Describe everything, every time**: models have zero memory; paste locked descriptors and GEO maps verbatim.
3. **Change one thing at a time**: full rewrites break what worked; iterate one line at a time and log everything.
4. **Give the model less freedom**: corners over open rooms, anchors over empty space, maps over guesswork, one clear action per shot.
5. **Simplify the shot, not the words**: past 10-15 failed takes, split the shot or reduce complexity.
