import { describe, expect, it } from 'vitest'
import { auditCases, auditCsv } from './auditCases'

describe('auditoría del selector adaptativo', () => {
  const rows = auditCases(20)

  // Valores de la tabla de Auditor-GEOLAB.md para 241 lecturas.
  const oracle = [
    { power: 0.8, speed: 120, fit: 720, meanR2: 0.999208, rangeMin: 32.90, failureH: 26.474, errorMin: 148.45 },
    { power: 1, speed: 30, fit: 720, meanR2: 1, rangeMin: 0.05, failureH: 23.996, errorMin: -0.23 },
    { power: 1.2, speed: 180, fit: 60, meanR2: 0.999987, rangeMin: 17.75, failureH: 22.854, errorMin: -68.75 },
  ]

  it.each(oracle)('reproduce el caso p=$power al corte de 20 h', expected => {
    const row = rows.find(({ power }) => power === expected.power)!
    expect(row).toMatchObject({ speed: expected.speed, fit: expected.fit })
    expect(row.meanR2).toBeCloseTo(expected.meanR2, 6)
    expect(row.rangeMin).toBeCloseTo(expected.rangeMin, 2)
    expect(row.failureH).toBeCloseTo(expected.failureH, 3)
    expect(row.errorMin).toBeCloseTo(expected.errorMin, 2)
  })

  it('recalcula cada prefijo observado y conserva las abstenciones', () => {
    expect(auditCases(12).map(({ errorMin }) => errorMin?.toFixed(2))).toEqual([
      '190.99', '-0.13', '-143.68',
    ])
    const [abstention, ...forecasts] = auditCases(23)
    expect(abstention).toEqual({
      power: 0.8,
      failureH: null,
      errorMin: null,
      rangeMin: null,
      meanR2: null,
      speed: null,
      fit: null,
      reason: 'Ninguna combinación permite sostener un pronóstico estable en el corte actual.',
    })
    expect(forecasts.map(({ errorMin }) => errorMin?.toFixed(2))).toEqual(['-0.45', '-48.86'])
  })

  it('exporta el corte, la referencia y una fila por potencia con los campos ausentes vacíos', () => {
    const exportRows = auditCases(23)
    const [header, abstention, linear, nonlinear, end] = auditCsv(exportRows, 23).split('\r\n')
    expect(header).toBe(
      'cut_h,power,synthetic_failure_h,speed_window_min,fit_window_min,mean_r2,range_min,failure_h,error_min,reason',
    )
    expect(abstention).toBe(`23,0.8,24,,,,,,,"${exportRows[0]!.reason}"`)
    expect(linear).toContain(`,${exportRows[1]!.errorMin},"`)
    expect(nonlinear).toContain(`,${exportRows[2]!.errorMin},"`)
    expect(end).toBe('')
  })
})
