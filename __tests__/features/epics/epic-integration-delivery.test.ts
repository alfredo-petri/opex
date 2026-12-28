import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Entregas com branch de integração (OPE-289): o que libera as outras filhas do épico e o que libera quem está fora. */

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
import '@/features/epics/server/execution/reconcile'
import { recordWorkbenchMerge, refreshDeliveries } from '@/features/epics/server/deliveries'
import { assertTaskStartable, dependencyStatesFor } from '@/features/epics/server/gate'
import { prepareRoute } from '@/features/epics/server/integration/route'
import { refreshEvidence } from '@/features/epics/server/integration/evidence'
import { confirmBlockers } from '@/features/epics/server/deliveries'
import * as github from '@/features/epics/server/integration/github'
import { routeIdentity } from '@/features/agentic/git-route'
import { integrationOf, integrationScene, mergeOf } from '../../helpers/epic-integration'

const epicModels = [Epic, EpicLock, TaskDelivery, TaskDependency] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
const REPO = 'o/app'
const BRANCH = 'epic/x'

let projectId = ''
let epicId = ''
let a = ''
let b = ''
let outside = ''

const depend = (taskId: string, blocker: string) => (TaskDependency as unknown as MemoryModel).create({ taskId, blockerKey: `task:${blocker}`, exception: null, parked: null, createdAt: new Date() })
const deliveryOf = (taskId: string) => (TaskDelivery as unknown as MemoryModel).docs.find((doc) => doc.key === `task:${taskId}`) as unknown as { prs: { baseRef: string }[]; evidence: { routes: unknown[]; contained: { branch: string; via: string; pr: unknown }[]; error: string | null } | null }
/** `inside`: outra filha do mesmo épico; `outside`: tarefa fora dele. */
const satisfied = async () => {
  const states = await dependencyStatesFor([b, outside])
  return { inside: states.get(b)![0]!, outside: states.get(outside)![0]! }
}
const integrate = (fields = {}) => {
  scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH, fields)]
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
  outside = await scene.task('OPE-9', projectId)
  await depend(b, a)
  await depend(outside, a)
  mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2'])
})

