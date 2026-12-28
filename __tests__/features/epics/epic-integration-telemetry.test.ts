import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Telemetria da branch de integração (OPE-289): um resultado por tentativa, nomes fixos e nada do usuário. */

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
// Dublê direto: o do setup usa `importOriginal`, e dois `import()` simultâneos dele travam o Vitest.
vi.mock('@/features/epics/server/execution/reconcile', () => ({ reconcileEpicExecution: vi.fn(async () => undefined), reconcileTaskEpic: vi.fn(async () => undefined), reconcileEpics: vi.fn(async () => undefined), reconcileEpicsLater: vi.fn() }))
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
import { telemetry } from '@/lib/telemetry/server'
import { recordWorkbenchMerge, refreshDeliveries } from '@/features/epics/server/deliveries'
import { prepareRoute } from '@/features/epics/server/integration/route'
import { configureIntegration } from '@/features/epics/server/integration/service'
import { integrationScene, mergeOf } from '../../helpers/epic-integration'

const epicModels = [Epic, EpicLock, TaskDelivery, TaskDependency] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
const REPO = 'cliente-secreto/app'
const BRANCH = 'epic/nome-secreto'

let projectId = ''
let epicId = ''
let a = ''
let b = ''

const create = () => configureIntegration(epicId, projectId, { choice: { mode: 'create', branch: BRANCH }, current: null, confirmations: [] }, 'local')
interface Rollup { name?: string; operation?: string; outcome: string; errorType?: string; count: number }
const nameOf = (item: Rollup) => String(item.name ?? item.operation)
const own = () => (telemetry.drain().rollups as unknown as Rollup[]).filter((item) => /^epics\.(integration|route)\./.test(nameOf(item)))
/** `operação → resultado → vezes`, só das operações novas. */
const counts = () => {
  const { rollups } = telemetry.drain()
  const own = rollups.filter((item) => /^epics\.(integration|route)\./.test(String((item as { name?: string; operation?: string }).name ?? (item as { operation?: string }).operation)))
  const result: Record<string, number> = {}
  for (const item of own as unknown as { name?: string; operation?: string; outcome: string; count: number }[]) {
    const key = `${item.name ?? item.operation}:${item.outcome}`
    result[key] = (result[key] ?? 0) + item.count
  }
  return { result, raw: JSON.stringify(rollups) }
}

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.pending.length = 0
  for (const model of [...Object.values(mocks.models), ...epicModels]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  epicId = await scene.epic('OPE-1', projectId)
  a = await scene.task('OPE-2', projectId, { epicId })
  b = await scene.task('OPE-3', projectId, { epicId })
  telemetry.configure({ enabled: true, sampleRate: 1 })
  telemetry.drain()
})

describe('telemetria da branch de integração', () => {
  it('conta cada tentativa uma vez, com sucesso ou erro, sem nomes nem ids', async () => {
    mocks.refs.set(REPO, BRANCH, ['app-m1'])
    await create().catch(() => null)
    mocks.refs.remove(REPO, BRANCH)
    await create()
    await prepareRoute(a)
    mocks.refs.remove(REPO, BRANCH)
    await prepareRoute(b).catch(() => null)
    const { result, raw } = counts()
    expect(result).toEqual({ 'epics.integration.configure:error': 1, 'epics.integration.configure:ok': 1, 'epics.route.resolve:ok': 1, 'epics.route.resolve:error': 1 })
    for (const secret of ['secreto', 'OPE-', epicId, projectId, a]) expect(raw).not.toContain(secret)
  })

  it('a primeira entrega na branch conta uma vez só, inclusive com merges ao mesmo tempo', async () => {
    await create()
    // A configuração já confere as entregas do épico em segundo plano.
    await scene.settle()
    telemetry.drain()
    mocks.refs.commit(REPO, BRANCH, 'x1', 'x2')
    await Promise.all([recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'x1')), recordWorkbenchMerge(b, mergeOf(REPO, 8, BRANCH, 'x2'))])
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'x1'))
    await refreshDeliveries([`task:${a}`, `task:${b}`])
    expect(counts().result).toEqual({ 'epics.integration.first_merge:ok': 1, 'epics.integration.confirm:cancelled': 2 })
  })

  it('cada conferência tem o próprio resultado: GitHub fora do ar é diferente de branch ausente', async () => {
    await create()
    await scene.settle()
    mocks.refs.commit(REPO, BRANCH, 'x1', 'x2')
    mocks.refs.commit(REPO, 'main', 'x1')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'x1'))
    await recordWorkbenchMerge(b, mergeOf(REPO, 8, BRANCH, 'x2'))
    const confirm = async () => {
      telemetry.drain()
      await refreshDeliveries([`task:${a}`, `task:${b}`])
      return own().filter((item) => nameOf(item) === 'epics.integration.confirm').map(({ outcome, errorType, count }) => ({ outcome, errorType, count }))
    }
    expect(await confirm()).toEqual(expect.arrayContaining([expect.objectContaining({ outcome: 'ok', count: 1 }), expect.objectContaining({ outcome: 'cancelled', count: 1 })]))
    mocks.refs.failWhen(() => ({ code: 'UNAVAILABLE', status: 503 }))
    const offline = await confirm()
    mocks.refs.failWhen(null)
    mocks.refs.remove(REPO, BRANCH)
    const missing = await confirm()
    mocks.refs.denyAccess()
    const denied = await confirm()
    expect(denied[0]?.outcome).toBe('error')
    expect(denied[0]?.errorType).not.toBe(missing[0]?.errorType)
    expect([...offline, ...missing].every((item) => item.outcome === 'error')).toBe(true)
    expect(offline[0]!.errorType).toBeTruthy()
    expect(missing[0]!.errorType).not.toBe(offline[0]!.errorType)
  })

  it('merge em outra branch não conta como primeira entrega', async () => {
    await create()
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, 'main', 'x1'))
    expect(counts().result['epics.integration.first_merge:ok']).toBeUndefined()
  })

  it('com a coleta desligada, tudo funciona igual', async () => {
    telemetry.configure({ enabled: false, sampleRate: 1 })
    await create()
    expect((await prepareRoute(a)).route).toMatchObject({ mode: 'isolated' })
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'x1'))
    expect(scene.epicDoc(epicId).integrationMerges).toHaveLength(1)
    expect(telemetry.drain().rollups).toEqual([])
  })
})
