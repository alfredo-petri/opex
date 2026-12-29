import { describe, expect, it } from 'vitest'
import type { DistributionMeasurement, Measurement } from '@/features/epics/telemetry/contract'
import { addMeasurement, collapse, coverageOf, EMPTY_CATALOG, extendCatalog, hasLosses, lossesOf, mergeSeries, statsOfMeasurement, type BatchReceipt } from '@/features/epics/telemetry/merge'
import { SILENT_AFTER_MS, telemetryStatus, type TelemetryFacts } from '@/features/epics/telemetry/status'

/** Soma, perdas, cobertura e situação da telemetria de teste (OPE-293). */

const distribution = (fields: Partial<DistributionMeasurement> = {}): DistributionMeasurement => ({
  operation: 'mesa', metric: 'duration', kind: 'distribution', unit: 'ms', dimensions: { engine: 'rust' }, count: 4, sum: 40, min: 2, max: 20, limits: [8, 16], buckets: [2, 1, 1], ...fields,
})
const NOW = Date.parse('2026-12-29T18:00:00Z')
const MINUTE = 60_000
const at = (minutes: number) => new Date(NOW + minutes * MINUTE)
const NONE = { invalid: 0, limit: 0, expired: 0, transport: 0 }
const receipt = (sequence: number, fields: Partial<BatchReceipt> = {}): BatchReceipt => ({ id: `b${sequence}`, hash: '', emitter: 'e1', sequence, from: at(-60 + sequence), to: at(-59 + sequence), at: at(-30), received: 10, discarded: NONE, sampling: 1, ...fields })

describe('soma', () => {
  it('distribuições somam contagem e faixas e guardam os extremos', () => {
    expect(addMeasurement(distribution(), distribution({ count: 2, sum: 60, min: 1, max: 50, buckets: [0, 0, 2] }))).toMatchObject({ count: 6, sum: 100, min: 1, max: 50, buckets: [2, 1, 3] })
  })

  it('resultado informado só em parte das medições não dá taxa', () => {
    const known = distribution({ outcomes: { ok: 3, error: 1, cancelled: 0 } })
    expect(statsOfMeasurement(addMeasurement(known, known)).errorRate).toBe(0.25)
    expect(statsOfMeasurement(addMeasurement(known, distribution())).errorRate).toBeNull()
  })

  it('outras faixas, dimensões ou operações nunca se somam', () => {
    const series = mergeSeries([distribution()], [distribution({ limits: [8, 32] }), distribution({ dimensions: { engine: 'ts' } }), distribution({ operation: 'luz' })])
    expect(series).toHaveLength(4)
  })

  it('a razão sai do numerador e do denominador somados, não da média das razões', () => {
    const ratio = (numerator: number, denominator: number): Measurement => ({ operation: 'mesa', metric: 'reuso', kind: 'ratio', unit: 'ratio', dimensions: {}, numerator, denominator })
    expect(statsOfMeasurement(addMeasurement(ratio(1, 1), ratio(0, 9))).value).toBe(0.1)
    expect(statsOfMeasurement(ratio(0, 0)).value).toBeNull()
  })

  it('percentis só com amostra: p50 com 20 e p95 com 100', () => {
    const of = (count: number) => statsOfMeasurement(distribution({ count, buckets: [count - 10, 0, 10] }))
    expect([of(19).p50, of(20).p50, of(99).p95, of(100).p95]).toEqual([null, { value: 8, above: false }, null, { value: 16, above: true }])
  })

  it('recolhe as dimensões que a leitura não pediu', () => {
    const series = [distribution(), distribution({ dimensions: { engine: 'ts' } })]
    expect(collapse(series)).toMatchObject([{ dimensions: {}, count: 8 }])
    expect(collapse(series, (id) => id === 'engine')).toHaveLength(2)
  })
})

