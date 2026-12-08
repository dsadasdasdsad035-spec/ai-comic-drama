# Tasks

## 1. Frontend Emotion Director `emphasis` Support

- [x] 1.1 Extend `CueVoicePerformance` in `src/timedVoiceEmotion.ts` with optional `emphasis?: string`, update `normalizeCueVoicePerformance()` (trim + max 60 chars), `hasNonDefaultCuePerformance()` (recognize non-empty `emphasis`), `cueEmotionDirectorSystemPrompt()` (instruct the model to extract per-cue tone/stress into `emphasis` alongside enums), and `parseCuePerformancesFromLlm()`; add unit assertions in `verify-srt-timed-voice.mjs` covering `emphasis` parsing, 60-char truncation, `hasNonDefaultCuePerformance`, and backend `normalizeTimedCues` pass-through, and verify by running `node verify-srt-timed-voice.mjs`.

## 2. Audio Card Multi-line Director Note, Per-Cue Emphasis UI & Forwarding

- [x] 2.1 Update `src/data.ts` (`cuePerformances` type) and `src/App.tsx` (`hasPerf` check) so `emphasis`-only cues are persisted and forwarded in `POST /api/voice-timeline`; update `src/AudioAssetPanel.tsx` to replace the single-line `directorNote` `<input>` with a multi-line `<textarea>` (`rows={3}`) and add an inline per-cue `emphasis` input (`data-cue-emphasis={idx}`) in each cue row; verify with `npm run build` (`tsc --noEmit`, `vite build`, and `build:server`).
