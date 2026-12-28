import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryModel } from '../../helpers/memory-model'

/** Serviço e rota dos modelos por etapa do épico (OPE-292). */

const mocks = vi.hoisted(() => ({
  models: {} as Record<string, MemoryModel>,
  audit: vi.fn(),
  publish: vi.fn(),
  afterResponse: vi.fn(),
  assertAgentConfigs: vi.fn(async () => undefined),
  adversaryApplies: vi.fn(async (_centralId: string) => false),
}))

vi.unmock('@/features/epics/server/model-overrides')
vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(), recordAudit: mocks.audit, AcaoAuditoria: { CRIAR: 'CRIAR', ATUALIZAR: 'ATUALIZAR', MOVER: 'MOVER', EXCLUIR: 'EXCLUIR' } }))
vi.mock('@/lib/logger', () => {
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
  return { logger, loggerFor: () => logger }
})
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: mocks.publish, publishToChannels: vi.fn() }))
vi.mock('@/lib/after-response', () => ({ runAfterResponse: mocks.afterResponse }))
vi.mock('@/features/ai/server/settings', () => ({ loadTaskRefinementSettings: async () => ({ settings: { agent: 'plan', model: 'refiner/model', variant: null } }) }))
vi.mock('@/features/adversarial-agent/server/workflow-hook', () => ({
  adversaryAgent: async () => ({ agent: 'review', model: 'adversary/model', variant: null, fallbacks: [] }),
  adversaryApplies: mocks.adversaryApplies,
}))
vi.mock('@/features/agentic/server/centrals', () => ({ loadCentral: vi.fn() }))
vi.mock('@/features/agentic/server/settings', async () => {
  const { DEFAULT_AGENTIC_SETTINGS } = await import('@/features/agentic/schemas')
  const agents = { ...DEFAULT_AGENTIC_SETTINGS.agents, planning: { agent: 'plan', model: 'global/model', variant: null } }
  return { loadAgenticSettings: async () => ({ settings: { ...DEFAULT_AGENTIC_SETTINGS, agents } }), assertAgentConfigs: mocks.assertAgentConfigs }
})
vi.mock('@/lib/db/models/DevTask', async () => {
  mocks.models.task = (await import('../../helpers/memory-model')).memoryModel()
  return { DevTask: mocks.models.task }
})
vi.mock('@/lib/db/models/Agentic', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.central = memoryModel()
  return { AgenticCentral: mocks.models.central, AgenticWorkbench: memoryModel(), AgenticFork: memoryModel() }
})

import { GET, PUT } from '@/app/api/epics/[id]/models/route'
import { Epic, EpicLock } from '@/lib/db/models/Epic'
import { defaultCentralConfig } from '@/features/agentic/schemas'
import type { WorkbenchModelRole } from '@/features/agentic/constants'
import { epicModels, taskEpicModels } from '@/features/epics/server/model-overrides'
import { getEpicModels, setEpicModel } from '@/features/epics/server/models'

const epics = Epic as unknown as MemoryModel
const GPT = { model: 'openai/gpt-5', variant: 'high' }

const newTask = async (code: string, projectId: string, fields: Record<string, unknown> = {}) =>
  String(((await mocks.models.task!.create({ code, title: code, projectId, kind: 'task', epicId: null, archived: false, ...fields })) as unknown as { _id: string })._id)

/** Central com um modelo próprio no Planejamento (`null` = segue o padrão global). */
const newCentral = (projectId: string, planning: string | null = null) => {
  const config = defaultCentralConfig('/home/u/app')
  return mocks.models.central!.create({ projectId, projectName: projectId, config: { ...config, agents: { ...config.agents, ...(planning ? { planning: { agent: null, model: planning, variant: null } } : {}) } } })
}

async function newEpic(status = 'active', projects = ['app']) {
  const id = await newTask('OPE-1', projects[0]!, { kind: 'epic' })
  await epics.create({ taskId: id, color: 'info', icon: 'target', columnKey: null, columnName: 'x', status, concludedAt: null })
  const children = await Promise.all(projects.map((project, index) => newTask(`OPE-${index + 2}`, project, { epicId: id })))
  return { id, children }
}

const saved = () => epics.docs[0]!.modelOverrides
const role = async (id: string, name: WorkbenchModelRole) => (await getEpicModels(id)).roles.find((item) => item.role === name)
const set = (id: string, name: WorkbenchModelRole, value: { model: string | null; variant: string | null }) => setEpicModel(id, { role: name, ...value }, 'local')
const put = (id: string, body: unknown) => PUT(new Request('http://x', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id }) } as never)

beforeEach(() => {
  vi.clearAllMocks()
  mocks.adversaryApplies.mockResolvedValue(false)
  for (const item of [...Object.values(mocks.models), epics, EpicLock as unknown as MemoryModel]) item.docs.length = 0
})

