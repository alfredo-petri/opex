import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Limpeza da branch do épico (OPE-291): só a criada pelo Opex, só depois de entregue e só com confirmação. */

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
import { cleanupPromotion } from '@/features/epics/server/promotion/cleanup'
import { isErasingBranch } from '@/features/epics/server/promotion/erasing'
import { getEpicPromotions } from '@/features/epics/server/promotion/view'
import { checkPromotion, watchPromotions } from '@/features/epics/server/promotion/watch'
import { openPromotion } from '@/features/epics/server/promotion/open'
import { integrationOf, integrationScene, mergeOf } from '../../helpers/epic-integration'
import { checkRun, confirmedOpen } from '../../helpers/epic-promotion'

const epicModels = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicPromotion] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
const REPO = 'o/app'
const BRANCH = 'epic/x'

let projectId = ''
let epicId = ''

const saved = () => (EpicPromotion as unknown as MemoryModel).docs[0] as unknown as IEpicPromotion
const integration = () => scene.epicDoc(epicId).integrations![0]!
const repo = async () => (await getEpicPromotions(epicId)).repos[0]!
const clean = () => cleanupPromotion(epicId, projectId, { branch: BRANCH }, 'dono')
const deletions = () => mocks.refs.writes().filter((call) => call.method === 'DELETE')

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.pending.length = 0
  for (const model of [...Object.values(mocks.models), ...epicModels]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  epicId = await scene.epic('OPE-1', projectId)
  const a = await scene.task('OPE-2', projectId, { epicId, columnId: 'done' })
  scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH, { origin: 'created', createdFrom: 'app-m2' })]
  mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'a1'])
  await recordWorkbenchMerge(a, mergeOf(REPO, 7, BRANCH, 'a1'))
  mocks.refs.checks(REPO, 'a1', [checkRun('Vitest', 'SUCCESS')])
  await checkPromotion(epicId, projectId)
  await openPromotion(epicId, projectId, confirmedOpen(await repo()), 'dono')
})

describe('antes da entrega', () => {
  it('não oferece nem aceita a limpeza', async () => {
    expect((await repo()).cleanup).toBeNull()
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED' })
    expect(deletions()).toHaveLength(0)
  })
})

