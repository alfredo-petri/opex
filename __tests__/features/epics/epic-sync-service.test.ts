import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Sincronização direta da branch do épico (OPE-290), com o GitHub simulado. */

const mocks = vi.hoisted(() => ({
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  pending: [] as Promise<unknown>[],
  audit: vi.fn(),
  publish: vi.fn(),
  preview: vi.fn(() => false),
  host: vi.fn(async (_command: string, _timeout?: number, _options?: Record<string, unknown>) => ({ exitCode: 0 as number | null, output: '' })),
}))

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
import { EpicBranchSync, EpicEnvironment } from '@/lib/db/models/EpicBranches'
import { syncMergeBranch } from '@/features/epics/branches/rules'
import { compareBranches } from '@/features/epics/server/branches/compare'
import { SYNC_GRACE_MS } from '@/features/epics/server/branches/claim'
import { reviewSync, startSync } from '@/features/epics/server/branches/sync'
import { reconcileOpenSyncs } from '@/features/epics/server/branches/sync-pull'
import { getEpicBranches } from '@/features/epics/server/environment/view'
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
const containsM2 = async () => (await compareBranches(epicId, projectId)).incoming.total === 0
/** Branches de merge que sobraram no GitHub. */
const auxiliaries = () => syncs.docs.map((doc) => syncMergeBranch(String(doc._id))).filter((name) => mocks.refs.has(REPO, name))
const writes = (part: string) => mocks.refs.writes().filter((call) => call.path.includes(part))

beforeEach(async () => {
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.preview.mockReturnValue(false)
  mocks.host.mockResolvedValue({ exitCode: 0, output: 'opex-merge-tree=0' })
  mocks.pending.length = 0
  for (const model of [...Object.values(mocks.models), ...stores]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  Object.assign(mocks.models.central!.docs[0]!, { config: { sessionDirectory: '/srv/app' } })
  epicId = await scene.epic('OPE-1', projectId)
  scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH)]
  mocks.refs.set(REPO, 'main', [M1, M2])
  mocks.refs.set(REPO, BRANCH, [M1, X1])
})