describe('nomes da publicação', () => {
  const names = (value: string) => ({ operations: [{ id: 'mesa', feature: 'campanhas', label: 'Mesa', parent: null }], dimensions: [{ id: 'engine', label: 'Motor', comparable: true }], measurements: [distribution({ dimensions: { engine: value } })] })

  it('a primeira definição vale até o fim, e nada novo não gera gravação', () => {
    const catalog = extendCatalog(EMPTY_CATALOG, names('rust'))!
    expect(catalog.dimensions[0]!.values).toEqual(['rust'])
    expect(extendCatalog(catalog, { ...names('rust'), dimensions: [{ id: 'engine', label: 'Outro nome', comparable: false }] })).toBeNull()
  })

  it('o 21º valor de uma dimensão é recusado', () => {
    let catalog = EMPTY_CATALOG
    for (let index = 0; index < 20; index++) catalog = extendCatalog(catalog, names(`v${index}`))!
    expect(() => extendCatalog(catalog, names('v20'))).toThrow(expect.objectContaining({ code: 'CARDINALITY_EXCEEDED' }))
  })
})

describe('perdas', () => {
  it('conta os lotes que faltam por emissor, desde o primeiro', () => {
    const losses = lossesOf([receipt(2), receipt(5), receipt(1, { emitter: 'e2', discarded: { ...NONE, transport: 3 }, sampling: 0.5 })], NOW)
    expect(losses).toMatchObject({ missingBatches: 3, received: 30, discarded: { transport: 3 }, sampling: 0.5 })
  })

  it('um salto recente ainda pode se completar', () => {
    expect(lossesOf([receipt(1), receipt(3, { at: at(-5) })], NOW).missingBatches).toBe(0)
  })

  it('numa leitura parcial, o começo da sequência não é perda', () => {
    expect(lossesOf([receipt(40), receipt(41)], NOW, null).missingBatches).toBe(0)
  })

  it.each([
    ['inteiro antes da leitura', [1, 3, 5, 6], 5, 0],
    ['fechado pelo primeiro lote da leitura', [1, 5, 6], 5, 0],
    ['dentro da leitura', [1, 2, 3, 5], 3, 1],
    ['antes e dentro: só conta o de dentro', [1, 3, 4, 6], 4, 1],
  ])('salto %s', (_label, sequences, first, missing) => {
    const seen = sequences.map((sequence) => receipt(sequence))
    const since = Number(receipt(first).from)
    expect(lossesOf(seen.filter(({ from }) => Number(from) >= since), NOW, Number(at(-60)), seen, since)).toMatchObject({ missingBatches: missing, unplacedBatches: 0 })
  })

  it.each([
    ['atravessa o começo da leitura', [1, 6, 7], 4.5, 4],
    ['fecha a sequência que nunca começou', [6, 7], 4.5, 5],
  ])('salto que %s não é somado, só avisado', (_label, sequences, start, unplaced) => {
    const seen = sequences.map((sequence) => receipt(sequence))
    const since = Number(at(-60 + start))
    expect(lossesOf(seen.slice(-2), NOW, Number(at(-60)), seen, since)).toMatchObject({ missingBatches: 0, unplacedBatches: unplaced })
  })

  it.each<[string, number | null, number, number, number, number, number]>([
    ['duas janelas inteiras cabem no período', 10, 25, 3, 12, 2, 3],
    ['só cabe a janela que cruza a borda', 0, 15, 3, 12, 0, 3],
    ['a janela da borda pode ir até o lote que fecha', 5, 17, 3, 12.5, 0, 3],
    ['a hora cheia corta a janela da borda', 55, 62, 2, 58, 1, 2],
    ['período que começa na hora cheia', 55, 63, 2, 60, 1, 2],
    ['os lotes que faltam não cobrem o salto: a coleta parou', 10, 45, 1, 12, 0, 1],
    ['emissor novo, que só pode ter começado no período', null, 45, 2, 12, 2, 2],
    ['emissor novo, que pode ter começado antes', null, 25, 4, 12, 2, 4],
  ])('salto na borda: %s', (_label, opened, closed, lost, start, within, unplaced) => {
    const born = Number(at(-120))
    const time = (minutes: number) => at(minutes - 120)
    const closing = receipt(lost + (opened === null ? 1 : 2), { from: time(closed), to: time(closed + 1) })
    const seen = opened === null ? [closing] : [receipt(1, { from: time(opened - 1), to: time(opened) }), closing]
    expect(lossesOf([closing], NOW, born, seen, Number(time(start)))).toMatchObject({ missingBatches: 0, unplacedBatches: unplaced, unplacedWithin: within })
  })

  it('uma pausa depois de lotes curtos deixa o mesmo salto da coleta contínua: nenhuma perda é confirmada', () => {
    const time = (minutes: number) => at(minutes - 120)
    // Nos dois casos só chegam o lote 1 e o 5; a versão entra no ar aos 12 minutos.
    const timeline = (lost: [number, number][]) => [[5, 10], ...lost, [25, 30]].map(([from, to], index) => receipt(index + 1, { from: time(from!), to: time(to!) }))
    const losses = (sent: BatchReceipt[]) => {
      const seen = sent.filter(({ sequence }) => sequence === 1 || sequence === 5)
      return lossesOf(seen.slice(1), NOW, Number(at(-120)), seen, Number(time(12)))
    }
    const paused = losses(timeline([[10, 11], [11, 11.5], [11.5, 12]]))
    expect(paused).toEqual(losses(timeline([[10, 15], [15, 20], [20, 25]])))
    expect(paused).toMatchObject({ missingBatches: 0, unplacedBatches: 3 })
    expect(hasLosses(paused)).toBe(false)
  })

  it('sem lote anterior, o que falta numa leitura desde a publicação é todo dela', () => {
    expect(lossesOf([receipt(6)], NOW, Number(at(-59)), [receipt(6)], Number(at(-60)))).toMatchObject({ missingBatches: 5, unplacedBatches: 0 })
  })
})