describe('merge na branch do épico', () => {
  beforeEach(async () => {
    integrate()
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
  })

  it('libera a filha do mesmo épico e mantém a tarefa de fora esperando, com o motivo', async () => {
    const states = await satisfied()
    expect(states.inside).toMatchObject({ satisfied: true, via: 'delivery', pr: { number: 7 } })
    expect(states.outside).toMatchObject({ satisfied: false, reason: 'integrated_only' })
    expect(mocks.queue).toHaveBeenCalledWith(expect.arrayContaining([b]))
  })

  it('merge commit no destino final: o commit original aparece no histórico', async () => {
    mocks.refs.commit(REPO, 'main', 'entrega')
    mocks.queue.mockClear()
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).outside).toMatchObject({ satisfied: true, pr: { number: 7 } })
    expect(deliveryOf(a).evidence!.contained).toEqual([expect.objectContaining({ branch: 'main', via: 'ancestor' })])
    expect(mocks.queue).toHaveBeenCalledWith(expect.arrayContaining([outside]))
  })

  it('squash da integração: a prova é o PR consolidado, mesmo com a branch já apagada', async () => {
    mocks.refs.squash(REPO, 30, BRANCH, 'main')
    mocks.refs.remove(REPO, BRANCH)
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).outside.satisfied).toBe(true)
    expect(deliveryOf(a).evidence!.contained).toEqual([expect.objectContaining({ branch: 'main', via: 'consolidated', pr: expect.objectContaining({ number: 30 }) })])
  })

  it.each([true, false])('mudança de projeto preserva o destino da central original (issue original: %s)', async (linked) => {
    const route = (await prepareRoute(a)).route
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), route)
    await mocks.models.workbench!.create({ taskId: a, gitRoute: route })
    const other = await scene.project('outro', 'o/outro', { prTargetBranch: 'release' })
    if (linked) await mocks.models.link!.create({ taskId: a, repo: REPO, number: 12, issueState: 'open' })
    await mocks.models.task!.updateOne({ _id: a }, { $set: { epicId: null, projectId: other } })
    mocks.refs.set('o/outro', 'release', ['outro-m1'])
    mocks.refs.set(REPO, 'release', ['app-m1'])
    mocks.refs.squash(REPO, 30, BRANCH, 'release')
    await refreshDeliveries([`task:${a}`])
    expect(deliveryOf(a).evidence!.contained).toEqual([])
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.squash(REPO, 31, BRANCH, 'main')
    await refreshDeliveries([`task:${a}`])
    expect(deliveryOf(a).evidence!.contained).toMatchObject([{ repo: REPO, branch: 'main', pr: { number: 31 } }])
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
  })

  it('reconferir o repositório original preserva o merge de mesmo número no novo projeto', async () => {
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), (await prepareRoute(a)).route)
    const other = await scene.project('outro', 'o/outro', { prTargetBranch: 'release' })
    await mocks.models.task!.updateOne({ _id: a }, { $set: { epicId: null, projectId: other } })
    await recordWorkbenchMerge(a, mergeOf('o/outro', 7, 'release', 'novo'))
    await refreshDeliveries([`task:${a}`])
    expect(deliveryOf(a).prs).toMatchObject([
      { repo: REPO, number: 7, mergeSha: 'entrega' },
      { repo: 'o/outro', number: 7, mergeSha: 'novo', state: 'merged' },
    ])
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
  })

  it('excluir a mesa após desvincular mantém o bloqueio até a incorporação final', async () => {
    const route = (await prepareRoute(a)).route
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), route)
    await mocks.models.workbench!.create({ taskId: a, gitRoute: route, stage: 'done' })
    await mocks.models.task!.updateOne({ _id: a }, { $set: { epicId: null } })
    await mocks.models.workbench!.deleteOne({ taskId: a })
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.squash(REPO, 32, BRANCH, 'main')
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
  })

  it('desvinculada, exige a incorporação no novo destino sem apagar a prova anterior', async () => {
    const route = (await prepareRoute(a)).route
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), route)
    await mocks.models.workbench!.create({ taskId: a, gitRoute: route })
    await mocks.models.task!.updateOne({ _id: a }, { $set: { epicId: null } })
    mocks.refs.squash(REPO, 30, BRANCH, 'main')
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
    mocks.refs.set(REPO, 'release', ['app-m1'])
    await mocks.models.central!.updateOne({ projectId }, { $set: { 'config.git.prTargetBranch': 'release' } })
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.squash(REPO, 31, BRANCH, 'release')
    mocks.refs.remove(REPO, BRANCH)
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
    expect(deliveryOf(a).evidence!.contained).toMatchObject([
      { branch: 'main', via: 'consolidated', pr: { number: 30 } },
      { branch: 'release', via: 'consolidated', pr: { number: 31 } },
    ])
  })

  it('desvinculada, a bloqueadora ainda libera a avulsa pelo PR consolidado da rota histórica', async () => {
    const route = (await prepareRoute(a)).route
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), route)
    await mocks.models.workbench!.create({ taskId: a, gitRoute: route })
    await mocks.models.task!.updateOne({ _id: a }, { $set: { epicId: null } })
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.squash(REPO, 30, BRANCH, 'main')
    mocks.refs.remove(REPO, BRANCH)
    await refreshDeliveries([`task:${a}`])
    expect(deliveryOf(a).evidence!.contained).toContainEqual(expect.objectContaining({ branch: 'main', via: 'consolidated', pr: expect.objectContaining({ number: 30 }) }))
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
  })

  it('PR consolidado feito antes da entrega não a comprova', async () => {
    mocks.refs.squash(REPO, 30, BRANCH, 'main')
    mocks.refs.commit(REPO, BRANCH, 'depois')
    const c = await scene.task('OPE-4', projectId, { epicId })
    await recordWorkbenchMerge(c, mergeOf(REPO, 8, BRANCH, 'depois'))
    await refreshDeliveries([`task:${c}`])
    expect(deliveryOf(c).evidence?.contained ?? []).toEqual([])
  })

  it('sem resposta do GitHub, nada é comprovado e o motivo fica gravado; depois se recupera', async () => {
    mocks.refs.commit(REPO, 'main', 'entrega')
    mocks.refs.failWhen((path) => (path.includes('/git/ref/') ? { code: 'UNAVAILABLE', status: 503 } : null))
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).outside.satisfied).toBe(false)
    expect(deliveryOf(a).evidence!.error).toBeTruthy()
    mocks.refs.failWhen(null)
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).outside.satisfied).toBe(true)
    expect(deliveryOf(a).evidence!.error).toBeNull()
  })

  it('branch parada não é comparada de novo', async () => {
    await refreshDeliveries([`task:${a}`])
    mocks.refs.calls.length = 0
    await refreshDeliveries([`task:${a}`])
    expect(mocks.refs.calls.filter((call) => call.path.includes('/compare/'))).toHaveLength(0)
  })
})

