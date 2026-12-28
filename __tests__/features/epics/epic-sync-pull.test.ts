import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Sincronização por PR (OPE-290): conflito, branch protegida, conclusão e cancelamento, com o GitHub simulado. */

const mocks = vi.hoisted(() => ({
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  pending: [] as Promise<unknown>[],
  audit: vi.fn(),
  publish: vi.fn(),
  preview: vi.fn(() => false),
  host: vi.fn(async (_command: string, _timeout?: number, _options?: Record<string, unknown>) => ({ exitCode: 0 as number | null, output: '' })),
}))

const paused = vi.hoisted(() => ({ run: null as ((path: string, method: string) => Promise<void>) | null }))

vi.unmock('@/features/epics/server/gate')
vi.unmock('@/features/epics/server/deliveries')
vi.mock('@/lib/db', async () => ({ dbConnect: vi.fn(), recordAudit: mocks.audit, recordAuditStrict: vi.fn(), AcaoAuditoria: { ...(await import('../../helpers/epic-integration')).auditActions, REVELAR_SEGREDO: 'REVELAR_SEGREDO' } }))
vi.mock('@/lib/logger', async () => (await import('../../helpers/epic-integration')).quietLogger())
vi.mock('@/lib/instance', async (original) => ({ ...(await original<object>()), isPreviewInstance: mocks.preview }))
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: mocks.publish }))
vi.mock('@/lib/after-response', () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task().catch(() => undefined)) }))
// Dublê direto: o do setup usa `importOriginal`, e dois `import()` simultâneos dele travam o Vitest.
vi.mock('@/features/epics/server/execution/reconcile', () => ({ reconcileEpicExecution: vi.fn(async () => undefined), reconcileTaskEpic: vi.fn(async () => undefined), reconcileEpics: vi.fn(async () => undefined), reconcileEpicsLater: vi.fn() }))
vi.mock('@/features/tasks/server/service', () => ({ TASK_AUDIT_ENTITY: 'Tarefa', publishTasksUpdated: vi.fn() }))
vi.mock('@/features/agentic/server/queue', () => ({ notifyTasksColumnChanged: vi.fn() }))
vi.mock('@/features/local-docker/server/shell', () => ({ runOnHost: mocks.host }))
vi.mock('@/features/github/client', async () => {
  mocks.refs = (await import('../../helpers/fake-refs')).fakeRefs()
  const client = mocks.refs.clientMock()
  // Ponto de parada dentro de um pedido, para outra ação acontecer enquanto ele está a caminho.
  return {
    ...client,
    githubRequest: async (path: string, options?: { method?: string }) => {
      await paused.run?.(path, options?.method ?? 'GET')
      return client.githubRequest(path, options)
    },
    githubGraphql: async (...args: Parameters<typeof client.githubGraphql>) => {
      if (args[0].includes('updateRefs')) await paused.run?.('updateRefs', 'POST')
      return client.githubGraphql(...args)
    },
  }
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
import { EpicBranchSync, EpicEnvironment } from '@/lib/db/models/EpicBranches'
import { claimSync, SYNC_GRACE_MS } from '@/features/epics/server/branches/claim'
import { reviewSync, startSync } from '@/features/epics/server/branches/sync'
import { syncMergeBranch } from '@/features/epics/branches/rules'
import { cancelSync, finishSync, reconcileOpenSyncs } from '@/features/epics/server/branches/sync-pull'
import { telemetry } from '@/lib/telemetry/server'
import { operationsOf, sha, withBranchDefaults } from '../../helpers/epic-branches'
import { integrationOf, integrationScene } from '../../helpers/epic-integration'

const syncs = EpicBranchSync as unknown as MemoryModel
const stores = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicBranchSync, EpicEnvironment] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
withBranchDefaults(EpicBranchSync, EpicEnvironment)
const REPO = 'o/app'
const BRANCH = 'epic/x'
const [M1, M2, X1] = [sha('m1'), sha('m2'), sha('x1')]

let projectId = ''
let epicId = ''

const review = () => reviewSync(epicId, projectId)
const sync = async () => startSync(epicId, projectId, (await review()).token, 'dono')
const commitsOf = (branch: string) => mocks.refs.head(REPO, branch)
const writes = (part: string) => mocks.refs.writes().filter((call) => call.path.includes(part))

beforeEach(async () => {
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.preview.mockReturnValue(false)
  mocks.host.mockResolvedValue({ exitCode: 0, output: 'opex-merge-tree=0' })
  mocks.pending.length = 0
  paused.run = null
  for (const model of [...Object.values(mocks.models), ...stores]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  Object.assign(mocks.models.central!.docs[0]!, { config: { sessionDirectory: '/srv/app' } })
  epicId = await scene.epic('OPE-1', projectId)
  scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH)]
  mocks.refs.set(REPO, 'main', [M1, M2])
  mocks.refs.set(REPO, BRANCH, [M1, X1])
})