describe('cobertura', () => {
  it('une as janelas, sem contar duas vezes a sobreposição, e aponta as lacunas', () => {
    const windows = [{ from: at(0), to: at(5) }, { from: at(3), to: at(8) }, { from: at(18), to: at(20) }]
    expect(coverageOf(windows, NOW, NOW + 20 * MINUTE)).toEqual({ ratio: 0.5, holes: [{ from: at(8).toISOString(), to: at(18).toISOString() }] })
  })

  it('período ainda curto não dá um percentual', () => {
    expect(coverageOf([], NOW, NOW).ratio).toBeNull()
  })
})

describe('situação', () => {
  const facts = (fields: Partial<TelemetryFacts> = {}): TelemetryFacts => ({ revoked: false, ended: false, expired: false, live: true, activatedAt: NOW - MINUTE, lastReceivedAt: NOW - MINUTE, lastRefusedAt: null, losses: lossesOf([], NOW), coverage: { ratio: 1, holes: [] }, ...fields })

  it.each<[string, TelemetryFacts | null]>([
    ['off', null],
    ['off', facts({ revoked: true })],
    ['waiting', facts({ lastReceivedAt: null })],
    ['waiting', facts({ lastReceivedAt: null, activatedAt: NOW - SILENT_AFTER_MS })],
    // Nunca enviou nada: a espera conta desde que a versão entrou no ar.
    ['silent', facts({ lastReceivedAt: null, activatedAt: NOW - SILENT_AFTER_MS - 1 })],
    ['receiving', facts()],
    ['partial', facts({ coverage: { ratio: 0.4, holes: [] } })],
    ['partial', facts({ losses: { ...lossesOf([], NOW), missingBatches: 1 } })],
    ['silent', facts({ lastReceivedAt: NOW - SILENT_AFTER_MS - 1 })],
    ['silent', facts({ expired: true })],
    ['refused', facts({ lastRefusedAt: NOW })],
    ['receiving', facts({ lastRefusedAt: NOW - 2 * MINUTE })],
  ])('%s', (status, input) => {
    expect(telemetryStatus(input, NOW).status).toBe(status)
  })
})
