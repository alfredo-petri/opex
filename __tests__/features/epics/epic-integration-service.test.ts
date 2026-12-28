import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Configuração da branch de integração (OPE-289): criação, troca, impedimentos e disputas, com o GitHub simulado. */

const mocks = vi.hoisted(() => ({
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  pending: [] as Promise<unknown>[],
  audit: vi.fn(),
  publish: vi.fn(async () => undefined),
  queue: vi.fn(),
}))

vi.unmock('@/features/epics/server/gate')
vi.unmock('@/features/epics/server/integration/route')
vi.unmock('@/features/epics/server/deliveries')
vi.mock('@/lib/db', async () => ({ dbConnect: vi.fn(), recordAudit: mocks.audit, recordAuditStrict: vi.fn(), AcaoAuditoria: (await import('../../helpers/epic-integration')).auditActions }))
vi.mock('@/lib/logger', async () => (await import('../../helpers/epic-integration')).quietLogger())
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: mocks.publish }))
vi.mock('@/lib/after-response', () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task()) }))
vi.mock('@/features/tasks/server/service', () => ({ TASK_AUDIT_ENTITY: 'Tarefa', publishTasksUpdated: vi.fn() }))
vi.mock('@/features/agentic/server/queue', () => ({ notifyTasksColumnChanged: mocks.queue, pumpCentralQueue: vi.fn() }))
vi.mock('@/features/agentic/server/settings', () => ({ assertAgentConfigs: vi.fn() }))
vi.mock('@/features/agentic/server/log', () => ({ centralLogger: () => ({ info: vi.fn() }) }))
vi.mock('@/features/github/client', async () => {
  mocks.refs = (await import('../../helpers/fake-refs')).fakeRefs()
  return mocks.refs.clientMock()
})
vi.mock('@/lib/db/models/DevTask', async () => ({ DevTask: (mocks.models.task = (await import('../../helpers/memory-model')).memoryModel()) }))
vi.mock('@/lib/db/models/Project', async () => ({ Project: (mocks.models.project = (await import('../../helpers/memory-model')).memoryModel()) }))
vi.mock('@/lib/db/models/Github', async () => ({ GithubIssueLink: (mocks.models.link = (await import('../../helpers/memory-model')).memoryModel()) }))
vi.mock('@/lib/db/models/Agentic', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.central = memoryModel()
  mocks.models.workbench = memoryModel()
  return { AgenticCentral: mocks.models.central, AgenticWorkbench: mocks.models.workbench }
})

import { GET as listRoute } from '@/app/api/epics/[id]/integrations/route'
import { POST as actionRoute, PUT as configureRoute } from '@/app/api/epics/[id]/integrations/[projectId]/route'
import { Epic, EpicLock, TaskDelivery, TaskDependency } from '@/lib/db/models/Epic'
import { updateCentral } from '@/features/agentic/server/centrals'
import { defaultCentralConfig } from '@/features/agentic/schemas'
// Carregado antes: dois `import()` simultâneos de um módulo simulado travam o Vitest.
import '@/features/epics/server/execution/reconcile'
import { recordWorkbenchMerge } from '@/features/epics/server/deliveries'
import { prepareRoute } from '@/features/epics/server/integration/route'
import { checkEpicIntegration, configureIntegration, getEpicIntegrations, listIntegrationBranches, previewIntegration } from '@/features/epics/server/integration/service'
import { integrationScene, mergeOf, uniqueLock } from '../../helpers/epic-integration'

const epicModels = [Epic, EpicLock, TaskDelivery, TaskDependency] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
uniqueLock(EpicLock)
const REPO = 'o/app'
const BRANCH = 'epic/ope-1'

let projectId = ''
let epicId = ''
let childId = ''

const create = (branch = BRANCH, current: string | null = null, confirmations: ('shared' | 'protected')[] = []) => configureIntegration(epicId, projectId, { choice: { mode: 'create', branch }, current, confirmations }, 'local')
const use = (branch: string, current: string | null = null, confirmations: ('shared' | 'protected')[] = []) => configureIntegration(epicId, projectId, { choice: { mode: 'existing', branch }, current, confirmations }, 'local')
const inherit = (current: string | null) => configureIntegration(epicId, projectId, { choice: { mode: 'inherit' }, current, confirmations: [] }, 'local')
const integrations = () => scene.epicDoc(epicId).integrations ?? []
const live = () => integrations().find((item) => item.state !== 'retired')
const openWorkbench = (fields: Record<string, unknown> = {}) => mocks.models.workbench!.create({ taskId: childId, taskCode: 'OPE-2', stage: 'implementing', branch: 'feat/ope-2', ...fields })

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.pending.length = 0
  for (const model of [...Object.values(mocks.models), ...epicModels]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  epicId = await scene.epic('OPE-1', projectId)
  childId = await scene.task('OPE-2', projectId, { epicId })
})