const conflicting = () => {
  mocks.refs.failWhen((path, method) => (method === 'POST' && path.endsWith('/merges') ? { code: 'REJECTED', status: 409, message: 'Merge conflict' } : null))
  mocks.host.mockResolvedValue({ exitCode: 0, output: `${'c'.repeat(40)}\nsrc/a.ts\nopex-merge-tree=1` })
}
const openConflict = async () => {
  conflicting()
  const result = await sync()
  mocks.refs.failWhen(null)
  return { result, helper: mocks.refs.pullOf(REPO, 100)!.head.ref }
}
/** A pessoa resolve o conflito na branch auxiliar, pelo GitHub. */
const resolve = (helper: string) => {
  mocks.refs.land(REPO, helper, [M1, M2, X1, sha('resolvido')])
  mocks.refs.pull(REPO, 100, { mergeable: true })
}

describe('abrir', () => {
  it('conflito: PR de uma branch auxiliar para a do épico, com os arquivos', async () => {
    const { result, helper } = await openConflict()
    expect(result).toMatchObject({ outcome: 'pull_open', sync: { status: 'pull_open', conflicts: ['src/a.ts'], pull: { number: 100 } } })
    const pull = mocks.refs.pullOf(REPO, 100)!
    expect(pull.base.ref).toBe(BRANCH)
    expect(helper).toMatch(/^epic-sync\//)
    expect(pull.body).toContain('src/a.ts')
    expect(`${pull.title} ${pull.body}`).not.toMatch(/OPE-\d+|closes|fixes/i)
    expect([commitsOf(BRANCH), commitsOf('main'), commitsOf(helper)]).toEqual([X1, M2, M2])
  })

  it('branch do épico protegida segue por PR, sem tentar o merge direto', async () => {
    mocks.refs.protect(REPO, BRANCH)
    expect(await sync()).toMatchObject({ outcome: 'pull_open', message: expect.stringContaining('protegida') })
    expect(writes('/merges')).toHaveLength(0)
  })

  it('repetir com o PR aberto não abre outro', async () => {
    await openConflict()
    await expect(sync()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BUSY', message: expect.stringContaining('#100') })
    expect(mocks.refs.writes().filter((call) => call.path.endsWith('/pulls'))).toHaveLength(1)
  })

  it('processo caiu depois de abrir o PR: a rotina volta a apontar para ele', async () => {
    await openConflict()
    Object.assign(syncs.docs[0]!, { status: 'running', pull: null, updatedAt: new Date(Date.now() - SYNC_GRACE_MS - 1) })
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'pull_open', pull: { number: 100 } })
  })
})

