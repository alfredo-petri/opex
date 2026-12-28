import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Critérios de aceite da OPE-289 de ponta a ponta: rota das mesas, dependências, falhas e recuperação. */

const mocks = vi.hoisted(() => ({
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  pending: [] as Promise<unknown>[],
  audit: vi.fn(),
  publish: vi.fn(),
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
vi.mock('@/features/agentic/server/queue', () => ({ notifyTasksColumnChanged: mocks.queue }))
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

import { Epic, EpicLock, TaskDelivery, TaskDependency } from '@/lib/db/models/Epic'
import { EpicDispatch } from '@/lib/db/models/EpicExecution'
import '@/features/epics/server/execution/reconcile'
import { recordWorkbenchMerge, refreshDeliveries } from '@/features/epics/server/deliveries'
import { holdsFor } from '@/features/epics/server/execution/dispatches'
import { blocksFor } from '@/features/epics/server/gate'
import { assertWorkbenchRoute, prepareRoute, recheckFailedRoutes, RECHECK_MS } from '@/features/epics/server/integration/route'
import { configureIntegration } from '@/features/epics/server/integration/service'
import { integrationScene, mergeOf } from '../../helpers/epic-integration'

const epicModels = [Epic, EpicDispatch, EpicLock, TaskDelivery, TaskDependency] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)

let app = ''
let api = ''
let epicId = ''
let a = ''
let b = ''
let c = ''

const depend = (taskId: string, blocker: string) => (TaskDependency as unknown as MemoryModel).create({ taskId, blockerKey: `task:${blocker}`, exception: null, parked: null, createdAt: new Date() })
const blocked = async (taskId: string) => ((await blocksFor([taskId])).get(taskId) ?? []).length > 0
const isolate = (projectId: string, branch: string) => configureIntegration(epicId, projectId, { choice: { mode: 'create', branch }, current: null, confirmations: [] }, 'local')
const open = async (taskId: string) => (await prepareRoute(taskId)).confirm()

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.pending.length = 0
  for (const model of [...Object.values(mocks.models), ...epicModels]) model.docs.length = 0
  mocks.refs.reset()
  app = await scene.project('app', 'o/app')
  api = await scene.project('api', 'o/api', { baseBranch: 'develop', prTargetBranch: 'develop' })
  mocks.refs.set('o/api', 'develop', ['api-m1', 'api-d1'])
  epicId = await scene.epic('OPE-1', app)
  a = await scene.task('OPE-2', app, { epicId })
  b = await scene.task('OPE-3', app, { epicId })
  c = await scene.task('OPE-4', api, { epicId })
})

