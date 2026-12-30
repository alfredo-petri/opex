import valid from '../fixtures/production-telemetry/v1/valid.json'
import type { Measurement } from '@/features/epics/telemetry/contract'
import { EMPTY_CATALOG, extendCatalog, lossesOf, type BatchReceipt } from '@/features/epics/telemetry/merge'
import { parseProductionBatch } from '@/features/production-telemetry/contract'
import { detailOf, type ReleaseReading } from '@/features/production-telemetry/detail'

/** Resumo de uma versão montado das medições dadas, sem banco (OPE-294). */
export function releaseDetail(...measurements: object[]) {
  const batch = parseProductionBatch({ ...valid, measurements })
  const reading: ReleaseReading = {
    release: { id: 'v1', label: 'c1bb1fa' },
    period: { from: '2026-12-29T18:00:00.000Z', to: '2026-12-29T19:00:00.000Z' },
    series: batch.measurements as Measurement[],
    catalog: extendCatalog(EMPTY_CATALOG, batch)!,
    batches: [{} as BatchReceipt],
    losses: { ...lossesOf([], 0), sampling: 1, received: 240 },
    coverage: { ratio: 1, holes: [] },
    cut: 0,
    offAir: 0,
    expired: 0,
    rebuilt: 0,
  }
  return { reading, ...detailOf(reading) }
}

/** Medição de tempo da etapa de luz, com todas as amostras na segunda faixa. */
export const lightDuration = (engine: string, count: number, change: object = {}) => ({
  operation: 'campaigns.table.compose.light',
  metric: 'duration',
  kind: 'distribution',
  unit: 'ms',
  dimensions: { engine, gesture: 'pan', complexity: 'high' },
  count,
  sum: count * 7,
  min: 5,
  max: 8,
  limits: [4, 8, 16],
  buckets: [0, count, 0, 0],
  ...change,
})
