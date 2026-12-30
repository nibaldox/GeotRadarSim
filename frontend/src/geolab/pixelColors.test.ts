import { expect, it } from 'vitest'
import { missingColor, pixelGradient, writePixelColors } from './pixelColors'

const opaque = (hex: string) => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).concat(255)
const colorAt = (colors: Uint8Array, index: number) => Array.from(colors.slice(index * 4, index * 4 + 4))

it('uses DTM indices and the legend colors, saturating beyond the signed limit', () => {
  const colors = new Uint8Array(8 * 4)
  const [negative, neutral, positive] = pixelGradient.match(/#[0-9a-f]{6}/g)!.map(opaque)
  writePixelColors(colors, Uint32Array.of(1, 2, 3, 5, 6, 7), Float64Array.of(-100, 0, 100, NaN, -5, 5), 10)

  expect(colorAt(colors, 0)).toEqual([0, 0, 0, 0])
  expect(colorAt(colors, 1)).toEqual(negative)
  expect(colorAt(colors, 2)).toEqual(neutral)
  expect(colorAt(colors, 3)).toEqual(positive)
  expect(colorAt(colors, 4)).toEqual([0, 0, 0, 0])
  expect(colorAt(colors, 5)).toEqual(opaque(missingColor))
  expect(colorAt(colors, 6)).toEqual(neutral!.map((value, channel) => Math.round((value + negative![channel]!) / 2)))
  expect(colorAt(colors, 7)).toEqual(neutral!.map((value, channel) => Math.round((value + positive![channel]!) / 2)))
})

it('replaces the old frame, including newly missing nodes and pixels outside the new footprint', () => {
  const colors = new Uint8Array(3 * 4)
  writePixelColors(colors, Uint32Array.of(0, 1, 2), Float64Array.of(1, 2, 3), 3)
  writePixelColors(colors, Uint32Array.of(1, 2, 25), Float64Array.of(Infinity, -Infinity, NaN), 3)

  expect(colorAt(colors, 0)).toEqual([0, 0, 0, 0])
  expect(colorAt(colors, 1)).toEqual(opaque(missingColor))
  expect(colorAt(colors, 2)).toEqual(opaque(missingColor))
})

it('preserves the footprint when the selected metric is unavailable', () => {
  const colors = new Uint8Array(3 * 4)
  writePixelColors(colors, Uint32Array.of(0, 2), undefined, 1)

  expect(colorAt(colors, 0)).toEqual(opaque(missingColor))
  expect(colorAt(colors, 1)).toEqual([0, 0, 0, 0])
  expect(colorAt(colors, 2)).toEqual(opaque(missingColor))
})