describe('depois da entrega', () => {
  beforeEach(async () => {
    mocks.refs.mergePull(REPO, 100)
    await watchPromotions()
  })

  it('nada é apagado sozinho; com a confirmação, aposenta a integração e apaga', async () => {
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect((await repo()).cleanup).toMatchObject({ state: 'available' })
    await clean()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(false)
    expect(integration().state).toBe('retired')
    expect(await repo()).toMatchObject({ stage: 'delivered', cleanup: { state: 'done' }, children: [expect.objectContaining({ code: 'OPE-2', situation: 'included', delivered: true })] })
  })

  it('branch que já existia é preservada', async () => {
    integration().origin = 'existing'
    expect((await repo()).cleanup).toMatchObject({ state: 'refused', message: expect.stringContaining('já existia') })
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED' })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
  })

  it.each<[string, () => unknown]>([
    ['protegida', () => mocks.refs.protect(REPO, BRANCH)],
    ['usada por uma mesa aberta', () => mocks.models.workbench!.create({ taskId: 'x', taskCode: 'OPE-7', stage: 'implementing', gitRoute: { repo: REPO, base: BRANCH, target: BRANCH } })],
    ['base de uma central', () => (mocks.models.central!.docs[0]!.config = { git: { baseBranch: BRANCH } })],
    ['com PR aberto', () => mocks.refs.pull(REPO, 55, { state: 'open', head: { ref: 'feat/y' }, base: { ref: BRANCH } })],
    ['com commit posterior ao entregue', () => mocks.refs.commit(REPO, BRANCH, 'depois')],
  ])('preserva a branch %s', async (_name, arrange) => {
    await arrange()
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED' })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(integration().state).toBe('active')
    expect(deletions()).toHaveLength(0)
  })

  it('destino reescrito depois da entrega: a branch pode ser a única cópia e fica', async () => {
    mocks.refs.set(REPO, 'main', ['app-m1', 'app-m2'])
    expect((await repo()).stage).toBe('delivered')
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED', message: expect.stringContaining('não está mais em main') })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(integration().state).toBe('active')
    expect(deletions()).toHaveLength(0)
  })

  it('sem conseguir reler o destino, não apaga', async () => {
    mocks.refs.failWhen((path) => (path.includes('/compare/') ? { code: 'UNAVAILABLE', status: 503 } : null))
    await expect(clean()).rejects.toBeTruthy()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(deletions()).toHaveLength(0)
  })

  it('épico arquivado com o diálogo aberto: recusa e não toca em nada', async () => {
    scene.epicDoc(epicId).status = 'archived'
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_NOT_ACTIVE' })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(integration().state).toBe('active')
    expect(saved().cleanup).toBeNull()
  })

  it('arquivado depois da reserva, durante a conferência: também recusa', async () => {
    mocks.refs.failWhen((path) => {
      if (path.includes('/compare/')) scene.epicDoc(epicId).status = 'archived'
      return null
    })
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_NOT_ACTIVE' })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(integration().state).toBe('active')
  })

  it('arquivado logo antes do apagamento: a última conferência é na mesma trava do arquivamento', async () => {
    const updateOne = (Epic as unknown as MemoryModel).updateOne
    // A integração acabou de ser aposentada: o arquivamento entra exatamente aqui.
    vi.spyOn(Epic as unknown as MemoryModel, 'updateOne').mockImplementation(async (...args) => {
      const result = await updateOne(...args)
      if (integration().state === 'retired') scene.epicDoc(epicId).status = 'archived'
      return result
    })
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_NOT_ACTIVE' })
    vi.mocked((Epic as unknown as MemoryModel).updateOne).mockRestore()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(deletions()).toHaveLength(0)
    expect(await isErasingBranch(epicId)).toBe(false)
  })

  it.each([['com sucesso', null], ['com falha', { code: 'UNAVAILABLE', status: 502 }]])('o arquivamento fica barrado só enquanto a branch é apagada, %s', async (_name, failure) => {
    const during: Promise<boolean>[] = []
    mocks.refs.failWhen((path) => {
      if (!path.startsWith('deleteRef:')) return null
      during.push(isErasingBranch(epicId))
      return failure
    })
    expect(await isErasingBranch(epicId)).toBe(false)
    await clean().catch(() => null)
    expect(await Promise.all(during)).toEqual([true])
    expect(await isErasingBranch(epicId)).toBe(false)
  })

  it('com o arquivamento reservado, a limpeza não começa; a reserva de um processo que caiu vence', async () => {
    Object.assign(scene.epicDoc(epicId), { archiving: { id: 'outra-aba', until: new Date(Date.now() + 60_000) } })
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_LOCKED', message: expect.stringContaining('sendo arquivado') })
    expect(integration().state).toBe('active')
    expect(deletions()).toHaveLength(0)
    Object.assign(scene.epicDoc(epicId), { archiving: { id: 'outra-aba', until: new Date(Date.now() - 1) } })
    await clean()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(false)
  })

  it('arquivamento reservado depois de a integração sair: a branch não é apagada', async () => {
    const updateOne = (Epic as unknown as MemoryModel).updateOne
    vi.spyOn(Epic as unknown as MemoryModel, 'updateOne').mockImplementation(async (...args) => {
      const result = await updateOne(...args)
      if (integration().state === 'retired') Object.assign(scene.epicDoc(epicId), { archiving: { id: 'outra-aba', until: new Date(Date.now() + 60_000) } })
      return result
    })
    await expect(clean()).rejects.toMatchObject({ code: 'EPIC_LOCKED' })
    vi.mocked((Epic as unknown as MemoryModel).updateOne).mockRestore()
    await watchPromotions()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(deletions()).toHaveLength(0)
  })

  it('limpeza pendente espera o épico arquivado ser reaberto', async () => {
    mocks.refs.failWhen((path) => (path.startsWith('deleteRef:') ? { code: 'UNAVAILABLE', status: 502 } : null))
    await expect(clean()).rejects.toBeTruthy()
    mocks.refs.failWhen(null)
    scene.epicDoc(epicId).status = 'archived'
    await watchPromotions()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    scene.epicDoc(epicId).status = 'active'
    await watchPromotions()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(false)
  })

  it('outro épico na mesma branch impede', async () => {
    const other = await scene.epic('OPE-20', projectId)
    scene.epicDoc(other).integrations = [integrationOf(projectId, REPO, BRANCH, { id: 'int-outro' })]
    await expect(clean()).rejects.toMatchObject({ message: expect.stringContaining('OPE-20') })
  })

  it('queda de rede: fica pendente com o motivo, e a varredura termina sem repetir o merge', async () => {
    mocks.refs.failWhen((path) => (path.startsWith('deleteRef:') ? { code: 'UNAVAILABLE', status: 502 } : null))
    await expect(clean()).rejects.toBeTruthy()
    expect(saved().cleanup).toMatchObject({ state: 'retired', error: expect.any(String) })
    expect((await repo()).cleanup).toMatchObject({ state: 'pending' })
    mocks.refs.failWhen(null)
    await watchPromotions()
    expect(saved().cleanup!.state).toBe('done')
    expect(mocks.refs.has(REPO, BRANCH)).toBe(false)
    expect(mocks.refs.writes().filter((call) => call.path.endsWith('/merges'))).toHaveLength(0)
  })

  it('resposta perdida com a branch já apagada conta como apagada', async () => {
    mocks.refs.failWhen((path) => (path.startsWith('deleteRef:') ? { code: 'UNAVAILABLE', status: 502, after: true } : null))
    await clean()
    expect(saved().cleanup!.state).toBe('done')
  })

  it('commit no último instante: a branch fica e a integração volta a valer', async () => {
    mocks.refs.failWhen((path) => {
      if (path.startsWith('deleteRef:')) mocks.refs.commit(REPO, BRANCH, 'corrida')
      return null
    })
    await expect(clean()).rejects.toMatchObject({ message: expect.stringContaining('commits novos') })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
    expect(integration()).toMatchObject({ state: 'active', retiredAt: null })
    expect(saved().cleanup).toBeNull()
  })
})

describe('PR final mergeado por squash', () => {
  beforeEach(async () => {
    mocks.refs.commit(REPO, 'main', 'squash100')
    mocks.refs.pull(REPO, 100, { state: 'closed', merged_at: '2026-12-28T12:00:00Z', mergeSha: 'squash100', head: { ref: BRANCH, sha: 'a1' } })
    await watchPromotions()
    expect((await repo()).stage).toBe('delivered')
  })

  it('vale o commit que o merge deixou no destino', async () => {
    await clean()
    expect(mocks.refs.has(REPO, BRANCH)).toBe(false)
  })

  it('se esse commit saiu do destino, a branch fica', async () => {
    mocks.refs.set(REPO, 'main', ['app-m1', 'app-m2'])
    await expect(clean()).rejects.toMatchObject({ message: expect.stringContaining('não está mais em main') })
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
  })
})
