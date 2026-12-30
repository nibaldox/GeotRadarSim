import { makeAir } from './airField'
import { network } from './network'

export type TieMode = 'full' | 'gap' | 'off'

export type TieRow = {
  time: number
  truth: number
  motion: number
  radar: number | null
  external: number | null
  prism: number | null
  e: number | null
  n: number | null
  u: number | null
  gnss: number | null
  fused: number | null
  residual: number | null
  corrected: number | null
  flag: boolean | null
}

const externalSites = [[160, 120], [240, 120], [200, 160]] as const
const losEast = 0.6
const losNorth = 0.8
const prismRangeMm = 500_000
const prismSigmaMm = 0.4
const gnssHorizontalSigmaMm = 1
const gnssVerticalSigmaMm = 2
// Las varianzas LOS del prisma y del GNSS son 4/25 y 1 mm². Los pesos inversos tienen razón 25:4.
const prismWeight = 25
const gnssWeight = 4

function gaussianStream(seed: number, stream: number) {
  let state = (seed | 0) ^ Math.imul(Math.floor(seed / 2 ** 32), 0x85ebca6b) ^ Math.imul(stream, 0x9e3779b1)
  function uniform() {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), state | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return (((mixed ^ (mixed >>> 14)) >>> 0) + 0.5) / 2 ** 32
  }
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
}

/** Fusiona las observaciones LOS simultáneas de un instante. */
export function tieStep(
  radar: number | null,
  external: number | null,
  prism: number | null,
  gnss: number | null,
): Pick<TieRow, 'fused' | 'residual' | 'corrected' | 'flag'> {
  const fused = prism === null || gnss === null ? prism ?? gnss :
    (prismWeight * prism + gnssWeight * gnss) / (prismWeight + gnssWeight)
  const residual = fused === null || external === null ? null : fused - external
  const corrected = radar === null || fused === null ? null : radar + fused
  const flag = fused === null || residual === null ? null : Math.abs(fused) > 1.5 && Math.abs(residual) <= 1
  return { fused, residual, corrected, flag }
}

/** Simula el amarre hasta las 20 h. Los tiempos están en h y las observaciones en mm. */
export function tie(seed = 25, speed = .5, mode: TieMode = 'full', sigma = .5): TieRow[] {
  if (mode !== 'full' && mode !== 'gap' && mode !== 'off') throw new RangeError('Modo de amarre externo no válido')

  const cfg = { seed, sigma, length: 60, tau: 4, time: 20 }
  const { rows, truth } = network(cfg, 5, 31, speed)
  const air = makeAir(seed, sigma, cfg.length, cfg.tau)
  const externalNoise = externalSites.map((_, index) => gaussianStream(seed, index + 1))
  const prismNoise = gaussianStream(seed, 4)
  const eastNoise = gaussianStream(seed, 5)
  const northNoise = gaussianStream(seed, 6)
  const upNoise = gaussianStream(seed, 7)

  return rows.map(({ time, raw, median }, step) => {
    const motion = speed * Math.max(0, time - 8)
    const radar = raw === null || median === null ? null : raw - median
    const visible = mode === 'full' || (mode === 'gap' && (time < 16 || time >= 18))

    // Todas las realizaciones siguen su cadencia aunque el modo oculte parte de las muestras.
    const drift = 4 * (time / cfg.time) ** 2
    const witnesses = externalSites.map(([x, y], index) => air(x, y, time) + drift + 0.1 * externalNoise[index]!())
    const witnessMedian = witnesses.sort((left, right) => left - right)[1]!
    const external = visible && median !== null ? median - witnessMedian : null

    const range = step % 3 === 0 ? prismRangeMm + motion + prismSigmaMm * prismNoise() : null
    const prism = visible && range !== null ? range - prismRangeMm : null

    const enu = step % 6 === 0 ? [
      losEast * motion + gnssHorizontalSigmaMm * eastNoise(),
      losNorth * motion + gnssHorizontalSigmaMm * northNoise(),
      gnssVerticalSigmaMm * upNoise(),
    ] as const : null
    const [e, n, u] = visible && enu !== null ? enu : [null, null, null]
    // La componente vertical del vector LOS es cero, por lo que U no aporta a la proyección ni a su varianza.
    const gnss = e === null || n === null ? null : losEast * e + losNorth * n

    return { time, truth: truth[step]!, motion, radar, external, prism, e, n, u, gnss, ...tieStep(radar, external, prism, gnss) }
  })
}
