# Spec Delta

## Purpose

Enables per-cue emotion and vocal performance direction on canvas audio cards linked to a subtitle card—combining AI-assisted per-cue analysis, manual per-cue overrides in the inspector, and backend TTS performance forwarding without altering the source SRT text.

## ADDED Requirements

### Requirement: Analyze per-cue vocal performance from linked subtitle text
The system SHALL allow an audio card linked to a subtitle card with valid SRT cues to invoke the selected text model to assign per-cue vocal performance attributes (`emotion`, `intensity`, `pace`, `volume`) using the full cue list and an optional director note.

#### Scenario: AI assigns per-cue performance with optional director note
- **WHEN** user links a subtitle card with valid SRT cues to an audio card, optionally enters a director note, and clicks "AI 分析逐句情绪"
- **THEN** system calls the selected text model with all cue indices and texts plus the director note, parses and normalizes the returned per-cue performance array (`emotion`, `intensity` 1–5, `pace`, `volume`), and stores it on the audio card without modifying the linked subtitle card's SRT body

#### Scenario: Block AI analysis when no valid subtitle cues exist
- **WHEN** user clicks "AI 分析逐句情绪" on an audio card that has no linked subtitle card or whose linked subtitle card has no valid SRT cues
- **THEN** system blocks the request and displays an actionable error instructing the user to link a subtitle card with valid SRT content first

### Requirement: Allow manual per-cue performance editing on the audio card
The system SHALL display the linked subtitle cues in the audio card inspector and allow users to inspect, edit, or reset each cue's `emotion`, `intensity`, `pace`, and `volume` independently.

#### Scenario: User overrides a single cue's emotion and pace
- **WHEN** user changes cue #2's emotion to `angry` and intensity to `4` in the audio card's per-cue performance list
- **THEN** system persists the updated `cuePerformances` on the audio card while leaving other cues and the source subtitle card's SRT text unchanged

#### Scenario: User resets per-cue performance overrides
- **WHEN** user clicks the reset action for per-cue performances
- **THEN** system clears the stored `cuePerformances` on the audio card so all cues revert to default neutral/normal delivery

### Requirement: Forward per-cue performance to TTS synthesis in voice timeline
The system SHALL accept an optional `performance` object on each cue in `POST /api/voice-timeline`, normalize supported fields, and pass each cue's performance to the TTS synthesizer while preserving default neutral synthesis when omitted.

#### Scenario: Timed voice synthesis applies per-cue performance
- **WHEN** `POST /api/voice-timeline` receives cues where cue #1 has `{ emotion: "calm", pace: "slow" }` and cue #2 has `{ emotion: "angry", intensity: 4, volume: "loud" }`
- **THEN** system normalizes each cue's performance and passes it to the underlying TTS synthesis call for that specific cue

#### Scenario: Timed voice synthesis without per-cue performance remains backward compatible
- **WHEN** `POST /api/voice-timeline` receives cues without `performance` fields
- **THEN** system synthesizes every cue with default neutral/normal settings identical to prior behavior
