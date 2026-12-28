import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Telemetria da entrega final (OPE-291): uma vez por operação, sem nomes nem ids, e nunca no caminho da entrega. */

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
import { EpicPromotion, type IEpicPromotion } from '@/lib/db/models/EpicPromotion'
import { recordWorkbenchMerge } from '@/features/epics/server/deliveries'
import { getEpicPromotions } from '@/features/epics/server/promotion/view'
import { openPromotion } from '@/features/epics/server/promotion/open'
import { approvePromotion, mergePromotion } from '@/features/epics/server/promotion/merge'
import { checkPromotion, watchPromotions } from '@/features/epics/server/promotion/watch'
import { integrationOf, integrationScene, mergeOf } from '../../helpers/epic-integration'
import { checkRun, confirmedOpen } from '../../helpers/epic-promotion'

import { telemetry } from '@/lib/telemetry/server'
import { cleanupPromotion } from '@/features/epics/server/promotion/cleanup'

const epicModels = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicPromotion] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
const REPO = 'o/app'
const BRANCH = 'epic/x'

let projectId = ''
let epicId = ''
let a = ''
let b = ''

const saved = () => (EpicPromotion as unknown as MemoryModel).docs as unknown as IEpicPromotion[]
const repoOf = async (id = projectId) => (await getEpicPromotions(epicId)).repos.find((item) => item.projectId === id)!
/** Confere, lê a tela e abre com o que ela mostrou. */
const open = async (id = projectId) => {
  await checkPromotion(epicId, id)
  await openPromotion(epicId, id, confirmedOpen(await repoOf(id)), 'dono')
}
const approve = async (id = projectId) => {
  const { pull, target, children } = await repoOf(id)
  await approvePromotion(epicId, id, { prNumber: pull!.number, headSha: pull!.headSha, target, children: children.filter((item) => item.situation === 'included').map((item) => item.taskId) }, 'dono')
}
/** O que o diálogo mostrou no momento em que abriu. */
const shown = async (id = projectId) => {
  const { pull, target } = await repoOf(id)
  return { prNumber: pull!.number, headSha: pull!.headSha, target, baseSha: pull!.baseSha, accepted: [] as ('no_checks' | 'optional_checks')[] }
}
const merge = async (id = projectId) => mergePromotion(epicId, id, await shown(id), 'dono')
const green = (repo = REPO, conclusion: string | null = 'SUCCESS') => mocks.refs.checks(repo, mocks.refs.head(repo, BRANCH)!, [checkRun('Vitest', conclusion)])
const integrate = async (taskId: string, number: number, sha: string, repo = REPO) => {
  mocks.refs.commit(repo, BRANCH, sha)
  await recordWorkbenchMerge(taskId, mergeOf(repo, number, BRANCH, sha))
}

beforeEach(async () => {
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.pending.length = 0
  for (const model of [...Object.values(mocks.models), ...epicModels]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  epicId = await scene.epic('OPE-1', projectId)
  a = await scene.task('OPE-2', projectId, { epicId, columnId: 'done' })
  b = await scene.task('OPE-3', projectId, { epicId, columnId: 'done' })
  scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH)]
  mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2'])
  await integrate(a, 7, 'a1')
  await integrate(b, 8, 'b1')
  green()
  telemetry.configure({ enabled: true, sampleRate: 1 })
  telemetry.drain()
})

/** `operação:resultado → vezes`, só da entrega final. */
const operations = () => {
  const result: Record<string, number> = {}
  for (const item of telemetry.drain().rollups as unknown as { name?: string; operation?: string; outcome: string; count: number }[]) {
    const name = String(item.name ?? item.operation)
    if (!name.startsWith('epics.promotion.')) continue
    result[`${name.slice('epics.promotion.'.length)}:${item.outcome}`] = (result[`${name.slice('epics.promotion.'.length)}:${item.outcome}`] ?? 0) + item.count
  }
  return result
}
const lines = () => telemetry.render().split('\n').filter((line) => line.startsWith('opex_epic_promotion_'))
/** Valor do contador agora; ele é do processo, então os testes comparam a diferença. */
const value = (metric: string, ...labels: string[]) => Number(lines().find((line) => line.startsWith(metric) && labels.every((label) => line.includes(label)))?.split(' ').at(-1) ?? 0)
const epics = (name: string) => value('opex_epic_promotion_epics_total', `milestone="${name}"`)
const step = (name: string) => value('opex_epic_promotion_steps_total', `step="${name}"`)