describe('do primeiro merge à versão final', () => {
  it('A entra na integração, B parte dela, e a tarefa de fora só libera no destino final', async () => {
    const outside = await scene.task('OPE-9', app)
    await depend(b, a)
    await depend(outside, a)
    await isolate(app, 'epic/x')
    expect(await blocked(b)).toBe(true)

    const routeA = await open(a)
    expect(routeA).toMatchObject({ mode: 'isolated', base: 'epic/x', target: 'epic/x', finalTarget: 'main' })
    mocks.refs.commit('o/app', 'epic/x', 'entrega-a')
    await recordWorkbenchMerge(a, mergeOf('o/app', 7, 'epic/x', 'entrega-a'), routeA)
    expect([await blocked(b), await blocked(outside)]).toEqual([false, true])

    expect(await open(b)).toMatchObject({ base: 'epic/x', target: 'epic/x' })
    // A base conferida já tem o código da A.
    expect(scene.epicDoc(epicId).integrationChecks![scene.epicDoc(epicId).integrations![0]!.id]).toMatchObject({ status: 'ok', headSha: 'entrega-a' })

    mocks.refs.commit('o/app', 'main', 'entrega-a')
    await refreshDeliveries([`task:${a}`])
    expect(await blocked(outside)).toBe(false)
  })

  it('cada repositório tem a própria rota, e a dependência vale entre eles', async () => {
    await depend(c, a)
    await isolate(app, 'epic/x')
    expect(await open(a)).toMatchObject({ mode: 'isolated', repo: 'o/app', base: 'epic/x' })
    // Este herda da central, sem consultar o GitHub.
    mocks.refs.calls.length = 0
    const pending = await prepareRoute(c)
    expect(pending.route).toMatchObject({ mode: 'inherited', repo: 'o/api', base: 'develop', target: 'develop' })
    expect(mocks.refs.calls).toHaveLength(0)
    expect(await blocked(c)).toBe(true)
    mocks.refs.commit('o/app', 'epic/x', 'entrega-a')
    await recordWorkbenchMerge(a, mergeOf('o/app', 7, 'epic/x', 'entrega-a'))
    expect(await blocked(c)).toBe(false)
    await expect(pending.confirm()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    expect(await open(c)).toMatchObject({ mode: 'inherited', repo: 'o/api', base: 'develop', target: 'develop' })
  })

  it('tarefa avulsa e plugin não têm rota', async () => {
    await isolate(app, 'epic/x')
    expect(await open(await scene.task('OPE-9', app))).toBeNull()
    expect(await open(await scene.task('OPE-10', app, { epicId, taskType: 'plugin' }))).toBeNull()
  })
})

describe('branch com problema', () => {
  beforeEach(async () => {
    await isolate(app, 'epic/x')
  })

  it('a mesa não abre em outra branch; o card fica retido e os do outro repositório seguem', async () => {
    mocks.refs.remove('o/app', 'epic/x')
    await expect(open(a)).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE', message: expect.stringContaining('não existe mais') })
    const holds = await holdsFor([a, b, c])
    expect([holds.get(a), holds.get(b), holds.get(c)]).toEqual(['route_unavailable', 'route_unavailable', undefined])
  })

  it('restaurada a branch, a fila volta sozinha depois do intervalo', async () => {
    mocks.refs.remove('o/app', 'epic/x')
    await open(a).catch(() => null)
    mocks.refs.set('o/app', 'epic/x', ['app-m1', 'app-m2'])
    expect(await recheckFailedRoutes()).toBe(0)
    expect(await recheckFailedRoutes(null, Date.now() + RECHECK_MS + 1)).toBe(1)
    expect((await holdsFor([a])).size).toBe(0)
  })

  it('com a mesa aberta, o próximo turno não começa enquanto a branch não voltar', async () => {
    const route = await open(a)
    const doc = await mocks.models.workbench!.create({ taskId: a, stage: 'implementing', gitRoute: route })
    await assertWorkbenchRoute(doc as never, { implementing: true })
    expect(mocks.models.workbench!.docs[0]).toMatchObject({ gitRoute: { baseSha: 'app-m2' } })
    mocks.refs.remove('o/app', 'epic/x')
    await expect(assertWorkbenchRoute(doc as never)).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    mocks.refs.set('o/app', 'epic/x', ['app-m1', 'reescrita'])
    await expect(assertWorkbenchRoute(doc as never)).rejects.toThrow(/reescrito/)
    mocks.refs.set('o/app', 'epic/x', ['app-m1', 'app-m2', 'c3'])
    await expect(assertWorkbenchRoute(doc as never)).resolves.toBeUndefined()
  })

  it('a central que passou a usar a branch do épico, ou o projeto que mudou de repositório, impede a abertura', async () => {
    mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'epic/x', prTargetBranch: 'main' } }
    await expect(open(a)).rejects.toThrow(/base ou destino/)
    mocks.models.central!.docs[0]!.config = { git: {} }
    mocks.models.project!.docs[0]!.repo = 'o/outro'
    await expect(open(a)).rejects.toThrow(/mudou de o\/app para o\/outro/)
  })
})

describe('mudanças no meio do caminho', () => {
  it('configuração trocada entre a conferência e a gravação: a mesa não abre com a rota velha', async () => {
    const herdada = await prepareRoute(a)
    await isolate(app, 'epic/x')
    await expect(herdada.confirm()).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
    expect(await open(a)).toMatchObject({ mode: 'isolated' })
  })

  it('épico em andamento: a mesa aberta mantém o destino dela e só as novas usam a branch', async () => {
    const before = await open(a)
    await mocks.models.workbench!.create({ taskId: a, taskCode: 'OPE-2', stage: 'implementing', gitRoute: before })
    await isolate(app, 'epic/x')
    expect(mocks.models.workbench!.docs[0]).toMatchObject({ gitRoute: { mode: 'inherited', base: 'main', target: 'main' } })
    expect(await open(b)).toMatchObject({ mode: 'isolated', base: 'epic/x' })
  })
})