describe('gravar e voltar a herdar', () => {
  it('grava a etapa, confere no OpenCode, audita e avisa sem reavaliar a execução', async () => {
    await newCentral('app', 'central/model')
    const { id } = await newEpic()
    const dto = await set(id, 'planning', GPT)

    expect(saved()).toEqual({ planning: GPT })
    expect(mocks.assertAgentConfigs).toHaveBeenCalledWith([{ label: 'Planejamento', config: { agent: null, ...GPT } }], false)
    expect(dto.roles.find((item) => item.role === 'planning')!.choice).toMatchObject({ ...GPT, overridden: true, source: 'epic', inherited: { model: 'central/model', variant: null }, inheritedSource: 'central' })
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ entidadeId: id, antes: { codigo: 'OPE-1', etapa: 'Planejamento', modelo: 'herda da central' }, depois: { codigo: 'OPE-1', etapa: 'Planejamento', modelo: 'openai/gpt-5 (high)', origem: 'tela' } }))
    expect(mocks.publish).toHaveBeenCalledWith('epic-updated', { epicId: id, change: 'models' })
    expect(mocks.afterResponse).not.toHaveBeenCalled()
  })

  it('voltar a herdar remove só aquela etapa; repetir o mesmo valor não audita nem avisa', async () => {
    const { id } = await newEpic()
    await set(id, 'planning', GPT)
    await set(id, 'build', GPT)
    await set(id, 'planning', { model: null, variant: null })
    expect(saved()).toEqual({ build: GPT })
    expect((await role(id, 'planning'))!.choice).toMatchObject({ model: 'global/model', overridden: false, source: 'global' })
    mocks.audit.mockClear()
    mocks.publish.mockClear()
    await set(id, 'build', GPT)
    expect(mocks.audit).not.toHaveBeenCalled()
    expect(mocks.publish).not.toHaveBeenCalled()
  })

  it('duas etapas trocadas ao mesmo tempo não se sobrescrevem', async () => {
    const { id } = await newEpic()
    await Promise.all([set(id, 'planning', GPT), set(id, 'pr', { model: 'openai/o3', variant: null })])
    expect(saved()).toEqual({ planning: GPT, pr: { model: 'openai/o3', variant: null } })
  })

  it('modelo recusado pelo OpenCode não é gravado', async () => {
    const { id } = await newEpic()
    mocks.assertAgentConfigs.mockRejectedValueOnce(Object.assign(new Error('modelo x/y não está disponível'), { status: 400 }))
    await expect(set(id, 'planning', { model: 'x/y', variant: null })).rejects.toMatchObject({ status: 400 })
    expect(saved()).toBeUndefined()
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})

describe('épico encerrado', () => {
  it.each(['concluded', 'archived'])('%s: não grava, mas continua valendo para as mesas abertas', async (status) => {
    const { id, children } = await newEpic(status)
    epics.docs[0]!.modelOverrides = { planning: GPT }
    await expect(set(id, 'planning', { model: null, variant: null })).rejects.toMatchObject({ status: 409 })
    expect((await getEpicModels(id)).editable).toBe(false)
    expect(await taskEpicModels(children[0]!)).toEqual({ planning: GPT })
  })
})

describe('leitura do turno', () => {
  it('segue o épico atual da tarefa: transferida ou desvinculada, muda a herança', async () => {
    const { id, children } = await newEpic()
    await set(id, 'planning', GPT)
    expect(await epicModels(id)).toEqual({ planning: GPT })
    expect(await taskEpicModels(children[0]!)).toEqual({ planning: GPT })
    mocks.models.task!.docs.find((doc) => String(doc._id) === children[0])!.epicId = null
    expect(await taskEpicModels(children[0]!)).toEqual({})
  })
})

describe('valor herdado', () => {
  it('centrais iguais mostram um valor; diferentes, uma linha por projeto', async () => {
    await newCentral('api', 'central/model')
    await newCentral('web', 'central/model')
    const { id } = await newEpic('active', ['api', 'web'])
    expect(await role(id, 'planning')).toMatchObject({ choice: { model: 'central/model', source: 'central' }, byCentral: null })

    mocks.models.central!.docs[1]!.config = defaultCentralConfig('/home/u/web')
    expect((await role(id, 'planning'))!.byCentral).toEqual([
      { project: 'api', model: 'central/model', variant: null, source: 'central' },
      { project: 'web', model: 'global/model', variant: null, source: 'global' },
    ])
  })

  it('refinamento herda do Agente Refinador; o Adversário só aparece quando revisa uma central ou já tem modelo', async () => {
    await newCentral('app')
    const { id } = await newEpic()
    expect((await role(id, 'refinement'))!.choice).toMatchObject({ model: 'refiner/model', source: 'refiner' })
    expect(await role(id, 'adversarial')).toBeUndefined()
    mocks.adversaryApplies.mockResolvedValue(true)
    expect((await role(id, 'adversarial'))!.choice).toMatchObject({ model: 'adversary/model', source: 'adversary' })
    mocks.adversaryApplies.mockResolvedValue(false)
    await set(id, 'adversarial', GPT)
    expect((await role(id, 'adversarial'))!.choice).toMatchObject({ ...GPT, source: 'epic' })
  })
})

describe('rota', () => {
  it('lê e grava uma etapa; papel fora da lista é recusado', async () => {
    const { id } = await newEpic()
    expect((await put(id, { role: 'planning', ...GPT })).status).toBe(200)
    const read = await GET(new Request('http://x') as never, { params: Promise.resolve({ id }) } as never)
    expect(((await read.json()) as { data: { roles: { role: string; choice: unknown }[] } }).data.roles.find((item) => item.role === 'planning')!.choice).toMatchObject(GPT)
    // O Guia da entrega não é configurado por épico.
    expect((await put(id, { role: 'guide', ...GPT })).status).toBe(400)
    expect(saved()).toEqual({ planning: GPT })
  })
})
