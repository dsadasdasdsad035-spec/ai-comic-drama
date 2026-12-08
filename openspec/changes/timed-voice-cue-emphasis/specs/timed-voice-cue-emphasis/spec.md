# Spec Delta

## Purpose

Extends the canvas audio card's per-cue emotion director to accept multi-line dialogue-and-emotion scripts and extract, edit, and forward fine-grained per-cue vocal delivery instructions (`emphasis`) alongside structured emotion enums.

## ADDED Requirements

### Requirement: Accept multi-line director scripts on the audio card
The system SHALL provide a multi-line text input for the audio card's director note so users can paste multi-line dialogue and emotion instruction scripts directly.

#### Scenario: Paste multi-line emotion script into director note
- **WHEN** user pastes a multi-line script containing per-line tone and stress instructions into the audio card's director note field
- **THEN** system preserves all lines in the persisted `directorNote` field and sends the full multi-line note to the AI emotion director when analyzing cues

### Requirement: Extract and edit per-cue fine-grained emphasis instructions
The system SHALL extract an optional per-cue `emphasis` delivery instruction (trimmed, max 60 characters) during AI per-cue emotion analysis, allow editing or clearing it per cue in the audio card inspector, and treat a non-empty `emphasis` as a non-default performance override.

#### Scenario: AI extracts both structured enums and fine-grained emphasis
- **WHEN** user clicks "AI 分析逐句情绪" with a multi-line script specifying tone and word stress (such as "低沉傲慢，“彪哥”二字重音上扬")
- **THEN** system populates each cue's structured `emotion`/`intensity`/`pace`/`volume` and its `emphasis` field, clamping `emphasis` to 60 characters without modifying the linked subtitle card's SRT body

#### Scenario: User manually edits or clears a cue's emphasis
- **WHEN** user edits a cue's emphasis input in the per-cue list
- **THEN** system persists the updated `emphasis` on the audio card, and clicking "重置全部" clears all cues' `emphasis` along with their structured performance overrides

### Requirement: Forward per-cue emphasis to timed voice synthesis
The system SHALL include a cue's `performance` payload in `POST /api/voice-timeline` whenever `emphasis` is non-empty, even if `emotion`, `pace`, and `volume` remain neutral/normal.

#### Scenario: Emphasis-only cue forwards performance to synthesis
- **WHEN** a cue has `emotion: "neutral"`, `pace: "normal"`, `volume: "normal"`, and non-empty `emphasis: "低沉傲慢，重音上扬"` and user clicks "按字幕生成配音"
- **THEN** system includes that cue's `performance.emphasis` in the `POST /api/voice-timeline` request payload