describe('telemetria da entrega final', () => {
  it('cada etapa conta uma vez, mesmo com varreduras repetidas', async () => {
    const names = ['developed', 'opened', 'approved', 'merged', 'delivered', 'cleaned'] as const
    const before = names.map(step)
    await open()
    await watchPromotions()
    await approve()
    await approve()
    await merge()
    await watchPromotions()
    await watchPromotions()
    expect(names.map((name, index) => step(name) - before[index]!)).toEqual([1, 1, 1, 1, 1, 0])
  })

  it('o épico inteiro conta uma vez, só com todos os repositórios comprovados', async () => {
    const other = await scene.project('site', 'o/site')
    const c = await scene.task('OPE-4', other, { epicId, columnId: 'done' })
    scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH), integrationOf(other, 'o/site', BRANCH, { id: 'int-site' })]
    mocks.refs.set('o/site', BRANCH, ['site-m1', 'site-m2'])
    const before = { developed: epics('developed'), delivered: epics('delivered'), repos: step('delivered') }
    const delta = () => ({ developed: epics('developed') - before.developed, delivered: epics('delivered') - before.delivered, repos: step('delivered') - before.repos })
    await open()
    expect(delta()).toEqual({ developed: 0, delivered: 0, repos: 0 })
    await integrate(c, 3, 's1', 'o/site')
    green('o/site')
    await approve()
    await merge()
    // O outro repositório ainda não foi comparado: nada comprova que a tarefa dele está na branch.
    expect(delta()).toEqual({ developed: 0, delivered: 0, repos: 1 })
    await open(other)
    await watchPromotions()
    expect(delta()).toEqual({ developed: 1, delivered: 0, repos: 1 })
    await approve(other)
    await merge(other)
    await watchPromotions()
    await watchPromotions()
    expect(delta()).toEqual({ developed: 1, delivered: 1, repos: 2 })
  })

  it('branch reescrita sem uma tarefa não conta como desenvolvido, mesmo com a prova antiga da integração', async () => {
    const before = epics('developed')
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'a1', 'x1'])
    await checkPromotion(epicId, projectId)
    await watchPromotions()
    expect((await repoOf()).children.find((item) => item.taskId === b)).toMatchObject({ situation: 'pending' })
    expect(epics('developed') - before).toBe(0)
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'a1', 'b1'])
    await checkPromotion(epicId, projectId)
    await watchPromotions()
    expect(epics('developed') - before).toBe(1)
  })

  it('sem conseguir comparar, o épico ainda não conta', async () => {
    const before = epics('developed')
    mocks.refs.failWhen((path) => (path.includes('/compare/') ? { code: 'UNAVAILABLE', status: 503 } : null))
    await checkPromotion(epicId, projectId).catch(() => null)
    await watchPromotions()
    expect(epics('developed') - before).toBe(0)
  })

  it('o resultado de cada operação é o da tentativa', async () => {
    await open()
    await approve()
    const input = await shown()
    mocks.refs.commit(REPO, BRANCH, 'novo')
    telemetry.drain()
    const stale = value('opex_epic_promotion_failures_total', 'action="merge"', 'category="stale"')
    await mergePromotion(epicId, projectId, input, 'dono').catch(() => null)
    expect(operations()).toMatchObject({ 'merge:error': 1 })
    expect(value('opex_epic_promotion_failures_total', 'action="merge"', 'category="stale"') - stale).toBe(1)
    green()
    await checkPromotion(epicId, projectId)
    await approve()
    telemetry.drain()
    await merge()
    expect(operations()).toMatchObject({ 'merge:ok': 1, 'confirm:ok': 1 })
  })

  it('separa a espera do dono do tempo técnico', async () => {
    const phases = () => ['owner', 'technical', 'total'].map((phase) => value('opex_epic_promotion_duration_ms_total', `phase="${phase}"`))
    await open()
    const before = phases()
    const waiting = saved()[0]!.waiting!
    waiting.since = new Date(waiting.since.getTime() - 60_000)
    await approve()
    await merge()
    const [owner, technical, total] = phases().map((now, index) => now - before[index]!) as [number, number, number]
    expect(owner).toBeGreaterThanOrEqual(60_000)
    expect(technical).toBeLessThan(60_000)
    expect(Math.abs(total - owner - technical)).toBeLessThanOrEqual(1)
  })

  it('nenhum nome, endereço, branch, commit ou id sai nas etiquetas', async () => {
    await open()
    await approve()
    await merge()
    await cleanupPromotion(epicId, projectId, { branch: BRANCH }, 'dono').catch(() => null)
    const raw = [...lines(), JSON.stringify(telemetry.drain().rollups)].join('\n')
    for (const secret of [BRANCH, REPO, 'github.com', 'OPE-', 'merge100', 'dono', epicId, projectId, a, b]) expect(raw).not.toContain(secret)
  })

  it('coleta desligada ou com falha não muda a entrega', async () => {
    const before = step('delivered')
    telemetry.configure({ enabled: false, sampleRate: 1 })
    await open()
    await approve()
    await merge()
    expect((await repoOf()).stage).toBe('delivered')
    telemetry.configure({ enabled: true, sampleRate: 1 })
    expect(step('delivered')).toBe(before)
  })
})