describe('épico sem configuração', () => {
  it('sem o comando protegido de produção bloqueia a simulação e a gravação', async () => {
    const runtime = process as NodeJS.Process & { opexEpicRoutesRuntime?: string }
    const previous = runtime.opexEpicRoutesRuntime
    delete runtime.opexEpicRoutesRuntime
    try {
      const preview = await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })
      expect(preview.blockers[0]).toContain('proteção de rollback')
      await expect(create()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
      expect(mocks.refs.writes()).toHaveLength(0)
    } finally {
      runtime.opexEpicRoutesRuntime = previous
    }
  })

  it('prévia compartilhada permite herdar e simular, mas não ativa nem cria a branch', async () => {
    vi.stubEnv('OPEX_PREVIEW', '1')
    try {
      expect((await prepareRoute(childId)).route?.mode).toBe('inherited')
      const preview = await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })
      expect(preview.blockers[0]).toContain('A prévia compartilha o banco')
      await expect(create()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
      await expect(use(BRANCH)).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
      expect(mocks.refs.writes()).toHaveLength(0)
      expect(integrations()).toHaveLength(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('herda da central, sem gravar nada nem consultar o GitHub', async () => {
    const { repos, editable } = await getEpicIntegrations(epicId)
    expect(editable).toBe(true)
    expect(repos).toEqual([expect.objectContaining({ projectId, integration: null, impediment: null, tasks: 1, suggestion: 'epic/ope-1-branches-de-epicos', route: { mode: 'inherited', base: 'main', target: 'main', finalTarget: 'main' } })])
    expect(mocks.refs.calls).toHaveLength(0)
    await inherit(null)
    expect(integrations()).toHaveLength(0)
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})

describe('criar a branch', () => {
  it('a prévia mostra de onde ela sai e não cria nada', async () => {
    const preview = await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })
    expect(preview).toMatchObject({ blockers: [], confirmations: [], from: { ref: 'main', sha: 'app-m2' }, route: { mode: 'isolated', base: BRANCH, finalTarget: 'main' } })
    expect(mocks.refs.writes()).toHaveLength(0)
    expect(integrations()).toHaveLength(0)
  })

  it('cria a partir do destino final, guarda a origem, audita e acorda a fila', async () => {
    const dto = await create()
    expect(mocks.refs.head(REPO, BRANCH)).toBe('app-m2')
    expect(live()).toMatchObject({ projectId, repo: REPO, branch: BRANCH, finalBranch: 'main', origin: 'created', createdFrom: { ref: 'main', sha: 'app-m2' }, state: 'active', by: 'local' })
    expect(dto.repos[0]).toMatchObject({ impediment: null, integration: { state: 'active', check: { status: 'ok' } } })
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ entidadeId: epicId, antes: expect.objectContaining({ branch: 'herda da central' }), depois: expect.objectContaining({ branch: `${BRANCH} (destino final: main)`, criadaDe: 'main (app-m2)' }) }))
    await scene.settle()
    expect(mocks.queue).toHaveBeenCalledWith([childId])
  })

  it('com a base diferente do destino, sai do destino: nada que só está na base entra no épico', async () => {
    mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'develop', prTargetBranch: 'main' } }
    mocks.refs.set(REPO, 'develop', ['app-m1', 'app-m2', 'so-da-develop'])
    const preview = await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })
    expect(preview).toMatchObject({ from: { ref: 'main', sha: 'app-m2' } })
    await create()
    expect(mocks.refs.head(REPO, BRANCH)).toBe('app-m2')
    expect(live()!.createdFrom).toMatchObject({ ref: 'main', sha: 'app-m2' })
  })

  it('nunca sobrescreve uma branch que já existe', async () => {
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'alheio'])
    await expect(create()).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_BLOCKED' })
    expect(mocks.refs.head(REPO, BRANCH)).toBe('alheio')
    expect(integrations()).toHaveLength(0)
  })

  it('branch criada por outra pessoa entre a conferência e o pedido: recusa e volta a herdar', async () => {
    mocks.refs.failWhen((path, method) => {
      if (method === 'POST' && path.endsWith('/git/refs')) mocks.refs.set(REPO, BRANCH, ['app-m1', 'alheio'])
      return null
    })
    await expect(create()).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_EXISTS', status: 409 })
    expect(live()).toBeUndefined()
    expect(mocks.refs.head(REPO, BRANCH)).toBe('alheio')
  })

  it('sem resposta do GitHub, fica pendente, segura as mesas e pode ser resolvida com a branch encontrada', async () => {
    mocks.refs.failWhen((path, method) => (method === 'POST' && path.endsWith('/git/refs') ? { code: 'UNAVAILABLE', status: 504, after: true } : null))
    await expect(create()).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_UNCERTAIN', status: 502 })
    mocks.refs.failWhen(null)
    const pending = live()!
    expect(pending.state).toBe('creating')
    expect((await getEpicIntegrations(epicId)).repos[0]).toMatchObject({ impediment: expect.stringContaining('ainda está sendo criada'), integration: { unresolved: false } })
    // Recém-pedida: outra tela não atropela a criação.
    await expect(use(BRANCH, pending.id)).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_BLOCKED' })
    scene.epicDoc(epicId).integrations = integrations().map((item) => ({ ...item, at: new Date(Date.now() - 120_000) }))
    expect((await getEpicIntegrations(epicId)).repos[0]!.integration!.unresolved).toBe(true)
    await use(BRANCH, pending.id)
    expect(live()).toMatchObject({ state: 'active', origin: 'existing', branch: BRANCH })
  })

  it('token sem permissão de escrita é avisado antes', async () => {
    mocks.refs.denyPush()
    expect((await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })).blockers).toEqual([expect.stringContaining('não pode criar branches')])
  })

  it('GitHub fora do ar não grava nada', async () => {
    mocks.refs.failWhen(() => ({ code: 'UNAVAILABLE', status: 503 }))
    await expect(create()).rejects.toBeTruthy()
    expect(integrations()).toHaveLength(0)
  })
})

