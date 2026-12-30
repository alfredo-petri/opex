import { describe, expect, it } from 'vitest'
import valid from '../../fixtures/production-telemetry/v1/valid.json'
import { duration, type Json } from '../../helpers/production-telemetry'
import type { Measurement } from '@/features/epics/telemetry/contract'
import { compareSeries } from '@/features/epics/telemetry/compare'
import { EMPTY_CATALOG, extendCatalog, lossesOf, type BatchReceipt } from '@/features/epics/telemetry/merge'
import { parseProductionBatch } from '@/features/production-telemetry/contract'
import { detailOf, type ReleaseReading } from '@/features/production-telemetry/detail'
import { factsOfRelease } from '@/features/prognostic-agent/logic/detail-facts'

/** Comparações entre lados na mesma versão (OPE-294): mesma etapa, faixas e condições, com 30 medições de cada lado. */

const detail = (...measurements: Json[]) => {
  const batch = parseProductionBatch({ ...valid, measurements })
  const reading: ReleaseReading = {
    release: { id: 'v1', label: 'c1bb1fa' },
    period: { from: '2026-12-29T18:00:00.000Z', to: '2026-12-29T19:00:00.000Z' },
    series: batch.measurements as Measurement[],
    catalog: extendCatalog(EMPTY_CATALOG, batch)!,
    batches: [{} as BatchReceipt],
    losses: lossesOf([], 0),
    coverage: { ratio: 1, holes: [] },
    cut: 0,
    offAir: 0,
    expired: 0,
  }
  return { reading, ...detailOf(reading) }
}

it('compara com 30 medições de cada lado e mostra as duas amostras', () => {
  const { pairs, missing, ready } = detail(duration('classic', 30), duration('rust', 210))
  expect(pairs).toMatchObject([{ label: 'Luz e sombras', dimension: 'Motor', limits: [4, 8, 16], sides: [{ value: 'Clássico', sample: 30 }, { value: 'Rust', sample: 210 }] }])
  expect([missing, ready]).toEqual([[], true])
})

it('com 29 num lado não compara e diz quanto falta', () => {
  const { pairs, missing } = detail(duration('classic', 29), duration('rust', 210))
  expect(pairs).toEqual([])
  expect(missing).toMatchObject([{ need: 30, sides: [{ value: 'Clássico', sample: 29 }, { value: 'Rust', sample: 210 }] }])
})

it('uma operação com 29 medições não é base suficiente', () => {
  expect(detail(duration('rust', 29)).ready).toBe(false)
})

it('misto e sem motor aparecem, mas nunca formam par', () => {
  const { pairs, missing, operations } = detail(duration('mixed', 100), duration('none', 100), duration('rust', 100))
  expect(operations.map(({ side }) => side).sort()).toEqual(['Misto', 'Rust', 'Sem motor'])
  expect(pairs).toEqual([])
  expect(missing.every(({ sides }) => sides.every(({ value }) => value !== 'Misto' && value !== 'Sem motor'))).toBe(true)
})

describe('condições diferentes', () => {
  const other = (change: Json) => ({ dimensions: { engine: 'rust', gesture: 'pan', complexity: 'high', ...change } })
  it.each<[string, Json]>([
    ['plataforma, gesto ou complexidade', other({ gesture: 'zoom' })],
    ['faixas', { limits: [5, 10, 20] }],
    ['métrica', { metric: 'wait' }],
  ])('%s: os lados não são comparados', (_, change) => {
    expect(detail(duration('classic', 50), duration('rust', 50, change)).pairs).toEqual([])
  })
})

describe('mais de um conjunto de faixas', () => {
  const wide = { limits: [10, 20, 40], buckets: [0, 50, 0, 0], min: 11, max: 19, sum: 750 }
  const measurements = [duration('classic', 50), duration('rust', 50), duration('classic', 50, wide), duration('rust', 50, wide)]

  it('as duas comparações continuam, com um aviso', () => {
    const { pairs, gaps } = detail(...measurements)
    expect(pairs.map(({ limits }) => limits).sort()).toEqual([[10, 20, 40], [4, 8, 16]])
    expect(gaps).toContainEqual(expect.stringContaining('faixas diferentes'))
  })

  it('cada uma vira um fato com chave própria', () => {
    const { reading } = detail(...measurements)
    expect(compareSeries(reading.series, reading.catalog.dimensions).items).toHaveLength(2)
    const { pairs, operations } = factsOfRelease('dndicas', reading)
    expect(pairs.filter(({ metric }) => metric === 'average').map(({ value, reference }) => [value, reference?.value])).toEqual([[7, 7], [15, 15]])
    expect(new Set([...pairs, ...operations].map(({ key }) => key)).size).toBe(pairs.length + operations.length)
    expect(pairs.every(({ gaps }) => gaps.some((gap) => gap.startsWith('Há medições com outras faixas')))).toBe(true)
  })
})
