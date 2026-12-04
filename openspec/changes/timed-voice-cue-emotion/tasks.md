# Tasks

## 1. Backend Per-Cue Performance Forwarding

- [x] 1.1 Update `normalizeTimedCues()` in `server/voice-timeline.mjs` to validate, normalize, and preserve an optional `performance` object (`emotion`, `intensity` 1–5, `pace`, `volume`) on each cue (dropping invalid/neutral-default fields cleanly), and update `POST /api/voice-timeline` in `server/app.ts` to pass `cue.performance` into `synthesize()` instead of `undefined`; add unit assertions for per-cue `performance` normalization and pass-through in `verify-srt-timed-voice.mjs` and verify by running `node verify-srt-timed-voice.mjs` and `npm run build:server`.

## 2. Frontend AI Emotion Director Helpers

- [x] 2.1 Create `src/timedVoiceEmotion.ts` with `CueVoicePerformance` type, UI option labels, `cueEmotionDirectorSystemPrompt()`, `cueEmotionDirectorUserPrompt(cues, directorNote)`, and `parseCuePerformancesFromLlm(rawText, cueCount)` (clamping `intensity` 1–5, normalizing unknown enum values to neutral/normal, and stripping markdown fences); add pure-function assertions in `verify-srt-timed-voice.mjs` covering prompt construction, valid JSON parsing, out-of-range clamping, and invalid JSON rejection, and verify by running `node verify-srt-timed-voice.mjs`.

## 3. Audio Card UI, Persistence & Generation Wiring

- [x] 3.1 Extend `TimedVoiceCue` in `src/api.ts` and audio card node data / project asset serialization (`src/data.ts`, `src/App.tsx`, `src/canvasShots.ts`) to persist optional `cuePerformances` and `directorNote` on audio cards, and attach each cue's performance when calling `generateTimedVoice()` in `src/App.tsx`; verify with `tsc --noEmit`.
- [x] 3.2 Update `src/TimedVoicePanel.tsx` to add an optional `导演说明` input, an `AI 分析逐句情绪` button (calling `callText` with `json: true` and writing normalized `cuePerformances` without modifying the linked subtitle card's `srtBody`), a compact per-cue performance editor list (emotion, intensity, pace, volume per cue) with a reset button, and clear empty-subtitle blocking feedback; verify with `npm run build` (`tsc --noEmit`, `vite build`, and `build:server`).

## 4. End-to-End Canvas Verification

- [x] 4.1 Verify on the running app canvas: (a) link a subtitle card with multi-line SRT to an audio card, enter an optional `导演说明`, click `AI 分析逐句情绪`, and confirm per-cue emotions populate while the subtitle card's `srtBody` stays untouched; (b) manually tweak one cue's emotion/intensity and confirm it persists; (c) click `按字幕生成配音` and confirm `POST /api/voice-timeline` receives per-cue `performance` and generates audio; and (d) confirm clicking reset clears per-cue overrides and an unlinked audio card blocks AI analysis with a clear error.
