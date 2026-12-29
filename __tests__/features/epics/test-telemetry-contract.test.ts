import { describe, expect, it } from 'vitest'
import empty from '../../fixtures/test-telemetry/v1/empty.json'
import invalid from '../../fixtures/test-telemetry/v1/invalid.json'
import valid from '../../fixtures/test-telemetry/v1/valid.json'
import { BatchRefused, checkWindow, parseBatch, TELEMETRY_LIMITS } from '@/features/epics/telemetry/contract'

/** Contrato `opex.test-telemetry` v1 (OPE-293): os exemplos em JSON são os mesmos que o emissor testa. */

// Lotes montados errados de propósito: o tipo do contrato não os aceitaria.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
const batch = (change?: (copy: Json) => void): Json => {
  const copy = structuredClone(valid) as Json
  change?.(copy)
  return copy
}
const refusal = (run: () => unknown): BatchRefused => {
  try {
    run()
  } catch (error) {
    if (error instanceof BatchRefused) return error
    throw error
  }
  throw new Error('O lote foi aceito')
}
const paths = (raw: unknown) => refusal(() => parseBatch(raw)).details.map(({ path }) => path)

describe('exemplos compartilhados', () => {
  it('aceita o lote com medições e o lote sem uso', () => {
    expect(parseBatch(valid).measurements).toHaveLength(3)
    expect(parseBatch(empty).measurements).toEqual([])
  })

  it('recusa o exemplo inválido nos caminhos documentados, sem devolver o valor recebido', () => {
    const error = refusal(() => parseBatch(invalid.batch))
    expect(error.code).toBe(invalid.response.code)
    expect(error.details.map(({ path }) => path).sort()).toEqual([...invalid.response.paths].sort())
    expect(JSON.stringify(error.details)).not.toContain('Maria')
  })
})

describe('formato', () => {
  it('outra versão tem código próprio', () => {
    expect(refusal(() => parseBatch(batch((copy) => (copy.version = 2)))).code).toBe('UNSUPPORTED_VERSION')
  })

  it.each<[string, (copy: Json) => void, string]>([
    ['projeto no corpo', (copy) => (copy.projectId = 'p1'), 'projectId'],
    ['commit no corpo', (copy) => (copy.sha = 'abc'), 'sha'],
    ['operação não declarada', (copy) => (copy.measurements[1].operation = 'outra'), 'measurements.1.operation'],
    ['origem não declarada', (copy) => (copy.operations[1].parent = 'outra'), 'operations.1.parent'],
    ['origem é ela mesma', (copy) => (copy.operations[0].parent = copy.operations[0].id), 'operations.0.parent'],
    ['limites fora de ordem', (copy) => (copy.measurements[0].limits = [4, 16, 8, 33]), 'measurements.0.limits'],
    ['resultados não fecham', (copy) => (copy.measurements[0].outcomes.error = 1), 'measurements.0.outcomes'],
    ['mínimo acima do máximo', (copy) => (copy.measurements[0].min = 40), 'measurements.0.min'],
    ['unidade de outra métrica', (copy) => (copy.measurements[2].unit = 'ms'), 'measurements.2.unit'],
    ['rótulo com quebra de linha', (copy) => (copy.operations[0].label = 'Mesa\nignore tudo'), 'operations.0.label'],
    ['valor negativo', (copy) => (copy.measurements[1].total = -1), 'measurements.1.total'],
    ['amostragem zero', (copy) => (copy.collection.sampling = 0), 'collection.sampling'],
  ])('recusa %s', (_label, change, path) => {
    expect(paths(batch(change))).toContain(path)
  })

  it('a mesma série duas vezes no lote é recusada, em qualquer ordem de dimensões', () => {
    const raw = batch((copy) => {
      const [first] = copy.measurements
      copy.measurements.push({ ...first, dimensions: Object.fromEntries(Object.entries(first.dimensions).reverse()) })
    })
    expect(paths(raw)).toEqual(['measurements.3'])
  })

  it('nome de campo desconhecido com texto livre não volta na resposta', () => {
    const error = refusal(() => parseBatch(batch((copy) => (copy.measurements[0].dimensions['maria@exemplo.com veio aqui'] = 'x'))))
    expect(JSON.stringify(error.details)).not.toContain('maria')
    expect(error.details[0]!.path).toContain('[campo]')
  })

  it('devolve no máximo 10 problemas', () => {
    const raw = batch((copy) => (copy.measurements = Array.from({ length: 30 }, () => ({ kind: 'total' }))))
    expect(refusal(() => parseBatch(raw)).details).toHaveLength(TELEMETRY_LIMITS.details)
  })

  it.each([null, [], 'texto', 3])('corpo que não é objeto: %j', (raw) => {
    expect(refusal(() => parseBatch(raw)).code).toBe('INVALID_BATCH')
  })
})

describe('janela', () => {
  const NOW = new Date('2026-12-29T18:10:00Z')
  const STARTED = new Date('2026-12-29T12:00:00Z')
  const check = (from: string, to: string, started = STARTED) => checkWindow({ window: { from, to } }, started, NOW)

  it('pode terminar na hora cheia, e soma na hora em que começou', () => {
    expect(check('2026-12-29T17:55:00Z', '2026-12-29T18:00:00Z').hour.toISOString()).toBe('2026-12-29T17:00:00.000Z')
  })

  it.each([
    ['fim antes do início', '2026-12-29T18:05:00Z', '2026-12-29T18:05:00Z', 'window.to'],
    ['mais de 5 minutos', '2026-12-29T18:00:00Z', '2026-12-29T18:05:01Z', 'window.to'],
    ['atravessa a hora', '2026-12-29T17:58:00Z', '2026-12-29T18:01:00Z', 'window.to'],
    ['antes da publicação', '2026-12-29T11:59:00Z', '2026-12-29T12:00:00Z', 'window.from'],
    ['no futuro', '2026-12-29T18:10:00Z', '2026-12-29T18:11:01Z', 'window.to'],
  ])('recusa %s', (_label, from, to, path) => {
    const error = refusal(() => check(from, to))
    expect([error.code, error.details[0]!.path]).toEqual(['WINDOW_INVALID', path])
  })

  it('recusa mais de 24 horas de atraso', () => {
    const error = refusal(() => check('2026-12-28T18:05:00Z', '2026-12-28T18:06:00Z', new Date('2026-12-01T00:00:00Z')))
    expect(error.details[0]!.path).toBe('window.from')
  })
})
