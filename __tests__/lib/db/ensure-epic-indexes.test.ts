import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Sem o índice único, duas telas poderiam abrir duas entregas finais da mesma branch (OPE-291). */

const mocks = vi.hoisted(() => ({ created: [] as string[] }))
vi.mock('@/lib/db/models/Epic', () => {
  const model = (name: string) => ({ createIndexes: async () => void mocks.created.push(name) })
  return { Epic: model('Epic'), EpicOperation: model('EpicOperation'), TaskDelivery: model('TaskDelivery'), TaskDependency: model('TaskDependency'), TaskRelationSync: model('TaskRelationSync') }
})
vi.mock('@/lib/db/models/EpicPromotion', () => ({ EpicPromotion: { createIndexes: async () => void mocks.created.push('EpicPromotion') } }))

import { ensureEpicIndexes } from '@/lib/db/migrations/ensure-epic-indexes'

beforeEach(() => void (mocks.created.length = 0))

describe('ensureEpicIndexes', () => {
  it('cria os índices de todas as coleções dos épicos, inclusive a das entregas finais', async () => {
    await ensureEpicIndexes()
    expect(mocks.created.sort()).toEqual(['Epic', 'EpicOperation', 'EpicPromotion', 'TaskDelivery', 'TaskDependency', 'TaskRelationSync'])
  })

  it('o índice é único e só vale para a entrega aberta', async () => {
    const { EpicPromotion } = await vi.importActual<typeof import('@/lib/db/models/EpicPromotion')>('@/lib/db/models/EpicPromotion')
    expect(EpicPromotion.schema.indexes()).toContainEqual([{ integrationId: 1 }, expect.objectContaining({ unique: true, partialFilterExpression: { status: 'open' } })])
  })
})
