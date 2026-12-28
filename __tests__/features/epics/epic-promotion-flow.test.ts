import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Entrega final do épico (OPE-291): PR consolidado, aprovação, merge e progresso por repositório, com o GitHub simulado. */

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
import { dependencyStatesFor } from '@/features/epics/server/gate'
import { previewIntegration } from '@/features/epics/server/integration/service'
import { getEpicPromotions } from '@/features/epics/server/promotion/view'
import { openPromotion } from '@/features/epics/server/promotion/open'
import { approvePromotion, mergePromotion } from '@/features/epics/server/promotion/merge'
import { checkPromotion, watchPromotions } from '@/features/epics/server/promotion/watch'
import { integrationOf, integrationScene, mergeOf } from '../../helpers/epic-integration'
import { checkRun, confirmedOpen } from '../../helpers/epic-promotion'

const epicModels = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicPromotion] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
const REPO = 'o/app'
const OTHER = 'o/site'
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
const posts = () => mocks.refs.writes().filter((call) => call.method === 'POST')
const merges = () => mocks.refs.writes().filter((call) => call.path.endsWith('/merges'))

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
})

describe('abrir o PR', () => {
  it('abre um só, com raiz e filhas no texto, e abrir de novo reutiliza', async () => {
    await open()
    await open()
    expect(posts()).toHaveLength(1)
    const pull = mocks.refs.pullOf(REPO, 100)!
    expect(pull.title).toMatch(/^OPE-1: entrega final/)
    expect(pull.body).toContain('OPE-2')
    expect(pull.body).toContain('OPE-3')
    const repo = await repoOf()
    expect(repo).toMatchObject({ stage: 'approve', target: 'main', comparison: { ahead: 2 }, pull: { number: 100 } })
    expect(repo.children.map((item) => [item.code, item.situation, item.commits])).toEqual([['OPE-2', 'included', 1], ['OPE-3', 'included', 1]])
    expect(mocks.publish).toHaveBeenCalledWith('epic-updated', { epicId, change: 'promotion' })
  })

  it('reutiliza o PR que já estava aberto e preserva o texto da pessoa', async () => {
    mocks.refs.pull(REPO, 40, { state: 'open', title: 'Meu PR', body: 'Escrito por mim', head: { ref: BRANCH }, base: { ref: 'main' } })
    await open()
    expect(posts()).toHaveLength(0)
    const pull = mocks.refs.pullOf(REPO, 40)!
    expect(pull.body).toMatch(/^Escrito por mim/)
    expect(pull.body).toContain('OPE-2')
    expect(pull.title).toBe('Meu PR')
  })

  it('PR da mesma branch para outro destino não é reaproveitado, só mostrado', async () => {
    mocks.refs.pull(REPO, 41, { state: 'open', body: null, head: { ref: BRANCH }, base: { ref: 'dev' } })
    await open()
    expect((await repoOf()).pull!.number).toBe(100)
    expect((await repoOf()).otherPulls).toEqual([expect.objectContaining({ number: 41, baseRef: 'dev' })])
  })

  it('resposta perdida: encontra o PR criado em vez de abrir outro', async () => {
    mocks.refs.failWhen((path, method) => (method === 'POST' && path.endsWith('/pulls') ? { code: 'UNAVAILABLE', status: 502, after: true } : null))
    await open()
    expect(saved()[0]!.prNumber).toBe(100)
    mocks.refs.failWhen(null)
    await open()
    expect(posts()).toHaveLength(1)
  })

  it('duas telas ao mesmo tempo: uma abre, a outra espera a vez', async () => {
    await checkPromotion(epicId, projectId)
    const input = confirmedOpen(await repoOf())
    const results = await Promise.allSettled([0, 1].map(() => openPromotion(epicId, projectId, input, 'dono')))
    expect(posts()).toHaveLength(1)
    expect(saved()).toHaveLength(1)
    for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'EPIC_PROMOTION_BUSY' })
  })

  it('tarefa pendente impede; cancelar a tira da conta e ela aparece como exclusão', async () => {
    const c = await scene.task('OPE-4', projectId, { epicId })
    await expect(open()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED', message: expect.stringContaining('OPE-4') })
    expect(mocks.refs.writes()).toHaveLength(0)
    mocks.models.task!.docs.find((doc) => doc._id === c)!.archived = true
    await open()
    expect((await repoOf()).children.find((item) => item.code === 'OPE-4')).toMatchObject({ situation: 'excluded', reason: 'Arquivada' })
  })

  it('PR fechado sem merge: reabre o mesmo', async () => {
    await open()
    mocks.refs.pull(REPO, 100, { state: 'closed', head: { ref: BRANCH, sha: 'b1' } })
    await checkPromotion(epicId, projectId)
    expect((await repoOf()).stage).toBe('closed')
    await openPromotion(epicId, projectId, { ...confirmedOpen(await repoOf()), prNumber: 100 }, 'dono')
    expect((await repoOf()).pull).toMatchObject({ number: 100, state: 'open' })
    expect(posts()).toHaveLength(1)
  })

  it('com o PR final aberto, a branch do épico não pode ser trocada', async () => {
    await open()
    const { blockers } = await previewIntegration(epicId, projectId, { choice: { mode: 'inherit' }, current: scene.epicDoc(epicId).integrations![0]!.id })
    expect(blockers.join(' ')).toContain('PR final #100')
  })

  it('sem permissão de escrita, explica e não tenta', async () => {
    mocks.refs.denyPush()
    await expect(open()).rejects.toMatchObject({ message: expect.stringContaining('não pode abrir PRs') })
    expect(mocks.refs.writes()).toHaveLength(0)
  })
})