describe('tarefa avulsa', () => {
  it('espera a entrega que ainda está só na branch do épico e é liberada na chegada ao destino final', async () => {
    integrate()
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ status: 409, code: 'TASK_BLOCKED' })
    mocks.refs.commit(REPO, 'main', 'entrega')
    await refreshDeliveries([`task:${a}`])
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
  })

  it('rota isolada exige prova final antes do registro do merge; a exceção continua valendo', async () => {
    integrate()
    await mocks.models.workbench!.create({ taskId: a, gitRoute: { mode: 'isolated' }, pr: { state: 'open' } })
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    await mocks.models.task!.updateOne({ _id: a }, { $set: { epicId: null } })
    await expect(assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    await TaskDependency.updateOne({ taskId: outside }, { $set: { exception: { reason: 'liberar', by: 'local', at: new Date() } } })
    expect((await satisfied()).outside).toMatchObject({ satisfied: true, via: 'exception' })
  })

  it('mesa herdada antes da configuração mantém a dependência informativa', async () => {
    integrate()
    await mocks.models.workbench!.create({ taskId: a, gitRoute: { mode: 'inherited' } })
    expect((await satisfied()).outside).toMatchObject({ satisfied: false, enforced: false })
    await expect(assertTaskStartable(outside)).resolves.toBeUndefined()
  })
})

describe('branch que voltou a um ponto anterior', () => {
  it('duas centrais podem confirmar em paralelo a mesma ponta, mas outra ponta exige nova conferência', async () => {
    integrate()
    const other = await scene.project('outro', 'o/outro')
    const c = await scene.task('OPE-10', other, { epicId })
    await depend(c, a)
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    const [first, second] = await Promise.all([confirmBlockers(b), confirmBlockers(c)])
    await expect(first!()).resolves.toBeUndefined()
    await expect(second!()).resolves.toBeUndefined()
    mocks.refs.commit(REPO, BRANCH, 'outra-ponta')
    await refreshEvidence([`task:${a}`])
    await expect(first!()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    const latest = await confirmBlockers(b)
    mocks.refs.set(REPO, BRANCH, ['app-m1'])
    await refreshEvidence([`task:${a}`])
    await expect(latest!()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
  })

  it('recusa a rota antiga exibida antes da troca', async () => {
    const expected = routeIdentity((await prepareRoute(a)).route)
    integrate()
    await expect(prepareRoute(a, expected)).rejects.toMatchObject({ code: 'EPIC_INTEGRATION_CHANGED' })
  })

  it('comparação antiga termina depois do recuo e não libera a abertura em outro repositório', async () => {
    integrate()
    const other = await scene.project('outro', 'o/outro')
    const c = await scene.task('OPE-10', other, { epicId })
    await depend(c, a)
    mocks.refs.commit(REPO, BRANCH, 'entrega', 'ponta')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    const compare = github.containsCommit
    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const spy = vi.spyOn(github, 'containsCommit').mockImplementationOnce(async (...args) => {
      await waiting
      return compare(...args)
    })
    try {
      const old = refreshEvidence([`task:${a}`])
      await vi.waitFor(() => expect(spy).toHaveBeenCalledWith(REPO, 'entrega', 'ponta'))
      mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2'])
      const confirm = await confirmBlockers(c)
      release()
      await old
      await expect(assertTaskStartable(c)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
      mocks.refs.commit(REPO, BRANCH, 'entrega')
      await refreshEvidence([`task:${a}`])
      await expect(confirm!()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    } finally {
      release()
      spy.mockRestore()
    }
  })

  it('404 do repositório preserva a presença e impede nova abertura', async () => {
    integrate()
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    await refreshEvidence([`task:${a}`])
    const prior = await confirmBlockers(b)
    mocks.refs.denyAccess()
    await expect(confirmBlockers(b)).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    await expect(prior!()).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    expect((await satisfied()).inside.satisfied).toBe(true)
  })
  it('o merge antigo deixa de liberar as dependentes, e volta a liberar com a branch corrigida', async () => {
    integrate()
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).inside.satisfied).toBe(true)
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2'])
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).inside).toMatchObject({ satisfied: false, reason: 'not_in_integration' })
    await expect(assertTaskStartable(b)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).inside.satisfied).toBe(true)
  })

  it('sem resposta do GitHub, a prova que já valia não se perde', async () => {
    integrate()
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    mocks.refs.failWhen(() => ({ code: 'UNAVAILABLE', status: 503 }))
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).inside.satisfied).toBe(true)
  })
})

