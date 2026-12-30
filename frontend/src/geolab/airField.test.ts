import { expect, it } from 'vitest'
import { makeAir } from './airField'

it('reproduce el campo sin depender del orden de consulta ni discretizar el reloj', () => {
  const field = makeAir(25, 1.5, 160, 2)
  const first = field(23, -19, 7.125)
  const second = field(-56, 80, 8)
  const copy = makeAir(25, 1.5, 160, 2)
  expect(copy(-56, 80, 8)).toBe(second)
  expect(copy(23, -19, 7.125)).toBe(first)
  expect(makeAir(25 + 2 ** 32, 1.5, 160, 2)(23, -19, 7.125)).not.toBe(first)
  const delta = Math.abs(field(23, -19, 7.12501) - first)
  expect(delta).toBeGreaterThan(0)
  expect(delta).toBeLessThan(0.001)
  expect(makeAir(25, 0, 160, 2)(23, -19, 7.125)).toBe(0)
})

it('rechaza configuraciones fuera del dominio del campo', () => {
  expect(() => makeAir(25, -1, 160, 2)).toThrow(RangeError)
  expect(() => makeAir(25, 1, 0, 2)).toThrow(RangeError)
  expect(() => makeAir(25, 1, 160, Infinity)).toThrow(RangeError)
})

it('recupera la varianza y covarianza teóricas a través de semillas', () => {
  const sigma = 3
  const lengthM = 160
  const tauH = 2
  const count = 4096
  const offsets = [
    [0, 0, 0],
    [0.5, 0, 0],
    [0, -1, 0],
    [4, 0, 0],
    [0, 0, 0.5],
    [0, 0, -4],
    [0.5, -0.75, 1],
  ] as const
  const products = offsets.map(() => 0)
  let sum = 0
  const origin = [315, -723, 8.5] as const
  for (let seed = 0; seed < count; seed++) {
    const field = makeAir(seed, sigma, lengthM, tauH)
    const reference = field(...origin)
    sum += reference
    for (const [index, [dx, dy, dt]] of offsets.entries()) {
      const other = field(origin[0] + dx * lengthM, origin[1] + dy * lengthM, origin[2] + dt * tauH)
      products[index] = products[index]! + reference * other
    }
  }
  expect(Math.abs(sum / (count * sigma))).toBeLessThan(0.055)
  for (const [index, [dx, dy, dt]] of offsets.entries()) {
    const expected = Math.exp(-0.5 * (dx ** 2 + dy ** 2 + dt ** 2))
    const actual = products[index]! / (count * sigma ** 2)
    expect(Math.abs(actual - expected)).toBeLessThan(0.055)
  }
})