describe('usar uma branch existente', () => {
  it('a base, o destino, a padrão e as branches de trabalho são recusadas com o motivo', async () => {
    mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'develop', prTargetBranch: 'staging' } }
    for (const branch of ['develop', 'staging', 'feat/ope-2', 'feat/ope-9']) mocks.refs.set(REPO, branch, ['app-m1', branch])
    await openWorkbench({ gitRoute: { repo: REPO } })
    // Mesa anterior à OPE-289: sem rota, o repositório vem da central.
    await openWorkbench({ taskCode: 'OPE-9', branch: 'feat/ope-9', centralId: String(mocks.models.central!.docs[0]!._id) })
    const conflictOf = Object.fromEntries((await listIntegrationBranches(epicId, projectId, '')).branches.map((branch) => [branch.name, branch.conflict]))
    expect(conflictOf).toEqual({ main: 'É a branch padrão do repositório', develop: 'É a base ou o destino da central', staging: 'É a base ou o destino da central', 'feat/ope-2': 'É a branch de trabalho de OPE-2', 'feat/ope-9': 'É a branch de trabalho de OPE-9' })
    for (const branch of Object.keys(conflictOf)) await expect(use(branch)).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_BLOCKED' })
  })

  it('a busca filtra pelo nome', async () => {
    mocks.refs.set(REPO, 'release/1', ['app-m1'])
    expect((await listIntegrationBranches(epicId, projectId, 'REL')).branches.map((branch) => branch.name)).toEqual(['release/1'])
  })

  it('branch inexistente é recusada', async () => {
    await expect(use('sumiu')).rejects.toThrow(/não existe em o\/app/)
  })

  it('branch de outro épico ou protegida só entra com o aceite', async () => {
    mocks.refs.set(REPO, 'epic/shared', ['app-m1', 'x1'])
    mocks.refs.protect(REPO, 'epic/shared')
    const other = await scene.epic('OPE-90', projectId)
    await scene.task('OPE-91', projectId, { epicId: other })
    await configureIntegration(other, projectId, { choice: { mode: 'existing', branch: 'epic/shared' }, current: null, confirmations: ['protected'] }, 'local')
    await expect(use('epic/shared')).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CONFIRM', message: expect.stringContaining('OPE-90') })
    await expect(use('epic/shared', null, ['shared'])).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CONFIRM', message: expect.stringContaining('protegida') })
    await use('epic/shared', null, ['shared', 'protected'])
    expect(live()!.branch).toBe('epic/shared')
  })
})

