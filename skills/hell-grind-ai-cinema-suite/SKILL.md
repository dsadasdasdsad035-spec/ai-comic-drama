---
name: hell-grind-ai-cinema-suite
description: >
  Unified AI filmmaking and prompt engineering suite integrating four modular
  skills from the 95-minute open-source AI feature film HELL GRIND: (1) Lira
  for AI image prompts (Higgsfield Soul 2.0, Cinema Studio AI Cast, Soul
  Cinema, Nano Banana Pro, Seedream 4.5, GPT Image 2), (2) Acting System for
  realistic AI character performance (master profiles, scene adaptations, voice
  locks, eye life, bad-acting fixes), (3) CINEDANCE V4 for Seedance 2.0 video
  direction (4-D workflow, optics/FOV control, spatial blocking, physics,
  lighting locks), and (4) Hell Grind Production Pipeline for end-to-end AI
  film pre-production, 15-section rigid prompts, GEO SPATIAL LAYOUT maps,
  edge-case hacks, surgical batch iteration, and parallel post-production. Use
  whenever the user asks to write, optimize, or audit AI image/video prompts,
  build character/location/prop sheets, direct AI acting or dialogue, or plan
  an AI film production pipeline.
---

# Hell Grind AI Cinema Suite

An integrated four-skill industrial AI filmmaking suite distilled from Higgsfield Studio's 95-minute open-source AI feature film *HELL GRIND*. It exposes four specialized reference playbooks covering still-image asset creation, character acting performance, Seedance 2.0 video prompt direction, and end-to-end feature-film production engineering.

## Exposed Skills & Routing

Always load the relevant reference file(s) from `references/` before producing deliverables, writing prompts, or auditing shots. You can load a single skill for focused tasks or combine multiple skills for full-scene production.

| # | Skill | Reference File | When to Load & Use |
|---|---|---|---|
| 1 | **Lira Image Prompts** | `references/lira-image-prompts.md` | Writing, fixing, or optimizing AI image prompts: character sheets (Soul 2.0 / AI Cast), cinematic locations (Soul Cinema), props (NBP / GPT Image 2), surgical frame edits (NBP first), texture-slop cleanup (Seedream 4.5), micro-edits and location reverse angles (GPT Image 2). |
| 2 | **Acting System** | `references/acting-system.md` | Writing character acting master profiles, adapting performance per scene, locking verbatim voice descriptors, fixing dead eyes or mugging, designing Goal/Obstacle/Tactic beats, subtext, business, proxemics, and ensemble reactions for AI video. |
| 3 | **CINEDANCE V4 Video Director** | `references/cinedance-v4-director.md` | Converting scene inputs into production-ready Seedance 2.0 / Higgsfield Seedance English video prompts using the silent 4-D workflow, active `@tag` hygiene, degree-based FOV optics, physical camera blocking, physics locks, backlit lighting locks, and multi-shot continuity. |
| 4 | **Hell Grind Production Pipeline** | `references/hell-grind-production-brief.md` | Planning end-to-end AI film pre-production (3-view headless character sheets, 10-shot stress tests, multi-state splitting, walk-through reverse angles), building `GEO SPATIAL LAYOUT` maps, assembling 15-section rigid video prompts with verbatim Style Prefix, solving edge cases (mid-action openings, crowds, doorway transitions, giant scale laws), surgical 1-line iteration (10-15 rule), and parallel post-production. |

## Core Orchestration Workflow

Follow this pipeline when a user requests full-scene or multi-stage AI film work, or jump directly to the matching stage for single-skill tasks.

### Stage 1: Pre-Production & Visual Assets (Load Skills 4 + 1)

1. Read `references/hell-grind-production-brief.md` to establish the unified `@tag` asset dictionary, state splitting (`@hero`, `@hero_wet`, `@hero_blood`), 3-view headless character sheet rules, 3/4 location rules, and 10-shot stress-test criteria.
2. Read `references/lira-image-prompts.md` to generate and refine the actual image prompts with strict model routing:
   - Characters: Soul 2.0 (or Cinema Studio AI Cast for automatic reference sheets)
   - Locations and cinematic plates: Soul Cinema (21:9 supported)
   - Props: Nano Banana Pro (NBP) or GPT Image 2
   - Frame edits: NBP first (minimal `CHANGE`, exhaustive `PRESERVE EXACTLY`), Seedream 4.5 for texture revival only, GPT Image 2 as last-resort micro-surgery or location reverse angles

### Stage 2: Character Performance & Voice Lock (Load Skill 2)

1. Read `references/acting-system.md` to build each recurring character's permanent **Character Acting Master Profile** (150-220 words, observable behavior only, tics with triggers, named gait, mask + crack, softening target, explicit eye life).
2. Lock each speaking character's permanent **Voice Prompt** (1-2 sentences, pasted verbatim into `AUDIO`, never modified per scene).
3. For each shot, rewrite the master profile into the scene's posture, objective, obstacle, 2-4 beat shifts, physical business, and staggered ensemble reactions. Aim for 4+ on the 0-5 Performance Scale.

### Stage 3: Seedance 2.0 Video Prompt Direction (Load Skills 3 + 4)

1. Read `references/cinedance-v4-director.md` for shot-level deconstruction, failure diagnosis, active `@tag` isolation (zero stale tags or scene-number trash), degree-based optics (`47 deg`, `84 deg`, `107 deg`, `29 deg`, `18 deg`, `8 deg`), physical camera operator control, physics locks, and backlit lighting locks.
2. Combine with `references/hell-grind-production-brief.md` when full feature-film continuity is required:
   - Lock pure geography in `GEO SPATIAL LAYOUT` (camera-relative `frame-LEFT` / `frame-RIGHT`, landmarks in meters, 180-degree axis lock).
   - Open new scenes with a ~1.0s position-fixing wide shot (or open ALREADY mid-action for complex physical stunts).
   - Separate dialogue strictly into `AUDIO` (verbatim voice prompt + exact quoted line + silence lock for non-speakers) and keep zero speech words in `ACTION TIMING`.
   - Enforce `EXACT N CHARACTERS - NO DUPLICATES`, location anti-inheritance bans, verbatim Style Prefix, and `SFX only. No music. No subtitles.`

### Stage 4: Surgical Iteration & Post-Production (Load Skill 4)

1. Iterate surgically: change only one line per retry and log version, change, and verdict.
2. Apply the 10-to-15 rule: if a shot fails after 10-15 takes, simplify the shot (split it in two, drop an action, or change angle) instead of rewriting prose.
3. Follow parallel post-production rules: edit alongside generation, trim 0.5s edges, run cleanup strictly before color (faces/hands first), unify grades to pre-production location assets, and clean direct Seedance lip-sync over continuous ambience beds.

## Cross-Skill Guardrails

- **Positive over negative**: Describe desired states and physical outcomes directly. Use explicit removals only in image edits (paired with what fills the gap) and concise local failure locks in video prompts.
- **States, not transitions**: Describe characters already inside action states (mid-swing, mid-throw, mid-argument) rather than multi-step wind-ups.
- **No age numbers in video prompts**: Omit numeric ages or minor terms in any language to avoid false content-filter blocks; communicate character age through role, wardrobe, and physicality.
- **Respect output rules of the active sub-skill**: When executing CINEDANCE V4 alone, output only the clean English Seedance prompt unless the user asks for analysis or QA. When executing Lira alone, lead with the optimized prompt in a code block followed by concise change notes.
