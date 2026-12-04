# Spec Delta

## Purpose

Allows canvas subtitle asset cards to generate or refine standard SubRip SRT directly from user-entered dialogue, draft text, or existing SRT content without requiring a storyboard shot connection, while preserving shot-linked generation behavior.

## ADDED Requirements

### Requirement: Generate SRT without linking storyboard shots
The system SHALL allow triggering SRT generation on a subtitle asset card without linked storyboard shots whenever the SRT body textarea or generation note contains non-empty text.

#### Scenario: Generate SRT from raw dialogue text
- **WHEN** user has no storyboard shots linked to the subtitle card, pastes plain dialogue or script text into the SRT body field, and clicks "生成 SRT"
- **THEN** system calls the selected text model to split lines and assign timestamps starting from `00:00:00,000` at natural speaking pace, validates the output as SubRip SRT, and writes it back to the SRT body field

#### Scenario: Refine existing SRT using generation note
- **WHEN** user has no storyboard shots linked, already has SRT text in the SRT body field, enters instructions in the generation note (such as a target duration or style adjustment), and clicks "生成 SRT"
- **THEN** system sends both the existing body and the generation note to the text model and replaces the SRT body with the regenerated valid SRT

#### Scenario: Block generation when neither shots nor text input exist
- **WHEN** user has no valid linked storyboard shots and both the SRT body field and generation note are empty, and clicks "生成 SRT"
- **THEN** system blocks the request and shows an error instructing the user to enter text in the SRT body field or link storyboard shots

### Requirement: Preserve shot-linked SRT generation precedence
The system SHALL preserve existing shot-linked SRT generation when one or more valid storyboard shots are linked to the subtitle card.

#### Scenario: Shot-linked card generates from linked shot fields
- **WHEN** one or more valid storyboard shots are linked to the subtitle card and user clicks "生成 SRT"
- **THEN** system builds the prompt from the linked shots' selected field (`dialogue` or `video_prompt`) and shot durations as before

### Requirement: Accurate standalone export guidance
The system SHALL validate SRT syntax on export without claiming a storyboard shot link is mandatory.

#### Scenario: Export non-SRT draft text
- **WHEN** user enters plain text without SRT timestamps and clicks "下载 SRT 文件"
- **THEN** system refuses export and displays an error explaining that valid SRT timestamps are missing and suggesting clicking "生成 SRT" to generate them