describe('trocar e remover', () => {
  it('com mesa aberta na branch, a troca é recusada citando a tarefa', async () => {
    await create()
    const { id } = live()!
    await openWorkbench({ gitRoute: { integrationId: id, repo: REPO } })
    await expect(inherit(id)).rejects.toThrow(/OPE-2/)
    expect(live()!.id).toBe(id)
    mocks.models.workbench!.docs[0]!.stage = 'done'
    await inherit(id)
    expect(live()).toBeUndefined()
    // Voltar a herdar nunca apaga a branch.
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
  })

  it('sair de herdar com mesas abertas é permitido, com o aviso', async () => {
    await openWorkbench()
    const preview = await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })
    expect(preview.blockers).toEqual([])
    expect(preview.consequences.join(' ')).toContain('OPE-2')
    expect(preview.consequences.join(' ')).toContain(`Confira o destino ${BRANCH} e faça o merge dos PRs das filhas manualmente no GitHub`)
  })

  it('com automação ligada a simulação indica a branch autorizada para a escrita', async () => {
    mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'develop', prTargetBranch: 'main', autoMerge: true } }
    const preview = await previewIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null })
    expect(preview.consequences.join(' ')).toContain(`grava somente em ${BRANCH}`)
  })

  it('entrega que só existe na branch atual impede a mudança até o código estar na próxima', async () => {
    await create()
    const { id } = live()!
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(childId, mergeOf(REPO, 7, BRANCH, 'entrega'))
    await expect(inherit(id)).rejects.toThrow(/OPE-2.*Leve-as para main/)
    mocks.refs.set(REPO, 'epic/nova', ['app-m1', 'app-m2'])
    await expect(use('epic/nova', id)).rejects.toThrow(/OPE-2/)
    mocks.refs.commit(REPO, 'epic/nova', 'entrega')
    await use('epic/nova', id)
    expect(live()!.branch).toBe('epic/nova')
  })

  it('a troca que o GitHub recusa mantém a branch anterior valendo, e as próximas mesas não voltam para a central', async () => {
    await create()
    const { id } = live()!
    mocks.refs.failWhen((path, method) => {
      if (method === 'POST' && path.endsWith('/git/refs')) mocks.refs.set(REPO, 'epic/nova', ['app-m1', 'alheio'])
      return null
    })
    await expect(create('epic/nova', id)).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_EXISTS' })
    mocks.refs.failWhen(null)
    expect(live()).toMatchObject({ id, branch: BRANCH, state: 'active' })
    expect((await prepareRoute(childId)).route).toMatchObject({ mode: 'isolated', base: BRANCH, target: BRANCH })
  })

  it('a troca que dá certo aposenta a anterior na mesma gravação', async () => {
    await create()
    const { id } = live()!
    await create('epic/nova', id)
    expect(integrations().map((item) => [item.branch, item.state])).toEqual([[BRANCH, 'retired'], ['epic/nova', 'active']])
  })

  it('a prévia que ficou velha é recusada na gravação', async () => {
    const choice = { mode: 'create' as const, branch: BRANCH }
    const { token } = await previewIntegration(epicId, projectId, { choice, current: null })
    mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'develop', prTargetBranch: 'staging' } }
    mocks.refs.set(REPO, 'staging', ['app-m1'])
    await expect(configureIntegration(epicId, projectId, { choice, current: null, confirmations: [], preview: token }, 'local')).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
    expect(integrations()).toHaveLength(0)
  })

  it.each(['antes', 'durante'])('recusa autoMerge alterado %s da confirmação', async (when) => {
    const choice = { mode: 'create' as const, branch: BRANCH }
    const central = mocks.models.central!.docs[0]!
    const git = { baseBranch: 'develop', prTargetBranch: 'main', autoMerge: false }
    central.config = { git }
    const { token } = await previewIntegration(epicId, projectId, { choice, current: null })
    const enable = () => { central.config = { git: { ...git, autoMerge: true } } }
    if (when === 'antes') enable()
    else mocks.refs.failWhen(() => { enable(); return null })
    await expect(configureIntegration(epicId, projectId, { choice, current: null, confirmations: [], preview: token }, 'local')).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
    expect(integrations()).toHaveLength(0)
    expect(mocks.refs.writes()).toHaveLength(0)
  })

  it('reconfere o modo de merge após consultar o compartilhamento sob a trava', async () => {
    const choice = { mode: 'create' as const, branch: BRANCH }
    const central = mocks.models.central!.docs[0]!
    const git = { baseBranch: 'develop', prTargetBranch: 'main', autoMerge: false }
    central.config = { git }
    const { token } = await previewIntegration(epicId, projectId, { choice, current: null })
    const model = Epic as unknown as MemoryModel
    const find = model.find
    const spy = vi.spyOn(model, 'find').mockImplementation(filter => {
      if (filter?.integrations && (EpicLock as unknown as MemoryModel).docs.some(lock => Number(lock.expiresAt) > Date.now())) {
        central.config = { git: { ...git, autoMerge: true } }
      }
      return find(filter)
    })
    try {
      await expect(configureIntegration(epicId, projectId, { choice, current: null, confirmations: [], preview: token }, 'local')).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
      expect(integrations()).toHaveLength(0)
      expect(mocks.refs.writes()).toHaveLength(0)
    } finally { spy.mockRestore() }
  })

  it('expiração durante a releitura do épico exige nova confirmação mesmo sem outro titular', async () => {
    const model = Epic as unknown as MemoryModel
    const find = model.findOne
    vi.useFakeTimers({ toFake: ['Date'] })
    const spy = vi.spyOn(model, 'findOne').mockImplementation(filter => {
      if (model.docs[0]?.integrationWriteId) vi.setSystemTime(Date.now() + 21_000)
      return find(filter)
    })
    try {
      await expect(create()).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
      expect(integrations()).toHaveLength(0)
      expect(mocks.refs.writes()).toHaveLength(0)
    } finally { spy.mockRestore(); vi.useRealTimers() }
    await create()
    expect(live()?.branch).toBe(BRANCH)
  })

  it('a edição da central após expirar a trava cancela até a gravação já enviada ao banco', async () => {
    const central = mocks.models.central!.docs[0]!
    const config = defaultCentralConfig('/home/u/app')
    config.git.autoMerge = false
    central.config = config
    const choice = { mode: 'create' as const, branch: BRANCH }
    const { token } = await previewIntegration(epicId, projectId, { choice, current: null })
    const model = Epic as unknown as MemoryModel
    const write = model.updateOne
    vi.useFakeTimers({ toFake: ['Date'] })
    const spy = vi.spyOn(model, 'updateOne').mockImplementation(async (filter, change, options) => {
      if (filter.integrationWriteId && JSON.stringify(change).includes('"integrations"')) {
        vi.setSystemTime(Date.now() + 21_000)
        await updateCentral(String(central._id), { ...config, git: { ...config.git, autoMerge: true } }, 'local')
      }
      return write(filter, change, options)
    })
    try {
      await expect(configureIntegration(epicId, projectId, { choice, current: null, confirmations: [], preview: token }, 'local')).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
      expect(central.config).toMatchObject({ git: { autoMerge: true } })
      expect(central.integrationWrite).toBeNull()
      expect(integrations()).toHaveLength(0)
      expect(mocks.refs.writes()).toHaveLength(0)
    } finally { spy.mockRestore(); vi.useRealTimers() }
  })

  it.each(['ativa', 'mesa aberta'])('recusa destino final em colisão com integração: %s', async scenario => {
    const central = mocks.models.central!.docs[0]!
    if (scenario === 'ativa') await create()
    else await openWorkbench({ centralId: String(central._id), gitRoute: { mode: 'isolated', target: BRANCH } })
    const config = defaultCentralConfig('/home/u/app')
    config.git.prTargetBranch = BRANCH
    await expect(updateCentral(String(central._id), config, 'local')).rejects.toMatchObject({ code: 'CENTRAL_TARGET_IN_USE' })
    expect(central.config).not.toMatchObject({ git: { prTargetBranch: BRANCH } })
  })

  it('o épico encerrado não muda de branch', async () => {
    scene.epicDoc(epicId).status = 'concluded'
    await expect(create()).rejects.toMatchObject({ code: 'EPIC_NOT_ACTIVE' })
    expect((await getEpicIntegrations(epicId)).editable).toBe(false)
  })
})

