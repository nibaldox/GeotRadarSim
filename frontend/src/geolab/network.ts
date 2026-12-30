import { scene, sites, type Setup } from './airScene'

export const sectorIds = [[0, 1], [2], [3, 4]] as const
const weights = sites.map(([x, y]) => 1 / ((x - 200) ** 2 + (y - 120) ** 2))
const fullMask = (1 << sites.length) - 1
const splitThresholdMm = 1
const splitSteps = 3

export type NetworkState = Map<number, number>

export type NetworkRow = {
  time: number
  raw: number | null
  median: number | null
  split: boolean
  gap: number | null
  sectors: [number | null, number | null, number | null]
  sector: number | null
  idw: number | null
  low: number | null
  high: number | null
  groups: string
}

type Reading = { id: number, value: number }

function center(a: number, b: number): number {
  const sum = a + b
  return Number.isFinite(sum) ? sum / 2 : a / 2 + b / 2
}

function groupLabel(readings: Reading[]): string {
  return readings.map(({ id }) => id).sort((a, b) => a - b).map(id => `R${id + 1}`).join(',')
}

/** Evalúa una muestra LOS con las referencias en el orden de `sites`.
 * Reutiliza el estado para seguir particiones a lo largo de muestras consecutivas.
 * Las estimaciones y la envolvente de sensibilidad se expresan en mm de atmósfera LOS.
 */
export function networkStep(
  time: number,
  raw: number | null,
  refs: readonly (number | null)[],
  state: NetworkState = new Map(),
): NetworkRow {
  const available: Reading[] = []
  let availableMask = 0
  for (let id = 0; id < sites.length; id++) {
    const value = refs[id]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    available.push({ id, value })
    availableMask |= 1 << id
  }
  available.sort((a, b) => a.value - b.value)

  const middle = Math.floor(available.length / 2)
  const median = available.length < 3 ? null : available.length % 2
    ? available[middle]!.value : center(available[middle - 1]!.value, available[middle]!.value)

  let split = false
  let gap: number | null = null
  let largestCut = 0
  let leftMask = available.length ? 1 << available[0]!.id : 0
  const activePartitions: number[] = []
  for (let cut = 2; cut <= available.length - 2; cut++) {
    leftMask |= 1 << available[cut - 1]!.id
    const separation = available[cut]!.value - available[cut - 1]!.value
    if (gap === null || separation > gap) {
      gap = separation
      largestCut = cut
    }
    if (separation <= splitThresholdMm) continue

    // La máscara menor fija el mismo identificador si los grupos invierten su orden LOS.
    const rightMask = availableMask ^ leftMask
    const key = (availableMask << sites.length) | Math.min(leftMask, rightMask)
    const count = Math.min(splitSteps, (state.get(key) ?? 0) + 1)
    state.set(key, count)
    activePartitions.push(key)
    if (count === splitSteps) split = true
  }
  for (const key of state.keys()) {
    if (!activePartitions.includes(key)) state.delete(key)
  }

  const groups = largestCut === 0 ? ''
    : `${groupLabel(available.slice(0, largestCut))} | ${groupLabel(available.slice(largestCut))}`

  const sectorMedians: NetworkRow['sectors'] = [null, null, null]
  const sectorMeans: [number, number, number] = [0, 0, 0]
  for (const [index, ids] of sectorIds.entries()) {
    let sum = 0
    let totalWeight = 0
    for (const id of ids) {
      if (!(availableMask & (1 << id))) continue
      const value = refs[id]!
      const weight = weights[id]!
      const existing = sectorMedians[index] ?? null
      sectorMedians[index] = existing === null ? value : center(existing, value)
      sum += value * weight
      totalWeight += weight
    }
    if (totalWeight > 0) sectorMeans[index] = sum / totalWeight
  }

  const result: NetworkRow = {
    time, raw, median, split, gap, sectors: sectorMedians,
    sector: null, idw: null, low: null, high: null, groups,
  }
  if (split) return result

  const [a, b, c] = sectorMedians
  if (a === null || b === null || c === null) return result

  // Cada sector aporta por igual después de ponderar sus referencias por distancia.
  const [firstMean, secondMean, thirdMean] = sectorMeans
  const idw = firstMean / 3 + secondMean / 3 + thirdMean / 3
  // Al omitir un sector se redistribuye el peso por igual entre los dos restantes.
  const subsetMeans = [center(firstMean, secondMean), center(firstMean, thirdMean), center(secondMean, thirdMean)]
  return {
    ...result,
    sector: [a, b, c].sort((left, right) => left - right)[1]!,
    idw,
    low: Math.min(idw, ...subsetMeans),
    high: Math.max(idw, ...subsetMeans),
  }
}

export function network(cfg: Setup, k: number, mask = fullMask, speed = .5) {
  if (!Number.isInteger(k) || k < 0 || k > sites.length ||
      !Number.isInteger(mask) || mask < 0 || mask > fullMask || !Number.isFinite(speed)) {
    throw new RangeError('Configuración de la red de referencias no válida')
  }

  const { target, refs, truth } = scene(cfg, 4, true)
  const state: NetworkState = new Map()
  const rows = target.map(({ time, los }, index) => {
    const movement = speed * Math.max(0, time - 8)
    const readings = refs.map((series, id) => {
      if (!(mask & (1 << id))) return null
      return series[index]!.los + (id < k ? movement : 0)
    })
    return networkStep(time, los, readings, state)
  })
  return { rows, truth }
}