describe('concluir', () => {
  it('ainda com conflito: recusa com os arquivos e não faz merge', async () => {
    await openConflict()
    mocks.refs.pull(REPO, 100, { mergeable: false })
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_SYNC_CONFLICT', message: expect.stringContaining('src/a.ts') })
    mocks.refs.pull(REPO, 100, { mergeable: null })
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_SYNC_UNCERTAIN' })
    expect(commitsOf(BRANCH)).toBe(X1)
  })

  it('resolvido: merge commit, histórico dos dois lados e branch auxiliar removida', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    expect(await finishSync(epicId, projectId, 'dono')).toMatchObject({ outcome: 'synced', sync: { status: 'done' } })
    expect((await review()).upToDate).toBe(true)
    expect(commitsOf('main')).toBe(M2)
    expect(mocks.refs.has(REPO, helper)).toBe(false)
    expect(syncs.docs[0]!.openKey).toBeNull()
  })

  it('resposta do merge perdida: reconhece o resultado sem repetir', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    mocks.refs.failWhen((path) => (path === `updateRef:${BRANCH}` ? { code: 'UNAVAILABLE', status: 502, after: true } : null))
    expect(await finishSync(epicId, projectId, 'dono')).toMatchObject({ outcome: 'synced' })
    expect(writes('updateRef')).toHaveLength(1)
  })

  it('PR redirecionado para o destino final: recusa e não grava em nenhuma das duas', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    mocks.refs.pull(REPO, 100, { base: { ref: 'main' } })
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED', message: expect.stringContaining('aponta para main') })
    expect([commitsOf('main'), commitsOf(BRANCH)]).toEqual([M2, X1])
    expect(syncs.docs[0]).toMatchObject({ status: 'pull_open' })
  })

  it('PR redirecionado durante a conclusão: a gravação só alcança a branch do épico', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    mocks.refs.failWhen((path) => {
      if (path.endsWith('/merges')) mocks.refs.pull(REPO, 100, { base: { ref: 'main' } })
      return null
    })
    expect(await finishSync(epicId, projectId, 'dono')).toMatchObject({ outcome: 'synced' })
    expect(commitsOf('main')).toBe(M2)
    expect((await review()).upToDate).toBe(true)
  })

  it('PR redirecionado e concluído no destino final não conta como sincronizado', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    mocks.refs.pull(REPO, 100, { base: { ref: 'main' } })
    mocks.refs.mergePull(REPO, 100)
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'failed', message: expect.stringContaining('concluído em main') })
  })

  it('a integração mudou no meio: recusa sem gravar, e o cancelamento continua possível', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, 'epic/outra')]
    mocks.refs.set(REPO, 'epic/outra', [M1])
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED' })
    expect([commitsOf('main'), commitsOf(BRANCH), commitsOf('epic/outra')]).toEqual([M2, X1, M1])
    await cancelSync(epicId, projectId, 'dono')
    expect(syncs.docs[0]).toMatchObject({ status: 'cancelled' })
  })

  it('branch protegida: a conclusão fica com o GitHub', async () => {
    mocks.refs.protect(REPO, BRANCH)
    await sync()
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED', message: expect.stringContaining('no GitHub') })
    expect(commitsOf(BRANCH)).toBe(X1)
    mocks.refs.mergePull(REPO, 100)
    expect(await finishSync(epicId, projectId, 'dono')).toMatchObject({ outcome: 'synced' })
  })

  it('PR concluído por squash não conta como sincronizado', async () => {
    await openConflict()
    mocks.refs.commit(REPO, BRANCH, sha('squash'))
    mocks.refs.pull(REPO, 100, { state: 'closed', merged_at: '2026-12-28T12:00:00Z' })
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_SYNC_SQUASHED' })
    expect(syncs.docs[0]).toMatchObject({ status: 'failed', openKey: null })
  })

  it('concluído direto no GitHub: a rotina reconhece', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    mocks.refs.mergePull(REPO, 100)
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'done' })
  })
})

describe('cancelar', () => {
  it('fecha o PR, remove a auxiliar intacta e libera nova sincronização', async () => {
    const { helper } = await openConflict()
    await cancelSync(epicId, projectId, 'dono')
    expect(mocks.refs.pullOf(REPO, 100)!.state).toBe('closed')
    expect(mocks.refs.has(REPO, helper)).toBe(false)
    expect(syncs.docs[0]).toMatchObject({ status: 'cancelled', openKey: null })
    expect((await review()).blockers).toEqual([])
  })

  it('preserva a branch auxiliar que já tem conflito resolvido', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    await cancelSync(epicId, projectId, 'dono')
    expect(mocks.refs.has(REPO, helper)).toBe(true)
    expect(commitsOf(BRANCH)).toBe(X1)
  })
})

