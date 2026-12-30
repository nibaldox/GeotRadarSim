import { band, bandColors } from './distribution'
const negativeColor = '#2455db'
const neutralColor = '#f2f5f8'
const positiveColor = '#dc263d'
export const missingColor = '#343942'
export const pickColors = ['#ffe45a', '#53edf3', '#f78dff'] as const

export const pixelGradient = `linear-gradient(to right in srgb, ${negativeColor}, ${neutralColor} 50%, ${positiveColor})`

const channels = (color: string) => [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16))
const negative = channels(negativeColor)
const neutral = channels(neutralColor)
const positive = channels(positiveColor)
const missing = channels(missingColor)
const ranges = bandColors.map(channels)

/** Write opaque colors for AOI nodes and leave all other DTM nodes transparent. */
export function writePixelColors(
  target: Uint8Array, indices: Uint32Array, values: Float64Array | undefined, limit: number, bands = false,
) {
  target.fill(0)
  const scale = limit > 0 && Number.isFinite(limit) ? limit : Infinity

  for (let node = 0; node < indices.length; node++) {
    const offset = indices[node]! * 4
    if (offset >= target.length) continue
    const value = values?.[node] ?? NaN
    if (Number.isFinite(value)) {
      if (bands) {
        target.set(ranges[band(value, scale)]!, offset)
        target[offset + 3] = 255
        continue
      }
      const edge = value < 0 ? negative : positive
      const intensity = Math.min(Math.abs(value) / scale, 1)
      for (let channel = 0; channel < 3; channel++) {
        const center = neutral[channel]!
        target[offset + channel] = Math.round(center + (edge[channel]! - center) * intensity)
      }
    } else {
      target.set(missing, offset)
    }
    target[offset + 3] = 255
  }
}