describe('disputas', () => {
  it('duas telas ao mesmo tempo: uma vence, a outra é avisada, e fica uma configuração só', async () => {
    const results = await Promise.allSettled([create('epic/um'), create('epic/dois')])
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({ reason: { code: 'EPIC_INTEGRATION_CHANGED' } })
    expect(integrations()).toHaveLength(1)
    // A que perdeu não deixou branch no GitHub.
    expect([mocks.refs.has(REPO, 'epic/um'), mocks.refs.has(REPO, 'epic/dois')].filter(Boolean)).toHaveLength(1)
  })

  it('configuração vista numa tela antiga é recusada', async () => {
    await create()
    await expect(use(BRANCH, null)).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
  })

  it('a central que muda durante a conferência cancela a gravação', async () => {
    let changed = false
    mocks.refs.failWhen((path) => {
      if (!changed && path.includes('/git/ref/heads/main')) {
        changed = true
        mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'develop' } }
      }
      return null
    })
    await expect(create()).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
    expect(integrations()).toHaveLength(0)
    expect(mocks.refs.has(REPO, BRANCH)).toBe(false)
  })
})

describe('conferir agora', () => {
  it('explica branch ausente, reescrita, sem acesso e GitHub fora do ar, e se recupera', async () => {
    await create()
    const check = async () => (await checkEpicIntegration(epicId, projectId)).repos[0]!
    mocks.refs.commit(REPO, BRANCH, 'c3')
    expect(await check()).toMatchObject({ impediment: null })

    mocks.refs.remove(REPO, BRANCH)
    expect(await check()).toMatchObject({ integration: { check: { status: 'missing' } }, impediment: expect.stringContaining('não existe mais') })
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'outra'])
    expect(await check()).toMatchObject({ integration: { check: { status: 'rewritten' } }, impediment: expect.stringContaining('c3') })
    mocks.refs.failWhen(() => ({ code: 'UNAVAILABLE', status: 503 }))
    expect(await check()).toMatchObject({ integration: { check: { status: 'unavailable' } } })
    mocks.refs.failWhen(null)
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'c3', 'c4'])
    expect(await check()).toMatchObject({ integration: { check: { status: 'ok' } }, impediment: null })
    mocks.refs.denyAccess()
    expect(await check()).toMatchObject({ integration: { check: { status: 'no_access' } } })
  })
})

