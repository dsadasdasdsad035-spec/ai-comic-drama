# Design

## Context

See `proposal.md` for motivation. Canvas audio cards already link to subtitle cards via `srtSourceIds` and call `POST /api/voice-timeline` (`src/TimedVoicePanel.tsx` -> `src/App.tsx` -> `server/app.ts`). The backend `synthesize()` function in `server/app.ts` already normalizes and maps a `performance` object (`emotion`, `intensity`, `pace`, `volume`, `emphasis`) across MiniMax `speech-2.8-hd`, Volc Seed TTS 2.0, APIMart Speech, and ElevenLabs, but `/api/voice-timeline` currently passes `undefined` for `performance` on every cue.

## Goals / Non-Goals

**Goals:**
- Keep subtitle card `srtBody` strictly standard SubRip SRT; store all per-cue performance direction (`cuePerformances`, `directorNote`) on the audio card node.
- Provide a pure helper module (`src/timedVoiceEmotion.ts`) for building the AI director prompt and normalizing/matching LLM JSON output to the current cue list.
- Support both AI one-click per-cue direction and manual per-cue editing/reset in `TimedVoicePanel`.
- Forward each cue's optional `performance` through `normalizeTimedCues()` (`server/voice-timeline.mjs`) into `synthesize()` (`server/app.ts`).

**Non-Goals:**
- Inline emotion tags inside SRT text (e.g. `[angry]`) that would pollute exported `.srt` files.
- Per-cue multi-speaker voice switching UI (keep existing single-card `voiceId` selection).
- Changing how `adelay` / `amix` timing or overflow detection works.

## Decisions

- **Store `cuePerformances` on the audio card keyed by cue index (with text fingerprint fallback)**:
  - Each entry holds `{ emotion, intensity?, pace?, volume? }` aligned with `parseSrtBlocks(subtitle.srtBody)`.
  - If the user edits the subtitle card's SRT later and cue count changes, missing indices fall back to neutral/normal without crashing, and clicking "AI 分析逐句情绪" regenerates the full array for the current cues.
  - *Alternative*: Embed metadata comments or tags inside `srtBody`. Rejected because external editors (剪映/Pr) display raw SRT lines directly.
- **Reuse existing `VoicePerformance` enum vocabulary across frontend and backend**:
  - `emotion`: `neutral | happy | sad | angry | fearful | disgusted | surprised | calm`
  - `intensity`: integer `1..5` (only meaningful when `emotion !== 'neutral'`)
  - `pace`: `slow | normal | fast`
  - `volume`: `whisper | soft | normal | loud | shout`
  - Matching `server/app.ts`'s `VOICE_EMOTIONS` and `server/volc-tts.mjs` avoids translation loss and guarantees immediate compatibility with all existing TTS adapters.
- **Single JSON LLM call for all cues**:
  - `callText({ system, prompt, modelKey, json: true })` returns `{ items: [{ index, emotion, intensity, pace, volume }] }`.
  - Sending all cues together gives the model full dramatic arc context (e.g. calm setup -> angry climax) at minimal latency/cost.

## Risks / Trade-offs

- [Some TTS providers or macOS `say` ignore certain performance dimensions] → Backend `synthesize()` already degrades gracefully per provider; invalid or unsupported values are stripped by `normalizeTimedCues()` so synthesis never fails due to an unsupported emotion field.
- [LLM returns malformed JSON or out-of-range enum values] → `parseCuePerformancesFromLlm()` clamps `intensity` to `1..5`, defaults unknown enums to `neutral`/`normal`, and surfaces a clear retry error if JSON parsing fails completely without overwriting existing user overrides.