describe('concluir e cancelar ao mesmo tempo', () => {
  /** Roda `action` uma vez, no meio do pedido ao GitHub que casar com `when`. */
  const during = (when: (path: string, method: string) => boolean, action: () => Promise<unknown>) => {
    const result: { value: unknown } = { value: undefined }
    let fired = false
    const run = async (path: string, method: string) => {
      if (fired || !when(path, method)) return
      fired = true
      result.value = await action().then(() => 'ok', (error: { code?: string }) => error.code)
    }
    return { result, run }
  }
  const expire = () => void (syncs.docs[0]!.updatedAt = new Date(Date.now() - SYNC_GRACE_MS - 1))
  /** Suspende a leitura do PR (é a primeira ida ao GitHub de quem já reservou a decisão) e roda `action` antes de seguir. */
  const whileReadingPull = (action: () => Promise<unknown>) => {
    const hook = during((path) => path.endsWith('/pulls/100'), action)
    paused.run = hook.run
    return hook.result
  }

  it('dois pedidos que leram a operação no mesmo instante: só um fica com ela', async () => {
    await openConflict()
    const read = structuredClone(syncs.docs[0]!) as unknown as Parameters<typeof claimSync>[0]
    const claims = await Promise.all([claimSync(read), claimSync(read)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(syncs.docs[0]!.holder).toBe(claims.find(Boolean)!.holder)
  })

  it('cancelar durante a conclusão é recusado, e a conclusão termina', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    const cancelled = whileReadingPull(() => cancelSync(epicId, projectId, 'dono'))
    expect(await finishSync(epicId, projectId, 'dono')).toMatchObject({ outcome: 'synced' })
    expect(cancelled.value).toBe('EPIC_BRANCHES_BUSY')
    expect((await review()).upToDate).toBe(true)
    expect(syncs.docs[0]).toMatchObject({ status: 'done', holder: null })
  })

  it('concluir durante o cancelamento é recusado, e nada chega à branch do épico', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    const finished = whileReadingPull(() => finishSync(epicId, projectId, 'dono'))
    await cancelSync(epicId, projectId, 'dono')
    expect(finished.value).toBe('EPIC_BRANCHES_BUSY')
    expect(commitsOf(BRANCH)).toBe(X1)
    expect(mocks.refs.pullOf(REPO, 100)!.state).toBe('closed')
    expect(syncs.docs[0]).toMatchObject({ status: 'cancelled', holder: null })
  })

  it.each([
    ['antes de montar o merge', '/git/refs'],
    ['com a auxiliar do merge já criada', '/merges'],
  ])('conclusão suspensa além do prazo, %s: o cancelamento assume e ela não grava mais', async (_when, path) => {
    const { helper } = await openConflict()
    resolve(helper)
    const hook = during((own, method) => method === 'POST' && own.endsWith(path), async () => {
      expire()
      await cancelSync(epicId, projectId, 'dono')
    })
    paused.run = hook.run
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BUSY' })
    expect(hook.result.value).toBe('ok')
    expect(commitsOf(BRANCH)).toBe(X1)
    expect(syncs.docs[0]).toMatchObject({ status: 'cancelled' })
    expect(mocks.refs.has(REPO, syncMergeBranch(String(syncs.docs[0]!._id)))).toBe(false)
  })

  it('o pedido de gravação já saiu quando o cancelamento assume: o GitHub o recusa', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    const hook = during((path) => path === 'updateRefs', async () => {
      expire()
      await cancelSync(epicId, projectId, 'dono')
    })
    paused.run = hook.run
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BUSY' })
    expect(hook.result.value).toBe('ok')
    expect(commitsOf(BRANCH)).toBe(X1)
    expect(syncs.docs[0]).toMatchObject({ status: 'cancelled' })
  })

  it('conclusão que chegou sem resposta: cancelar reconhece o resultado em vez de registrar cancelada', async () => {
    const { helper } = await openConflict()
    resolve(helper)
    mocks.refs.failWhen((path, method) => (path === `updateRef:${BRANCH}` ? { code: 'UNAVAILABLE', status: 502, after: true } : path.includes('/compare/') && method === 'GET' && commitsOf(BRANCH) !== X1 ? { code: 'UNAVAILABLE', status: 502 } : null))
    await expect(finishSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_SYNC_UNCERTAIN' })
    expect(syncs.docs[0]).toMatchObject({ status: 'pull_open', holder: null })
    mocks.refs.failWhen(null)
    // O GitHub ainda não marcou o PR como concluído.
    mocks.refs.pull(REPO, 100, { state: 'open', merged_at: null })
    await expect(cancelSync(epicId, projectId, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED', message: expect.stringContaining('já recebeu') })
    expect(syncs.docs[0]).toMatchObject({ status: 'done', openKey: null })
  })

  it('processo caiu no meio de um cancelamento: depois do prazo a rotina termina', async () => {
    await openConflict()
    mocks.refs.pull(REPO, 100, { state: 'closed' })
    Object.assign(syncs.docs[0]!, { holder: 'morto', updatedAt: new Date() })
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'pull_open' })
    expire()
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'cancelled', holder: null })
  })
})

