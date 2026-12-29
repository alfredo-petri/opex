import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Sem o índice único, duas telas poderiam abrir duas entregas finais da mesma branch (OPE-291). */

const mocks = vi.hoisted(() => ({ created: [] as string[] }))
vi.mock('@/lib/db/models/Epic', () => {
  const model = (name: string) => ({ createIndexes: async () => void mocks.created.push(name) })
  return { Epic: model('Epic'), EpicOperation: model('EpicOperation'), TaskDelivery: model('TaskDelivery'), TaskDependency: model('TaskDependency'), TaskRelationSync: model('TaskRelationSync') }
})
vi.mock('@/lib/db/models/EpicPromotion', () => ({ EpicPromotion: { createIndexes: async () => void mocks.created.push('EpicPromotion') } }))
vi.mock('@/lib/db/models/EpicBranches', () => {
  const model = (name: string) => ({ createIndexes: async () => void mocks.created.push(name) })
  return { EpicBranchSync: model('EpicBranchSync'), EpicEnvironment: model('EpicEnvironment') }
})
vi.mock('@/lib/db/models/EpicTelemetry', () => {
  const model = (name: string) => ({ createIndexes: async () => void mocks.created.push(name) })
  return { EpicTestPublication: model('EpicTestPublication'), EpicTestTelemetryBatch: model('EpicTestTelemetryBatch'), EpicTestTelemetryHour: model('EpicTestTelemetryHour') }
})

import { ensureEpicIndexes } from '@/lib/db/migrations/ensure-epic-indexes'

beforeEach(() => void (mocks.created.length = 0))

describe('ensureEpicIndexes', () => {
  it('cria os índices de todas as coleções dos épicos, inclusive a das entregas finais', async () => {
    await ensureEpicIndexes()
    expect(mocks.created.sort()).toEqual(['Epic', 'EpicBranchSync', 'EpicEnvironment', 'EpicOperation', 'EpicPromotion', 'EpicTestPublication', 'EpicTestTelemetryBatch', 'EpicTestTelemetryHour', 'TaskDelivery', 'TaskDependency', 'TaskRelationSync'])
  })

  it('o índice é único e só vale para a entrega aberta', async () => {
    const { EpicPromotion } = await vi.importActual<typeof import('@/lib/db/models/EpicPromotion')>('@/lib/db/models/EpicPromotion')
    expect(EpicPromotion.schema.indexes()).toContainEqual([{ integrationId: 1 }, expect.objectContaining({ unique: true, partialFilterExpression: { status: 'open' } })])
  })

  it('uma sincronização aberta por branch, um ambiente por repositório e uma porta por ambiente (OPE-290)', async () => {
    const { EpicBranchSync, EpicEnvironment } = await vi.importActual<typeof import('@/lib/db/models/EpicBranches')>('@/lib/db/models/EpicBranches')
    expect(EpicBranchSync.schema.indexes()).toContainEqual([{ openKey: 1 }, expect.objectContaining({ unique: true })])
    expect(EpicEnvironment.schema.indexes()).toContainEqual([{ epicId: 1, projectId: 1 }, expect.objectContaining({ unique: true })])
    expect(EpicEnvironment.schema.indexes()).toContainEqual([{ port: 1 }, expect.objectContaining({ unique: true })])
  })

  it('telemetria de teste: um resumo por publicação e hora e um identificador por publicação, apagados sozinhos ao vencer (OPE-293)', async () => {
    const { EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour } = await vi.importActual<typeof import('@/lib/db/models/EpicTelemetry')>('@/lib/db/models/EpicTelemetry')
    expect(EpicTestTelemetryHour.schema.indexes()).toContainEqual([{ publicationId: 1, hour: 1 }, expect.objectContaining({ unique: true })])
    expect(EpicTestTelemetryBatch.schema.indexes()).toContainEqual([{ publicationId: 1, batch: 1 }, expect.objectContaining({ unique: true })])
    for (const model of [EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour]) expect(model.schema.indexes()).toContainEqual([{ expiresAt: 1 }, expect.objectContaining({ expireAfterSeconds: 0 })])
  })
})
