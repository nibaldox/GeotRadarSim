import { create } from 'zustand'
import type { PixelFrame } from './pixels'
import type { TemporalProfile } from './temporal'

export type PlaybackMechanism = 'libre' | 'planar' | 'cuna' | 'circular' | 'volcamiento' | 'bloques'

export type PlaybackField = {
  weights: Float32Array
  peakMm: number
  factors: readonly number[]
  mode: 'uniforme' | 'interior' | 'cota'
  vectors?: Float64Array
  onset?: Float64Array | Float32Array
  mechanism?: PlaybackMechanism
  profile?: TemporalProfile
  durationHours?: number
}

export type LocalPlaybackFrame = {
  onset?: Float64Array | Float32Array
  profile: TemporalProfile
  timeHours: number
  durationHours: number
}

type VectorFrame = {
  vectors: Float64Array
  peakMm: number
  factor: number
  local?: LocalPlaybackFrame
}

type PixelPlaybackFrame = {
  frame: PixelFrame & { acceleration?: Float64Array }
  metric: 'los' | 'velocity' | 'acceleration'
  limit: number
  bands?: boolean
  picking?: boolean
  selected?: number[]
  onPick?: (flat: number) => void
}

type PlaybackFrame = {
  fraction: number | null
  arrows?: VectorFrame
  pixels?: PixelPlaybackFrame
  field: { weights: Float32Array; factor: number; local?: LocalPlaybackFrame } | null
}

export function countActivatedNodes(sortedOnsets: Float64Array, timeHours: number) {
  let low = 0
  let high = sortedOnsets.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if ((sortedOnsets[middle] ?? Infinity) <= timeHours) low = middle + 1
    else high = middle
  }
  return low
}

export const usePlaybackFrame = create<PlaybackFrame>(() => ({ fraction: null, field: null }))