describe('telemetria', () => {
  const collected = () => operationsOf(telemetry.drain(), 'epics.sync.')
  const requests = (result: string) => Number(telemetry.render().match(new RegExp(`opex_epic_sync_requests_total\\{result="${result}"\\} (\\d+)`))?.[1] ?? 0)
  beforeEach(() => {
    telemetry.configure({ enabled: true, sampleRate: 1 })
    telemetry.drain()
  })

  it('PR aberto não é sincronização concluída; o resultado conta uma vez, ao terminar', async () => {
    const before = requests('pull_open')
    const { helper } = await openConflict()
    expect(collected()).toEqual({})
    expect(requests('pull_open') - before).toBe(1)
    resolve(helper)
    mocks.refs.mergePull(REPO, 100)
    await Promise.all([reconcileOpenSyncs(), reconcileOpenSyncs()])
    await reconcileOpenSyncs()
    expect(collected()).toEqual({ 'run:ok': 1 })
  })

  it('PR fechado sem merge conta como cancelada, e sem merge commit como erro', async () => {
    await openConflict()
    collected()
    mocks.refs.pull(REPO, 100, { state: 'closed' })
    await reconcileOpenSyncs()
    expect(collected()).toEqual({ 'run:cancelled': 1 })
    await openConflict()
    collected()
    mocks.refs.pull(REPO, 101, { state: 'closed', merged_at: '2026-12-28T12:00:00Z' })
    await reconcileOpenSyncs()
    expect(collected()).toEqual({ 'run:error': 1 })
  })

  /** Soma e quantidade de um histograma, pelas labels. */
  const seconds = (metric: string, labels: string) => ['sum', 'count'].map((part) => Number(telemetry.render().match(new RegExp(`${metric}_${part}\\{${labels}\\} ([\\d.]+)`))?.[1] ?? 0))
  const measured = async (metric: string, labels: string, run: () => Promise<unknown>) => {
    const before = seconds(metric, labels)
    await run()
    return seconds(metric, labels).map((value, index) => Math.round((value - before[index]!) * 1000) / 1000)
  }

  it('mede a operação desde o começo gravado e cada pedido separadamente', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T12:00:00Z') })
    const OPERATION = 'opex_epic_sync_duration_seconds'
    const REQUEST = 'opex_epic_sync_request_duration_seconds'
    let helper = ''
    // Abrir o PR leva 4 s, a pessoa resolve em 1 h e a conclusão leva 7 s.
    paused.run = async (path) => void (path.endsWith('/pulls') && vi.advanceTimersByTime(4_000))
    expect(await measured(REQUEST, 'result="pull_open"', async () => ({ helper } = await openConflict()))).toEqual([4, 1])
    paused.run = null
    resolve(helper)
    vi.advanceTimersByTime(3_600_000)
    paused.run = async (path) => void (path === 'updateRefs' && vi.advanceTimersByTime(7_000))
    let request: number[] = []
    const operation = await measured(OPERATION, 'mode="pull",result="done"', async () => {
      request = await measured(REQUEST, 'result="synced"', () => finishSync(epicId, projectId, 'dono'))
    })
    expect(request).toEqual([7, 1])
    expect(operation).toEqual([3_611, 1])
    await reconcileOpenSyncs()
    expect(await measured(OPERATION, 'mode="pull",result="done"', reconcileOpenSyncs)).toEqual([0, 0])
  })
})