describe('o PR leva o que a pessoa confirmou', () => {
  it('commit que chega com o diálogo aberto pede nova confirmação', async () => {
    await checkPromotion(epicId, projectId)
    const input = confirmedOpen(await repoOf())
    mocks.refs.commit(REPO, BRANCH, 'novo')
    await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
    expect(posts()).toHaveLength(0)
    // A tela já passa a mostrar o conteúdo novo, e com ele a abertura vale.
    const repo = await repoOf()
    expect(repo.comparison).toMatchObject({ headSha: 'novo', extraCount: 1 })
    await openPromotion(epicId, projectId, confirmedOpen(repo), 'dono')
    expect(posts()).toHaveLength(1)
  })

  it('destino que anda com o diálogo aberto pede nova confirmação, mesmo com a branch e as tarefas iguais', async () => {
    mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'extra', 'a1', 'b1'])
    await checkPromotion(epicId, projectId)
    const input = confirmedOpen(await repoOf())
    expect((await repoOf()).comparison).toMatchObject({ extraCount: 1 })
    // O destino recebe o commit extra por outro caminho: a diferença que o PR levaria já é outra.
    mocks.refs.commit(REPO, 'main', 'extra')
    await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED', message: expect.stringContaining('main') })
    expect(posts()).toHaveLength(0)
    const repo = await repoOf()
    expect(repo.comparison).toMatchObject({ baseSha: 'extra', headSha: 'b1', extraCount: 0 })
    await openPromotion(epicId, projectId, confirmedOpen(repo), 'dono')
    expect(posts()).toHaveLength(1)
  })

  it('reabrir também confere a ponta do destino', async () => {
    await open()
    mocks.refs.pull(REPO, 100, { state: 'closed', head: { ref: BRANCH, sha: 'b1' } })
    await checkPromotion(epicId, projectId)
    const input = { ...confirmedOpen(await repoOf()), prNumber: 100 }
    mocks.refs.commit(REPO, 'main', 'outro')
    await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
    expect(mocks.refs.pullOf(REPO, 100)!.state).toBe('closed')
  })

  describe('ponta que muda enquanto o Opex abre o PR', () => {
    /** Força a ponta de uma branch na primeira chamada que passar em `test`, depois de a comparação já ter sido conferida. */
    const moveOn = (test: (path: string, method: string) => boolean, move: () => void) => {
      let done = false
      mocks.refs.failWhen((path, method) => {
        if (!done && test(path, method)) {
          done = true
          move()
        }
        return null
      })
    }
    const listing = (path: string, method: string) => method === 'GET' && path.includes('/pulls?')
    const posting = (path: string, method: string) => method === 'POST' && path.endsWith('/pulls')
    const rewind = () => mocks.refs.set(REPO, 'main', ['app-m1'])

    it.each([
      ['o destino volta a um commit anterior', rewind],
      ['a branch do épico recebe um commit', () => mocks.refs.commit(REPO, BRANCH, 'novo')],
    ])('na procura do PR, %s: nada é aberto', async (_name, move) => {
      await checkPromotion(epicId, projectId)
      const input = confirmedOpen(await repoOf())
      moveOn(listing, move)
      await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
      expect(posts()).toHaveLength(0)
      expect(saved()[0]!.prNumber).toBeNull()
    })

    it('na procura do PR, ao reabrir: ele continua fechado', async () => {
      await open()
      mocks.refs.pull(REPO, 100, { state: 'closed', head: { ref: BRANCH, sha: 'b1' } })
      await checkPromotion(epicId, projectId)
      const input = { ...confirmedOpen(await repoOf()), prNumber: 100 }
      moveOn(listing, rewind)
      await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
      expect(mocks.refs.pullOf(REPO, 100)!.state).toBe('closed')
    })

    it('no instante do pedido: o PR fica registrado, sem valer como confirmado, e a nova conferência o reaproveita', async () => {
      await checkPromotion(epicId, projectId)
      const input = confirmedOpen(await repoOf())
      moveOn(posting, rewind)
      await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED', message: expect.stringContaining('PR #100 está aberto') })
      const repo = await repoOf()
      expect(repo).toMatchObject({ approval: null, pull: { number: 100 }, comparison: { baseSha: 'app-m1', extraCount: 1 } })
      await openPromotion(epicId, projectId, confirmedOpen(repo), 'dono')
      expect(posts()).toHaveLength(1)
    })

    it('PR criado sem conseguir conferir o conteúdo: fica registrado e a ação não diz que deu certo', async () => {
      await checkPromotion(epicId, projectId)
      const input = confirmedOpen(await repoOf())
      mocks.refs.failWhen((path) => (path.startsWith('pull:') ? { code: 'UNAVAILABLE', status: 502 } : null))
      await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_UNCERTAIN' })
      expect(saved()[0]!.prNumber).toBe(100)
      mocks.refs.failWhen(null)
      await watchPromotions()
      expect(await repoOf()).toMatchObject({ stage: 'approve', error: null })
      expect(posts()).toHaveLength(1)
    })
  })

  it.each([
    ['o destino', { target: 'dev' }],
    ['a branch', { branch: 'epic/outra' }],
    ['as tarefas', { children: [] }],
  ])('recusa quando mudou %s', async (_name, change) => {
    await checkPromotion(epicId, projectId)
    await expect(openPromotion(epicId, projectId, { ...confirmedOpen(await repoOf()), ...change }, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
    expect(posts()).toHaveLength(0)
  })

  it('reabrir vale só para o PR que estava na tela', async () => {
    await open()
    mocks.refs.pull(REPO, 100, { state: 'closed', head: { ref: BRANCH, sha: 'b1' } })
    await checkPromotion(epicId, projectId)
    await expect(openPromotion(epicId, projectId, { ...confirmedOpen(await repoOf()), prNumber: 99 }, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
    expect(mocks.refs.pullOf(REPO, 100)!.state).toBe('closed')
  })
})

describe('branch do épico reescrita', () => {
  /** Force-push: o commit da OPE-3 some e outro entra, sem nova conferência das entregas. */
  const rewrite = () => mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'a1', 'x1'])

  it('não abre o PR sem o commit de uma tarefa que ele diz incluir', async () => {
    rewrite()
    await checkPromotion(epicId, projectId)
    expect((await repoOf()).children.find((item) => item.code === 'OPE-3')).toMatchObject({ situation: 'pending', reason: expect.stringContaining('não está mais na branch') })
    await expect(openPromotion(epicId, projectId, confirmedOpen(await repoOf()), 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED', message: expect.stringContaining('OPE-3') })
    expect(posts()).toHaveLength(0)
  })

  it('não aprova nem faz merge do PR que perdeu uma tarefa', async () => {
    await open()
    await approve()
    rewrite()
    green()
    await checkPromotion(epicId, projectId)
    expect((await repoOf()).approval).toBeNull()
    await expect(approve()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED', message: expect.stringContaining('OPE-3') })
    await expect(merge()).rejects.toBeTruthy()
    expect(merges()).toHaveLength(0)
  })

  it('sem conseguir conferir a presença, é falha de leitura, e não tarefa presente nem ausente', async () => {
    await checkPromotion(epicId, projectId)
    const input = confirmedOpen(await repoOf())
    mocks.refs.failWhen((path) => (path.includes('/compare/') ? { code: 'UNAVAILABLE', status: 503 } : null))
    await expect(openPromotion(epicId, projectId, input, 'dono')).rejects.toBeTruthy()
    expect(posts()).toHaveLength(0)
    expect((await repoOf()).children.every((item) => item.situation === 'included')).toBe(true)
  })
})

describe('aprovação e merge', () => {
  beforeEach(() => open())

  it('sem aprovação não há merge', async () => {
    await expect(merge()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_NOT_APPROVED' })
    expect(merges()).toHaveLength(0)
  })

  it('aprova, faz merge commit, comprova cada tarefa e libera quem está fora do épico', async () => {
    const outside = await scene.task('OPE-9', projectId)
    await (TaskDependency as unknown as MemoryModel).create({ taskId: outside, blockerKey: `task:${a}`, exception: null, parked: null, createdAt: new Date() })
    expect((await dependencyStatesFor([outside])).get(outside)![0]).toMatchObject({ satisfied: false })
    await approve()
    expect((await repoOf()).stage).toBe('merge')
    await merge()
    const repo = await repoOf()
    expect(repo).toMatchObject({ stage: 'delivered', merge: { via: 'opex', sha: 'merge100' } })
    expect(repo.children.every((item) => item.delivered)).toBe(true)
    expect((await dependencyStatesFor([outside])).get(outside)![0]).toMatchObject({ satisfied: true })
    expect((await getEpicPromotions(epicId)).readyToConclude).toBe(true)
    expect(scene.epicDoc(epicId).status).toBe('active')
  })

  it('commit novo derruba a aprovação', async () => {
    await approve()
    mocks.refs.commit(REPO, BRANCH, 'novo')
    green()
    await checkPromotion(epicId, projectId)
    expect(await repoOf()).toMatchObject({ stage: 'approve', approval: null, approvalLost: { reason: 'commit' } })
  })

  it('commit que chega com o diálogo aberto impede o merge', async () => {
    await approve()
    const input = await shown()
    mocks.refs.commit(REPO, BRANCH, 'novo')
    await expect(mergePromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
    expect(merges()).toHaveLength(0)
  })

  it('destino que andou pede nova conferência e mantém a aprovação', async () => {
    await approve()
    const input = await shown()
    mocks.refs.commit(REPO, 'main', 'outro')
    await expect(mergePromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED', message: expect.stringContaining('main') })
    expect((await repoOf()).approval).not.toBeNull()
    await merge()
    expect((await repoOf()).stage).toBe('delivered')
  })

  describe('base do PR trocada, com as duas branches no mesmo commit', () => {
    beforeEach(async () => {
      mocks.refs.set(REPO, 'release', ['app-m1', 'app-m2'])
      expect(mocks.refs.head(REPO, 'release')).toBe(mocks.refs.head(REPO, 'main'))
      await approve()
    })
    /** Troca a base do PR quando o Opex faz a leitura de número `nth` dele. */
    const retargetAt = (nth: number) => {
      let reads = 0
      mocks.refs.failWhen((path) => {
        if (path.startsWith('pull:') && ++reads === nth) mocks.refs.pull(REPO, 100, { base: { ref: 'release' } })
        return null
      })
    }

    it.each([['entre a listagem e a leitura do PR', 1], ['na última conferência', 2]])('%s: não pede o merge', async (_name, nth) => {
      const input = await shown()
      retargetAt(nth)
      await expect(mergePromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
      expect(merges()).toHaveLength(0)
      mocks.refs.failWhen(null)
      await checkPromotion(epicId, projectId)
      expect(await repoOf()).toMatchObject({ approval: null, merge: null, otherPulls: [expect.objectContaining({ number: 100, baseRef: 'release' })] })
    })

    it('entre a listagem e a leitura, na aprovação: o destino trocado não é aprovado', async () => {
      const { pull, target, children } = await repoOf()
      retargetAt(1)
      const input = { prNumber: pull!.number, headSha: pull!.headSha, target, children: children.map((item) => item.taskId) }
      await expect(approvePromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
      expect((await repoOf()).approval).toBeNull()
    })

    it.each([['com resposta', null], ['sem resposta', { code: 'UNAVAILABLE', status: 502, after: true }]])('no instante do merge, %s: só o destino aprovado recebe o código', async (_name, answer) => {
      const input = await shown()
      const release = mocks.refs.head(REPO, 'release')
      mocks.refs.failWhen((path) => {
        if (!path.endsWith('/merges')) return null
        mocks.refs.pull(REPO, 100, { base: { ref: 'release' } })
        return answer
      })
      await mergePromotion(epicId, projectId, input, 'dono')
      expect(mocks.refs.head(REPO, 'release')).toBe(release)
      expect(await repoOf()).toMatchObject({ stage: 'delivered', target: 'main', merge: { via: 'opex' } })
      expect((await repoOf()).children.every((item) => item.delivered)).toBe(true)
      expect(merges()).toHaveLength(1)
    })

    it('troca de base com o merge sem confirmação: a varredura reconhece pelo destino', async () => {
      const input = await shown()
      let lost = false
      mocks.refs.failWhen((path) => {
        if (path.endsWith('/merges')) {
          lost = true
          mocks.refs.pull(REPO, 100, { base: { ref: 'release' } })
          return { code: 'UNAVAILABLE', status: 502, after: true }
        }
        return lost && path.includes('/compare/') ? { code: 'UNAVAILABLE', status: 502 } : null
      })
      await expect(mergePromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_UNCERTAIN' })
      mocks.refs.failWhen(null)
      await watchPromotions()
      expect(await repoOf()).toMatchObject({ stage: 'delivered', merge: { via: 'opex' } })
      expect(merges()).toHaveLength(1)
    })

    it('destino diferente do que o diálogo mostrou', async () => {
      await expect(mergePromotion(epicId, projectId, { ...(await shown()), target: 'release' }, 'dono')).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CHANGED' })
      expect(merges()).toHaveLength(0)
    })
  })

  it('leva o commit aprovado, e não o que entrar na branch no instante do merge', async () => {
    await approve()
    const input = await shown()
    mocks.refs.failWhen((path) => {
      if (path.endsWith('/merges')) mocks.refs.commit(REPO, BRANCH, 'depois')
      return null
    })
    await mergePromotion(epicId, projectId, input, 'dono')
    expect(await repoOf()).toMatchObject({ merge: { via: 'opex' }, stage: 'delivered' })
    expect(await mocks.refs.request(`/repos/${REPO}/compare/main...${BRANCH}`)).toMatchObject({ ahead_by: 1, commits: [{ sha: 'depois' }] })
  })

  it('destino protegido: o merge fica no GitHub, e o Opex o reconhece', async () => {
    mocks.refs.protect(REPO, 'main')
    await approve()
    expect(await repoOf()).toMatchObject({ stage: 'github', impediments: [expect.objectContaining({ id: 'protected' })] })
    await expect(merge()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED' })
    expect(merges()).toHaveLength(0)
    mocks.refs.mergePull(REPO, 100)
    await watchPromotions()
    expect(await repoOf()).toMatchObject({ stage: 'delivered', merge: { via: 'github' } })
  })

  it('merge feito, mas a comprovação falhou: o cartão diz por quê e a nova tentativa não repete o merge', async () => {
    await approve()
    let done = false
    mocks.refs.failWhen((path) => {
      if (path.endsWith('/merges')) done = true
      return done && path.includes('/compare/') ? { code: 'UNAVAILABLE', status: 503 } : null
    })
    await merge()
    expect(await repoOf()).toMatchObject({ stage: 'merged', merge: { via: 'opex' }, error: expect.stringContaining('falta comprovar OPE-2, OPE-3') })
    await expect(checkPromotion(epicId, projectId)).rejects.toBeTruthy()
    expect(await watchPromotions()).toContain('com falha')
    expect(await repoOf()).toMatchObject({ stage: 'merged', merge: { via: 'opex' }, error: expect.any(String) })
    mocks.refs.failWhen(null)
    await checkPromotion(epicId, projectId)
    expect(await repoOf()).toMatchObject({ stage: 'delivered', error: null })
    expect(merges()).toHaveLength(1)
  })

  it.each([
    ['CI com falha', () => green(REPO, 'FAILURE')],
    ['CI cancelado', () => green(REPO, 'CANCELLED')],
    ['CI rodando', () => green(REPO, null)],
    ['conflito', () => mocks.refs.pull(REPO, 100, { mergeable: 'CONFLICTING', mergeState: 'DIRTY' })],
    ['revisão pedindo mudanças', () => mocks.refs.pull(REPO, 100, { changesRequested: true })],
  ])('não faz merge com %s', async (_name, arrange) => {
    await approve()
    arrange()
    await expect(merge()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED' })
    expect(merges()).toHaveLength(0)
  })

  it.each([
    ['uma revisão pede mudanças', () => mocks.refs.pull(REPO, 100, { changesRequested: true }), 'EPIC_PROMOTION_BLOCKED'],
    ['o PR volta a rascunho', () => mocks.refs.pull(REPO, 100, { draft: true }), 'EPIC_PROMOTION_BLOCKED'],
    ['o CI falha', () => green(REPO, 'FAILURE'), 'EPIC_PROMOTION_BLOCKED'],
    ['surge um aviso que não foi aceito', () => mocks.refs.checks(REPO, 'b1', [checkRun('Vitest', 'SUCCESS', { isRequired: true }), checkRun('Extra', 'FAILURE')]), 'EPIC_PROMOTION_CONFIRM'],
  ])('entre a primeira e a última leitura, %s: não pede o merge e mostra o motivo', async (_name, change, code) => {
    await approve()
    const input = await shown()
    let reads = 0
    mocks.refs.failWhen((path) => {
      if (path.startsWith('pull:') && ++reads === 2) change()
      return null
    })
    await expect(mergePromotion(epicId, projectId, input, 'dono')).rejects.toMatchObject({ code })
    expect(reads).toBe(2)
    expect(merges()).toHaveLength(0)
    expect(saved()[0]!.mergeRequest).toBeNull()
    const repo = await repoOf()
    expect([...repo.impediments, ...repo.acceptances]).toHaveLength(1)
  })

  it('sem nenhuma verificação, pede o aceite antes', async () => {
    mocks.refs.checks(REPO, 'b1', [])
    await approve()
    await checkPromotion(epicId, projectId)
    await expect(merge()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_CONFIRM' })
    await mergePromotion(epicId, projectId, { ...(await shown()), accepted: ['no_checks'] }, 'dono')
    expect((await repoOf()).stage).toBe('delivered')
  })

  it('resposta do merge perdida: confere no GitHub e não repete', async () => {
    await approve()
    mocks.refs.failWhen((path) => (path.endsWith('/merges') ? { code: 'UNAVAILABLE', status: 502, after: true } : null))
    await merge()
    expect((await repoOf()).stage).toBe('delivered')
    expect(merges()).toHaveLength(1)
  })

  it('merge sem confirmação fica incerto, e a varredura o reconhece como nosso', async () => {
    await approve()
    let lost = false
    mocks.refs.failWhen((path) => {
      if (path.endsWith('/merges')) {
        lost = true
        return { code: 'UNAVAILABLE', status: 502, after: true }
      }
      return lost && path.includes('/compare/') ? { code: 'UNAVAILABLE', status: 502 } : null
    })
    await expect(merge()).rejects.toMatchObject({ code: 'EPIC_PROMOTION_UNCERTAIN' })
    mocks.refs.failWhen(null)
    await watchPromotions()
    expect(await repoOf()).toMatchObject({ stage: 'delivered', merge: { via: 'opex' } })
    expect(merges()).toHaveLength(1)
  })
})

describe('acompanhamento', () => {
  it('a varredura nunca abre PR, aprova nem faz merge', async () => {
    await watchPromotions()
    expect((await repoOf()).stage).toBe('ready')
    await open()
    const before = mocks.refs.writes().length
    await watchPromotions()
    await approve()
    await watchPromotions()
    expect((await repoOf()).stage).toBe('merge')
    expect(mocks.refs.writes()).toHaveLength(before)
  })

  it('reconhece o merge feito no GitHub', async () => {
    await open()
    mocks.refs.mergePull(REPO, 100)
    await watchPromotions()
    expect(await repoOf()).toMatchObject({ stage: 'delivered', merge: { via: 'github' } })
  })

  it('só avisa a tela quando algo muda', async () => {
    await open()
    await watchPromotions()
    mocks.publish.mockClear()
    await watchPromotions()
    expect(mocks.publish).not.toHaveBeenCalledWith('epic-updated', expect.objectContaining({ change: 'promotion' }))
  })

  it('GitHub fora do ar: mantém o último estado, mostra o motivo e se recupera', async () => {
    await open()
    mocks.refs.failWhen(() => ({ code: 'UNAVAILABLE', status: 503 }))
    expect(await watchPromotions()).toContain('com falha')
    expect(await repoOf()).toMatchObject({ stage: 'approve', pull: { number: 100 }, error: expect.any(String) })
    mocks.refs.failWhen(null)
    await watchPromotions()
    expect((await repoOf()).error).toBeNull()
  })

  it('processo interrompido: a reserva vence e a próxima leitura retoma', async () => {
    await open()
    saved()[0]!.lease = { id: 'morto', until: new Date(Date.now() + 60_000) }
    await expect(checkPromotion(epicId, projectId)).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BUSY' })
    saved()[0]!.lease = { id: 'morto', until: new Date(Date.now() - 1) }
    await checkPromotion(epicId, projectId)
    expect(saved()[0]!.lease).toBeNull()
  })

  it('tarefa nova depois da entrega começa outra promoção e guarda o histórico', async () => {
    await open()
    await approve()
    await merge()
    const c = await scene.task('OPE-5', projectId, { epicId, columnId: 'done' })
    await integrate(c, 9, 'c1')
    green()
    await open()
    const repo = await repoOf()
    expect(repo.pull!.number).toBe(101)
    expect(repo.history).toEqual([expect.objectContaining({ prNumber: 100 })])
    expect(repo.children.filter((item) => !item.delivered).map((item) => item.code)).toEqual(['OPE-5'])
  })
})

describe('dois épicos na mesma branch', () => {
  it('dividem o PR sem um apagar o escopo do outro', async () => {
    mocks.refs.pull(REPO, 40, { state: 'open', title: 'Meu PR', body: 'Escrito por mim', head: { ref: BRANCH }, base: { ref: 'main' } })
    const other = await scene.epic('OPE-20', projectId)
    const c = await scene.task('OPE-21', projectId, { epicId: other, columnId: 'done' })
    await scene.task('OPE-22', projectId, { epicId: other, archived: true })
    scene.epicDoc(other).integrations = [integrationOf(projectId, REPO, BRANCH, { id: 'int-outro' })]
    await integrate(c, 9, 'c1')
    green()
    await open()
    await checkPromotion(other, projectId)
    await openPromotion(other, projectId, confirmedOpen((await getEpicPromotions(other)).repos[0]!), 'dono')
    await watchPromotions()
    const body = mocks.refs.pullOf(REPO, 40)!.body!
    const writes = mocks.refs.writes().length
    await watchPromotions()
    expect(mocks.refs.pullOf(REPO, 40)!.body).toBe(body)
    expect(mocks.refs.writes()).toHaveLength(writes)
    expect(body).toMatch(/^Escrito por mim/)
    for (const text of ['**OPE-1**', 'OPE-2 ·', 'OPE-3 ·', '**OPE-20**', 'OPE-21 ·', 'OPE-22 · ']) expect(body.split(text)).toHaveLength(2)
    expect(posts()).toHaveLength(0)
  })

  it('atualizando ao mesmo tempo, os dois blocos ficam no texto, sem depender de outra varredura', async () => {
    const other = await scene.epic('OPE-20', projectId)
    const c = await scene.task('OPE-21', projectId, { epicId: other, columnId: 'done' })
    scene.epicDoc(other).integrations = [integrationOf(projectId, REPO, BRANCH, { id: 'int-outro' })]
    await integrate(c, 9, 'c1')
    green()
    await open()
    await checkPromotion(other, projectId)
    await openPromotion(other, projectId, confirmedOpen((await getEpicPromotions(other)).repos[0]!), 'dono')
    // Só o texto da pessoa: os dois épicos têm o que escrever.
    mocks.refs.pull(REPO, 100, { body: 'Escrito por mim' })
    const reads: number[] = []
    mocks.refs.failWhen((path, method) => {
      if (path === `/repos/${REPO}/pulls/100`) reads.push(method === 'GET' ? 1 : -1)
      return null
    })
    await Promise.all([checkPromotion(epicId, projectId), checkPromotion(other, projectId)])
    // Uma leitura e a gravação dela, e só então a do outro.
    expect(reads).toEqual([1, -1, 1, -1])
    const body = mocks.refs.pullOf(REPO, 100)!.body!
    expect(body).toMatch(/^Escrito por mim/)
    for (const text of ['**OPE-1**', '**OPE-20**']) expect(body.split(text)).toHaveLength(2)
  })
})

describe('dois repositórios', () => {
  it('um entregue e o outro com falha: o progresso fica e a nova tentativa não repete o merge', async () => {
    const other = await scene.project('site', OTHER)
    const c = await scene.task('OPE-4', other, { epicId, columnId: 'done' })
    scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH), integrationOf(other, OTHER, BRANCH, { id: 'int-site' })]
    mocks.refs.set(OTHER, BRANCH, ['site-m1', 'site-m2'])
    await integrate(c, 3, 's1', OTHER)
    green(OTHER)
    for (const id of [projectId, other]) {
      await open(id)
      await approve(id)
    }
    await merge(projectId)
    green(OTHER, 'FAILURE')
    await expect(merge(other)).rejects.toMatchObject({ code: 'EPIC_PROMOTION_BLOCKED' })
    let view = await getEpicPromotions(epicId)
    expect(view.repos.map((item) => item.stage)).toEqual(['delivered', 'blocked'])
    expect(view.readyToConclude).toBe(false)
    green(OTHER)
    await merge(other)
    view = await getEpicPromotions(epicId)
    expect(view.repos.map((item) => item.stage)).toEqual(['delivered', 'delivered'])
    expect(merges().map((call) => call.path)).toEqual([`/repos/${REPO}/merges`, `/repos/${OTHER}/merges`])
  })
})