describe('gravações ao mesmo tempo', () => {
  it('o merge gravado pela mesa durante a conferência não apaga a chegada ao destino, nem o contrário', async () => {
    integrate()
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    mocks.refs.commit(REPO, 'main', 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'))
    const route = { mode: 'isolated' as const, epicId, integrationId: `int-${BRANCH}`, repo: REPO, base: BRANCH, target: BRANCH, finalTarget: 'main', baseSha: null, at: new Date() }
    // A mesa lê a entrega, a conferência grava a chegada, e só então a mesa grava.
    const model = TaskDelivery as unknown as MemoryModel
    const { updateOne } = model
    let raced = false
    model.updateOne = async (filter, update, options) => {
      if (!raced) {
        raced = true
        await refreshDeliveries([`task:${a}`])
      }
      return updateOne(filter, update, options)
    }
    try {
      await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), route)
    } finally {
      model.updateOne = updateOne
    }
    expect(deliveryOf(a).evidence).toMatchObject({ routes: [{ pr: 7 }], contained: [{ branch: 'main', via: 'ancestor' }] })
    expect((await satisfied()).outside.satisfied).toBe(true)
  })
})

describe('merge em outro lugar', () => {
  it('PR mergeado na branch errada não libera ninguém', async () => {
    integrate()
    mocks.refs.set(REPO, 'develop', ['app-m1', 'perdido'])
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, 'develop', 'perdido'))
    await refreshDeliveries([`task:${a}`])
    const states = await satisfied()
    expect([states.inside.satisfied, states.outside.satisfied]).toEqual([false, false])
  })

  it('entrega em main antes da configuração: a filha espera até o commit chegar à branch do épico', async () => {
    mocks.refs.commit(REPO, 'main', 'antiga')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, 'main', 'antiga'))
    expect((await satisfied()).inside.satisfied).toBe(true)
    integrate()
    await refreshDeliveries([`task:${a}`])
    expect(await satisfied()).toMatchObject({ inside: { satisfied: false, reason: 'not_in_integration' }, outside: { satisfied: true } })
    mocks.refs.commit(REPO, BRANCH, 'antiga')
    await refreshDeliveries([`task:${a}`])
    expect((await satisfied()).inside.satisfied).toBe(true)
  })
})

describe('histórico', () => {
  it('a rota da mesa fica na entrega e não muda com a configuração do épico', async () => {
    integrate()
    const route = { mode: 'isolated' as const, epicId, integrationId: `int-${BRANCH}`, repo: REPO, base: BRANCH, target: BRANCH, finalTarget: 'main', baseSha: 'app-m2', at: new Date() }
    mocks.refs.commit(REPO, BRANCH, 'entrega')
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), route)
    scene.epicDoc(epicId).integrations = []
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'entrega'), { ...route, base: 'main', target: 'main' })
    expect(deliveryOf(a).evidence!.routes).toEqual([expect.objectContaining({ pr: 7, base: BRANCH, target: BRANCH, finalTarget: 'main' })])
  })

  it('sem integração, nada é consultado nem gravado além do PR', async () => {
    await recordWorkbenchMerge(a, mergeOf(REPO, 7, 'main', 'x'))
    await refreshDeliveries([`task:${a}`])
    expect(deliveryOf(a).evidence ?? null).toBeNull()
    expect(mocks.refs.calls).toHaveLength(0)
    expect(await satisfied()).toMatchObject({ inside: { satisfied: true }, outside: { satisfied: true } })
  })
})