describe('comparação e revisão', () => {
  it('mostra as diferenças nos dois sentidos sem gravar nada', async () => {
    const comparison = await compareBranches(epicId, projectId)
    expect(comparison).toMatchObject({ branch: BRANCH, finalBranch: 'main', branchSha: X1, finalSha: M2, incoming: { total: 1, partial: false }, outgoing: { total: 1 } })
    expect(comparison.incoming.commits.map((commit) => commit.sha)).toEqual([M2])
    expect(comparison.outgoing.commits.map((commit) => commit.sha)).toEqual([X1])
    expect(mocks.refs.writes()).toEqual([])
  })

  it('avisa as mesas abertas na branch e os conflitos lidos no servidor', async () => {
    await mocks.models.workbench!.create({ taskCode: 'OPE-7', stage: 'implementation', gitRoute: { repo: REPO, base: BRANCH } })
    await mocks.models.workbench!.create({ taskCode: 'OPE-8', stage: 'done', gitRoute: { repo: REPO, base: BRANCH } })
    mocks.host.mockResolvedValue({ exitCode: 0, output: `${'c'.repeat(40)}\nsrc/a.ts\nopex-merge-tree=1` })
    expect(await review()).toMatchObject({ upToDate: false, openWorkbenches: ['OPE-7'], conflicts: ['src/a.ts'], blockers: [] })
  })

  it('servidor sem resposta: a lista fica indisponível, e não vazia', async () => {
    mocks.host.mockRejectedValue(new Error('fora'))
    expect((await review()).conflicts).toBeNull()
  })

  it('repositório que herda da central não tem o que sincronizar', async () => {
    await scene.task('OPE-2', projectId, { epicId })
    scene.epicDoc(epicId).integrations = []
    await expect(review()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_NOT_FOUND' })
  })
})

describe('sincronizar', () => {
  it('traz o destino final para a branch do épico e nunca grava no destino', async () => {
    expect(await sync()).toMatchObject({ outcome: 'synced', sync: { status: 'done', sourceSha: M2, targetSha: X1 } })
    expect(commitsOf('main')).toBe(M2)
    // O merge é montado na auxiliar; a branch do épico só avança pela troca condicionada, que também apaga a auxiliar.
    expect(mocks.refs.writes().map((call) => call.path.replace(/epic-merge.+/, 'auxiliar'))).toEqual([`/repos/${REPO}/git/refs`, `/repos/${REPO}/merges`, `updateRef:${REPO}:${BRANCH}`, `deleteRef:${REPO}:auxiliar`])
    // O trabalho do épico continua no histórico: nada foi reescrito.
    expect((await compareBranches(epicId, projectId))).toMatchObject({ incoming: { total: 0 } })
    expect((await compareBranches(epicId, projectId)).outgoing.commits.map((commit) => commit.sha)).toContain(X1)
    expect(mocks.publish).toHaveBeenCalledWith('epic-updated', { epicId, change: 'updated' })
    expect(mocks.audit).toHaveBeenCalledTimes(1)
    expect((await getEpicBranches(epicId)).repos[0]!.sync).toMatchObject({ status: 'done' })
  })

  it('já atualizada: responde sem commit nem registro novo', async () => {
    await sync()
    const before = [commitsOf(BRANCH), syncs.docs.length, mocks.refs.writes().length]
    expect(await sync()).toMatchObject({ outcome: 'up_to_date', sync: null })
    expect([commitsOf(BRANCH), syncs.docs.length, mocks.refs.writes().length]).toEqual(before)
  })

  it('uma das branches avançou depois da revisão: recusa e não grava', async () => {
    const { token } = await review()
    mocks.refs.commit(REPO, 'main', sha('m3'))
    await expect(startSync(epicId, projectId, token, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED', status: 409 })
    expect(mocks.refs.writes()).toEqual([])
    expect(syncs.docs).toHaveLength(0)
  })

  it('a branch do épico avançou entre a conferência e a gravação: nada é gravado e o commit novo fica', async () => {
    const { token } = await review()
    const X2 = sha('x2')
    mocks.refs.failWhen((path) => {
      if (path.endsWith('/merges') && commitsOf(BRANCH) === X1) mocks.refs.commit(REPO, BRANCH, X2)
      return null
    })
    await expect(startSync(epicId, projectId, token, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED', status: 409 })
    expect(commitsOf(BRANCH)).toBe(X2)
    expect(await containsM2()).toBe(false)
    expect(syncs.docs[0]).toMatchObject({ status: 'failed', openKey: null, message: expect.stringContaining('Nada foi gravado') })
    expect(auxiliaries()).toEqual([])
    mocks.refs.failWhen(null)
    expect(await sync()).toMatchObject({ outcome: 'synced', sync: { targetSha: X2 } })
  })

  it('o GitHub recusa a gravação direta sem a ponta ter mudado: segue por PR', async () => {
    mocks.refs.failWhen((path) => (path === `updateRef:${BRANCH}` ? { code: 'REJECTED', status: 422, message: 'Rule violations' } : null))
    expect(await sync()).toMatchObject({ outcome: 'pull_open', message: expect.stringContaining('protegida') })
    expect(commitsOf(BRANCH)).toBe(X1)
    expect(auxiliaries()).toEqual([])
  })

  it('dois cliques juntos fazem um merge só', async () => {
    const { token } = await review()
    const results = await Promise.allSettled([startSync(epicId, projectId, token, 'dono'), startSync(epicId, projectId, token, 'dono')])
    expect(results.filter((item) => item.status === 'fulfilled').length).toBeGreaterThan(0)
    expect(writes('/merges')).toHaveLength(1)
    expect(syncs.docs).toHaveLength(1)
  })

  it('outro épico com a mesma branch não sincroniza ao mesmo tempo', async () => {
    await EpicBranchSync.create({ openKey: `${REPO}#${BRANCH}`, epicId: 'outro', projectId, repo: REPO, branch: BRANCH, finalBranch: 'main', sourceSha: M2, targetSha: X1, status: 'running', startedAt: new Date(), updatedAt: new Date() } as never)
    expect((await review()).blockers[0]).toContain('em andamento')
    await expect(sync()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BUSY' })
    expect(mocks.refs.writes()).toEqual([])
  })

  it('na prévia do Opex, nada é gravado', async () => {
    const { token } = await review()
    mocks.preview.mockReturnValue(true)
    await expect(startSync(epicId, projectId, token, 'dono')).rejects.toMatchObject({ status: 409 })
    expect(mocks.refs.writes()).toEqual([])
  })
})

describe('resposta perdida e reinício', () => {
  it('o merge chegou, mas a resposta não: conclui sem repetir', async () => {
    mocks.refs.failWhen((path) => (path.endsWith('/merges') ? { code: 'UNAVAILABLE', status: 502, after: true } : null))
    expect(await sync()).toMatchObject({ outcome: 'synced' })
    expect(writes('/merges')).toHaveLength(1)
  })

  it('a branch avançou, mas a resposta não chegou: conclui sem repetir', async () => {
    mocks.refs.failWhen((path) => (path === `updateRef:${BRANCH}` ? { code: 'UNAVAILABLE', status: 502, after: true } : null))
    expect(await sync()).toMatchObject({ outcome: 'synced' })
    expect(writes('updateRef')).toHaveLength(1)
  })

  it('o merge não chegou: fica aberta, e a rotina encerra com o motivo depois do prazo', async () => {
    mocks.refs.failWhen((path) => (path.endsWith('/merges') ? { code: 'UNAVAILABLE', status: 502 } : null))
    await expect(sync()).rejects.toMatchObject({ code: 'EPIC_SYNC_UNCERTAIN' })
    expect(syncs.docs[0]).toMatchObject({ status: 'running' })
    mocks.refs.failWhen(null)
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'running' })
    syncs.docs[0]!.updatedAt = new Date(Date.now() - SYNC_GRACE_MS - 1)
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'failed', openKey: null, message: expect.stringContaining('interrompida') })
    expect(await sync()).toMatchObject({ outcome: 'synced' })
  })

  it('processo caiu depois do merge: a rotina reconhece o resultado', async () => {
    await EpicBranchSync.create({ openKey: `${REPO}#${BRANCH}`, epicId, projectId, repo: REPO, branch: BRANCH, finalBranch: 'main', sourceSha: M2, targetSha: X1, status: 'running', by: 'dono', startedAt: new Date(0), updatedAt: new Date(0) } as never)
    mocks.refs.set(REPO, BRANCH, [M1, X1, M2, sha('merge')])
    await reconcileOpenSyncs()
    expect(syncs.docs[0]).toMatchObject({ status: 'done', resultSha: sha('merge') })
    expect(mocks.refs.writes()).toEqual([])
  })
})

it('telemetria: cada tentativa conta uma vez, com o próprio resultado e sem nomes', async () => {
  telemetry.configure({ enabled: true, sampleRate: 1 })
  telemetry.drain()
  const { token } = await review()
  mocks.refs.commit(REPO, 'main', sha('m3'))
  await startSync(epicId, projectId, token, 'dono').catch(() => null)
  await sync()
  await compareBranches(epicId, projectId)
  const batch = telemetry.drain()
  expect(operationsOf(batch, 'epics.')).toMatchObject({ 'sync.run:ok': 1, 'branches.compare:ok': 1 })
  for (const secret of [REPO, BRANCH, M2, epicId, projectId, 'dono']) expect(JSON.stringify(batch.rollups)).not.toContain(secret)
})
