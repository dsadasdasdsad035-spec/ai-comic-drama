export type TimedCuePerformance = {
  emotion?: string
  intensity?: number
  pace?: string
  volume?: string
  emphasis?: string
}

export type TimedCue = {
  startMs: number
  endMs: number
  text: string
  speaker?: string
  voice?: string
  modelKey?: string
  performance?: TimedCuePerformance
}

export type TimedOverflow = {
  index: number
  text: string
  speaker?: string
  startMs: number
  windowSec: number
  audioSec: number
  overSec: number
}

export const CUE_MAX_CHARS: number
export const OVERFLOW_TOLERANCE_SEC: number

export function normalizeTimedCues(
  raw: unknown,
): { ok: true; cues: TimedCue[] } | { ok: false; error: string }

export function timelineTotalSec(cues: TimedCue[], audioSecs: number[]): number

export function buildTimedMixFilter(
  cues: TimedCue[],
  audioSecs: number[],
): { filterComplex: string; totalSec: number; delaysMs: number[] }

export function synthesizeTimedCues(
  cues: TimedCue[],
  synthFn: (cue: TimedCue, index: number) => Promise<{ file: string; seconds: number }>,
): Promise<{ files: string[]; audioSecs: number[] }>

export function computeTimelineOverflow(
  cues: TimedCue[],
  audioSecs: number[],
  toleranceSec?: number,
): TimedOverflow[]
