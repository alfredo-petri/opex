import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryModel } from '../../helpers/memory-model'

/** Portas das prévias: mesas e ambientes de teste dos épicos (OPE-290) dividem a mesma faixa em coleções separadas. */

const mocks = vi.hoisted(() => ({ workbench: null as unknown as MemoryModel }))
vi.mock('@/lib/db/models/Agentic', async () => ({ AgenticWorkbench: (mocks.workbench = (await import('../../helpers/memory-model')).memoryModel()) }))

import { EpicBranchSync, EpicEnvironment } from '@/lib/db/models/EpicBranches'
import { allocateEnvironmentPort, allocatePreviewPort } from '@/features/agentic/server/ports'
import { withBranchDefaults } from '../../helpers/epic-branches'

const environments = EpicEnvironment as unknown as MemoryModel
withBranchDefaults(EpicBranchSync, EpicEnvironment)
const RANGE = { min: 3160, max: 3162 }
const free = async () => false
const idOf = (doc: unknown) => String((doc as { _id: unknown })._id)
const workbench = async (port: number | null = null) => idOf(await mocks.workbench.create({ port }))
const environment = async (port: number | null = null) => idOf(await environments.create({ epicId: 'e', projectId: `p${environments.docs.length}`, port }))
const portOf = (model: MemoryModel, id: string) => model.docs.find((doc) => String(doc._id) === id)!.port

beforeEach(() => {
  mocks.workbench.docs.length = 0
  environments.docs.length = 0
})

describe('faixa compartilhada', () => {
  it('a mesa começa do início e o ambiente do fim', async () => {
    expect(await allocatePreviewPort(await workbench(), 'h', RANGE, free)).toBe(3160)
    expect(await allocateEnvironmentPort(await environment(), {}, 'h', RANGE, free)).toBe(3162)
  })

  it('um lado pula as portas do outro e avisa quando a faixa acaba', async () => {
    for (const port of [3160, 3161]) await environment(port)
    const id = await workbench()
    expect(await allocatePreviewPort(id, 'h', RANGE, free)).toBe(3162)
    await expect(allocateEnvironmentPort(await environment(), {}, 'h', RANGE, free)).rejects.toMatchObject({ code: 'NO_FREE_PORT' })
    await expect(allocatePreviewPort(await workbench(), 'h', RANGE, free)).rejects.toMatchObject({ code: 'NO_FREE_PORT' })
  })

  it('a mesma porta reservada pelo outro lado durante a escolha é devolvida', async () => {
    // A mesa grava 3162 depois de o ambiente já ter lido as reservas.
    const race = vi.fn(async (_host: string, port: number) => {
      if (port === 3162) await workbench(3162)
      return false
    })
    const id = await environment()
    expect(await allocateEnvironmentPort(id, {}, 'h', RANGE, race)).toBe(3161)
    expect(portOf(environments, id)).toBe(3161)
    const other = await workbench()
    const raceBack = vi.fn(async (_host: string, port: number) => {
      if (port === 3160) await environment(3160)
      return false
    })
    await expect(allocatePreviewPort(other, 'h', RANGE, raceBack)).rejects.toMatchObject({ code: 'NO_FREE_PORT' })
    expect(portOf(mocks.workbench, other)).toBeNull()
  })

  it('mantém a porta já reservada e pula a ocupada no servidor', async () => {
    expect(await allocateEnvironmentPort(await environment(3161), {}, 'h', RANGE, async () => true)).toBe(3161)
    expect(await allocateEnvironmentPort(await environment(), {}, 'h', RANGE, async (_host, port) => port === 3162)).toBe(3160)
  })

  it.each([
    ['encerrado', { status: 'stopped', holder: null, attempt: null }],
    ['assumido por outro processo', { holder: 'outro' }],
  ])('ambiente %s durante a sondagem: a porta não é gravada', async (_, fields) => {
    const id = await environment()
    const doc = environments.docs.find((item) => String(item._id) === id)!
    Object.assign(doc, { status: 'queued', holder: 'eu', attempt: 'a' })
    const owned = { holder: 'eu', attempt: 'a', status: { $in: ['queued' as const] } }
    const probe = async () => (Object.assign(doc, fields), false)
    expect(await allocateEnvironmentPort(id, owned, 'h', RANGE, probe)).toBeNull()
    expect(doc.port).toBeNull()
  })
})
