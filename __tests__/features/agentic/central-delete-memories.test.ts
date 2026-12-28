import { beforeEach, describe, expect, it, vi } from 'vitest'

/** OPE-97/OPE-104: excluir uma central arquiva o canal de memórias do agente desenvolvedor dela (Engramind). */

const CENTRAL = 'c0000000000000000000000a'
const mocks = vi.hoisted(() => ({
  active: 0,
  recordAudit: vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined),
  archiveCentralMemories: vi.fn<(id: string) => Promise<boolean>>(async () => true),
  centralDeleteOne: vi.fn(async () => undefined),
  deleteWorkbenches: vi.fn(async () => undefined),
  releaseJob: vi.fn<(jobId: string) => Promise<boolean>>(async () => true),
}))

vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(async () => undefined), recordAudit: mocks.recordAudit, AcaoAuditoria: { CRIAR: 'CRIAR', ATUALIZAR: 'ATUALIZAR', EXCLUIR: 'EXCLUIR' } }))
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/models/Project', () => ({ Project: {} }))
vi.mock('@/lib/db/models/Agentic', async () => ({
  AgenticBuildJob: (await import('../../helpers/memory-model')).memoryModel(),
  AgenticCentral: { findById: () => ({ lean: async () => ({ _id: CENTRAL, projectId: 'projeto-1', projectName: 'opex', config: {} }) }), updateOne: async () => ({ matchedCount: 1 }), deleteOne: mocks.centralDeleteOne },
  AgenticWorkbench: { countDocuments: async () => mocks.active, find: () => ({ select: () => ({ lean: async () => [] }) }), deleteMany: mocks.deleteWorkbenches, exists: async () => null },
  AgenticEvent: { deleteMany: async () => undefined },
}))
vi.mock('@/features/agentic/logic', () => ({ parseCentralConfig: () => ({}) }))
vi.mock('@/features/agentic/server/forks', () => ({ deleteCentralForks: vi.fn(async () => undefined) }))
vi.unmock('@/features/agentic/server/build-job-cleanup')
vi.mock('@/features/agentic/server/preview-build', () => ({ releasePreviewBuild: mocks.releaseJob }))
vi.mock('@/features/agentic/server/files', () => ({ deleteWorkbenchFiles: vi.fn(async () => undefined) }))
vi.mock('@/features/agentic/server/settings', () => ({ assertAgentConfigs: vi.fn() }))
vi.mock('@/features/ai/server/agent-memory-service', () => ({ archiveCentralMemories: mocks.archiveCentralMemories }))

import { BUILD_JOB_RETRY_MS, holdBuildJob, processPendingBuildJobs, releaseBuildJob } from '@/features/agentic/server/build-job-cleanup'
import { deleteCentral } from '@/features/agentic/server/centrals'
import { EpicEnvironment } from '@/lib/db/models/EpicBranches'
import type { MemoryModel } from '../../helpers/memory-model'

const environments = EpicEnvironment as unknown as MemoryModel

beforeEach(() => {
  vi.clearAllMocks()
  mocks.active = 0
  environments.docs.length = 0
})

describe('excluir central', () => {
  it('arquiva o canal de memórias da central e registra na auditoria', async () => {
    await deleteCentral(CENTRAL, 'local')
    expect(mocks.archiveCentralMemories).toHaveBeenCalledWith(CENTRAL)
    expect(mocks.centralDeleteOne).toHaveBeenCalled()
    expect(mocks.recordAudit.mock.calls[0]?.[0]).toMatchObject({ acao: 'EXCLUIR', antes: { produto: 'opex' }, depois: { canalMemoriasArquivado: true } })
  })

  it('host fora do ar ao excluir a central: o job de build pendente sai quando o host volta', async () => {
    await holdBuildJob('mesa-1', 'build-a')
    mocks.releaseJob.mockResolvedValueOnce(false)
    expect(await releaseBuildJob('mesa-1', 'build-a')).toBe(false)
    await deleteCentral(CENTRAL, 'local')
    expect(mocks.deleteWorkbenches).toHaveBeenCalledWith({ centralId: CENTRAL, stage: 'done', centralDeletionId: expect.any(String), _id: { $in: [] } })
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + BUILD_JOB_RETRY_MS + 1_000)
    try {
      expect(await processPendingBuildJobs()).toBe(1)
    } finally {
      now.mockRestore()
    }
    expect(mocks.releaseJob.mock.calls).toEqual([['build-a'], ['build-a']])
  })

  it('Engramind fora do ar: a central é excluída mesmo assim (canal não arquivado)', async () => {
    mocks.archiveCentralMemories.mockResolvedValueOnce(false)
    await deleteCentral(CENTRAL, 'local')
    expect(mocks.centralDeleteOne).toHaveBeenCalled()
    expect(mocks.recordAudit.mock.calls[0]?.[0]).toMatchObject({ depois: { canalMemoriasArquivado: false } })
  })

  it('com mesas em andamento recusa e não toca nas memórias', async () => {
    mocks.active = 1
    await expect(deleteCentral(CENTRAL, 'local')).rejects.toMatchObject({ status: 409 })
    expect(mocks.archiveCentralMemories).not.toHaveBeenCalled()
  })

  it.each([
    ['no ar', { status: 'running', port: 3170 }],
    ['ainda na fila, sem porta', { status: 'queued', port: null }],
  ])('OPE-290: ambiente de teste de épico %s impede a exclusão', async (_label, fields) => {
    await environments.create({ projectId: 'projeto-1', epicId: 'epico', ...fields })
    await expect(deleteCentral(CENTRAL, 'local')).rejects.toMatchObject({ code: 'CENTRAL_IN_USE' })
    expect(mocks.centralDeleteOne).not.toHaveBeenCalled()
  })

  it('OPE-290: ambiente encerrado ou de outro projeto não impede', async () => {
    await environments.create({ projectId: 'projeto-1', epicId: 'epico', status: 'stopped', port: null })
    await environments.create({ projectId: 'projeto-2', epicId: 'epico', status: 'running', port: 3170 })
    await deleteCentral(CENTRAL, 'local')
    expect(mocks.centralDeleteOne).toHaveBeenCalled()
  })
})
