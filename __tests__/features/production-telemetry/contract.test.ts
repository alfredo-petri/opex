import { describe, expect, it } from 'vitest'
import testValid from '../../fixtures/test-telemetry/v1/valid.json'
import empty from '../../fixtures/production-telemetry/v1/empty.json'
import invalid from '../../fixtures/production-telemetry/v1/invalid.json'
import responses from '../../fixtures/production-telemetry/v1/responses.json'
import valid from '../../fixtures/production-telemetry/v1/valid.json'
import { BatchRefused, parseBatch, TELEMETRY_LIMITS } from '@/features/epics/telemetry/contract'
import { EMPTY_CATALOG, extendCatalog } from '@/features/epics/telemetry/merge'
import { parseProductionBatch, PRODUCTION_ERRORS, type ProductionErrorCode } from '@/features/production-telemetry/contract'

/** Contrato `opex.production-telemetry` v1 (OPE-294): os exemplos em JSON são os mesmos que o emissor testa. */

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
const paths = (raw: unknown) => refusal(() => parseProductionBatch(raw)).details.map(({ path }) => path)

describe('exemplos compartilhados', () => {
  it('aceita o lote com medições e o lote sem uso', () => {
    expect(parseProductionBatch(valid)).toEqual(valid)
    expect(parseProductionBatch(empty).measurements).toEqual([])
  })

  it('recusa o exemplo inválido nos caminhos documentados, sem devolver o valor recebido', () => {
    const error = refusal(() => parseProductionBatch(invalid.batch))
    expect(error.code).toBe(invalid.response.code)
    expect(error.details.map(({ path }) => path).sort()).toEqual([...invalid.response.paths].sort())
    expect(JSON.stringify(error.details)).not.toMatch(/Maria|c1bb1fa/)
  })

  it('as respostas documentadas são exatamente as da rota', () => {
    const documented = Object.fromEntries(responses.errors.map(({ code, status }) => [code, status]))
    expect(documented).toEqual(Object.fromEntries(Object.entries(PRODUCTION_ERRORS).map(([code, { status }]) => [code, status])))
    for (const { code, status } of responses.errors) expect(new BatchRefused(code as ProductionErrorCode).status).toBe(status)
  })
})

describe('diferenças do contrato de teste', () => {
  it('um contrato não aceita o lote do outro', () => {
    expect(refusal(() => parseBatch(valid)).code).toBe('INVALID_BATCH')
    expect(refusal(() => parseProductionBatch(testValid)).code).toBe('INVALID_BATCH')
  })

  it('outra versão do contrato tem código próprio', () => {
    expect(refusal(() => parseProductionBatch(batch((copy) => (copy.version = 2)))).code).toBe('UNSUPPORTED_VERSION')
  })

  it.each<[string, (copy: Json) => void, string]>([
    ['sem versão da aplicação', (copy) => delete copy.release, 'release'],
    ['commit abreviado', (copy) => (copy.release.commit = 'c1bb1fa'), 'release.commit'],
    ['campo a mais na versão', (copy) => (copy.release.branch = 'main'), 'release.branch'],
    ['lista de valores vazia', (copy) => (copy.dimensions[0].values = []), 'dimensions.0.values'],
    ['valor repetido', (copy) => copy.dimensions[0].values.push(copy.dimensions[0].values[0]), 'dimensions.0.values'],
    ['valores demais', (copy) => (copy.dimensions[0].values = Array.from({ length: TELEMETRY_LIMITS.valuesPerDimension + 1 }, (_, index) => ({ id: `v${index}`, label: `V ${index}`, side: true }))), 'dimensions.0.values'],
    ['projeto no corpo', (copy) => (copy.project = 'dndicas'), 'project'],
  ])('recusa %s', (_, change, path) => {
    expect(paths(batch(change))).toContain(path)
  })
})

describe('valores declarados', () => {
  it('a primeira definição de cada valor vale, e os novos se juntam', () => {
    const first = extendCatalog(EMPTY_CATALOG, parseProductionBatch(valid))!
    expect(first.dimensions[0]).toMatchObject({ id: 'engine', values: ['rust'], options: valid.dimensions[0]!.values })
    expect(extendCatalog(first, parseProductionBatch(valid))).toBeNull()
    const next = extendCatalog(first, parseProductionBatch(batch((copy) => (copy.dimensions[0].values = [{ id: 'rust', label: 'Outro nome', side: false }, { id: 'idle', label: 'Parado', side: false }]))))!
    expect(next.dimensions[0]!.options!.find(({ id }) => id === 'rust')).toEqual({ id: 'rust', label: 'Rust', side: true })
    expect(next.dimensions[0]!.options!.at(-1)).toEqual({ id: 'idle', label: 'Parado', side: false })
  })
})