describe('API', () => {
  const params = { params: Promise.resolve({ id: '', projectId: '' }) }
  const request = (method: string, body?: unknown) => new NextRequest('http://localhost/api/epics/x/integrations/y', { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  const context = () => ({ ...params, params: Promise.resolve({ id: epicId, projectId }) })

  it('lista, pré-visualiza e configura; nome perigoso é recusado antes de chegar ao serviço', async () => {
    expect((await listRoute(request('GET'), context())).status).toBe(200)
    const preview = await actionRoute(request('POST', { action: 'preview', choice: { mode: 'create', branch: BRANCH }, current: null }), context())
    expect((await preview.json()).data).toMatchObject({ blockers: [] })
    expect((await configureRoute(request('PUT', { choice: { mode: 'create', branch: 'x;rm -rf /' }, current: null }), context())).status).toBe(400)
    expect((await configureRoute(request('PUT', { choice: { mode: 'create', branch: BRANCH }, current: null }), context())).status).toBe(200)
    expect(live()!.branch).toBe(BRANCH)
    const branches = await actionRoute(request('POST', { action: 'branches' }), context())
    expect((await branches.json()).data.branches).toHaveLength(2)
    expect((await actionRoute(request('POST', { action: 'check' }), context())).status).toBe(200)
  })

  it('repositório de fora do épico responde 404', async () => {
    const other = await scene.project('outro', 'o/outro')
    const response = await actionRoute(request('POST', { action: 'preview', choice: { mode: 'inherit' }, current: null }), { params: Promise.resolve({ id: epicId, projectId: other }) })
    expect(response.status).toBe(404)
  })
})
