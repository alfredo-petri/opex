import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/**
 * Fluxo da mesa com a branch de integração do épico (OPE-289): abertura, turnos, varredura do PR e merge, com o GitHub
 * simulado e a rota real.
 */

const mocks = vi.hoisted(() => ({
  prepareHub: vi.fn(),
  publish: vi.fn(),
  publishAgentic: vi.fn(async () => undefined),
  loadCentral: vi.fn(),
  repoForProject: vi.fn(async () => ({ repo: 'org/app', repoUrl: 'https://github.com/org/app' })),
  syncTimer: vi.fn(async () => undefined),
  pumpQueue: vi.fn(async () => undefined),
  recordAudit: vi.fn(async () => undefined),
  runTurn: vi.fn(),
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  getTask: vi.fn(),
  /** Relato da varredura: por que ela agiu ou esperou. */
  step: vi.fn(),
  recordMerge: vi.fn<typeof import('@/features/epics/server/deliveries').recordWorkbenchMerge>(async () => undefined),
  availability: vi.fn(async () => ({ available: true, reason: null })),
  settings: vi.fn(),
  moveTask: vi.fn(async () => undefined),
  blocksAutoMerge: vi.fn(async () => false),
  merge: vi.fn(async (_repo: string, _body: { base: string; head: string; baseSha: string }): Promise<boolean | 'ref-conflict'> => true),
  beforeSend: vi.fn(async () => {}),
}))

vi.unmock('@/features/epics/server/integration/route')
// Métricas dos agentes (OPE-122): o registro dos fatos é mockado (sem banco nem consulta real).
vi.mock('@/features/agent-metrics/server/record', () => ({ recordWorkbenchEvent: vi.fn(async () => undefined), recordPrReviewReplanned: vi.fn(async () => undefined), recordAgentEvent: vi.fn(), recordAgentRun: vi.fn() }))
vi.mock('@/features/agentic/server/developer-memories', () => ({ syncDeveloperMemories: async () => ({ applied: true, section: '' }), withDeveloperMemories: (_sync: unknown, text: string) => text }))
vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(), recordAudit: mocks.recordAudit, AcaoAuditoria: { ATUALIZAR: 'ATUALIZAR', EXCLUIR: 'EXCLUIR', CRIAR: 'CRIAR' } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('@/lib/local-user', () => ({ getLocalUser: () => ({ id: 'local' }) }))
vi.mock('@nandobfer/integracoes/modules/integrations/ia/ai/opencode-client', () => ({
  getOpencodeClient: vi.fn(async () => ({
    session: {
      get: async () => ({ id: 'sess-1', location: { directory: '/home/u/app/worktrees/ope-50' } }),
      create: async () => ({ id: 'sess-1', location: { directory: '/home/u/app' } }),
    },
  })),
}))
vi.mock('@/features/github/client', async () => {
  mocks.refs = (await import('../../helpers/fake-refs')).fakeRefs()
  return mocks.refs.clientMock()
})
vi.mock('@/features/github/merge-ref', () => ({
  prepareMergeRef: async (...args: Parameters<typeof mocks.merge>) => {
    await mocks.beforeSend()
    return () => mocks.merge(...args)
  },
}))
vi.mock('@/lib/db/models/DevTask', async () => ({ DevTask: (mocks.models.task = (await import('../../helpers/memory-model')).memoryModel()) }))
vi.mock('@/lib/db/models/Project', async () => ({ Project: (mocks.models.project = (await import('../../helpers/memory-model')).memoryModel()) }))
vi.mock('@/lib/db/models/Github', async () => ({ GithubIssueLink: (await import('../../helpers/memory-model')).memoryModel() }))
vi.mock('@/features/agentic/server/forks', () => ({ deleteWorkbenchForks: vi.fn(), deleteCentralForks: vi.fn(), handleWorkbenchDone: vi.fn() }))
vi.mock('@/features/agentic/server/files', async (original) => ({ ...await original<typeof import('@/features/agentic/server/files')>(), deleteWorkbenchFiles: vi.fn(async () => undefined) }))
vi.mock('@/features/ai/server/agent-memory-service', () => ({ archiveCentralMemories: vi.fn(async () => true) }))
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: vi.fn(async () => undefined) }))
vi.mock('@/features/epics/server/deliveries', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/features/epics/server/deliveries')>()), recordWorkbenchMerge: mocks.recordMerge, confirmBlockers: vi.fn(async () => undefined) }))
vi.mock('@/features/refinement/server/service', () => ({ refinementSnapshot: vi.fn(async () => null), releaseRefinementSession: vi.fn(async () => undefined) }))
vi.mock('@/lib/db/models/Agentic', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  const workbench = memoryModel()
  const create = workbench.create
  workbench.create = (doc: Record<string, unknown>) => create({ startedAt: new Date(), updatedAt: new Date(), ...doc })
  return { AgenticWorkbench: workbench, AgenticCentral: memoryModel(), AgenticEvent: memoryModel(), AgenticBuild: memoryModel() }
})
vi.mock('@/features/agentic/server/centrals', () => ({
  loadCentral: mocks.loadCentral,
  repoForProject: mocks.repoForProject,
  publishAgentic: mocks.publishAgentic,
  entryColumnForProject: vi.fn(async () => null),
}))
// Registro de atividade real do hub (OPE-266: a corrida da reserva depende dele); o resto é mockado.
vi.mock('@/features/agentic/server/hub', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('@/features/agentic/server/hub')
  return {
  prepareHub: mocks.prepareHub,
  publishWorkbenchEvent: mocks.publish,
  isWorkbenchActive: actual.isWorkbenchActive,
  markWorkbenchActive: actual.markWorkbenchActive,
  tryMarkWorkbenchActive: actual.tryMarkWorkbenchActive,
  clearWorkbenchActive: actual.clearWorkbenchActive,
  abortWorkbenchRun: vi.fn(),
  dropWorkbenchEvents: vi.fn(),
  flushWorkbenchEvents: vi.fn(async () => undefined),
  subscribeWorkbench: vi.fn(),
  listWorkbenchEvents: vi.fn(),
  }
})
vi.mock('@/features/agentic/server/log', () => ({ centralLogger: () => ({ info: vi.fn(), step: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))
vi.mock('@/features/agentic/server/ports', () => ({ releasePreviewPort: vi.fn(async () => undefined), allocatePreviewPort: vi.fn(), waitForPreview: vi.fn() }))
vi.mock('@/features/agentic/server/timer-sync', () => ({ syncWorkbenchTimer: mocks.syncTimer, accumulateWorkPeriodUsage: vi.fn(), closeOrphanWorkPeriods: vi.fn(async () => 0) }))
vi.mock('@/features/agentic/server/session-cleanup', () => ({ deleteWorkbenchSession: vi.fn(async () => true), flushPendingSessionDeletions: vi.fn(async () => true) }))
vi.mock('@/features/agentic/server/queue', () => ({ pumpCentralQueue: mocks.pumpQueue }))
vi.mock('@/features/agentic/server/settings', () => ({ loadAgenticSettings: mocks.settings, agenticAvailability: mocks.availability }))
vi.mock('@/features/agentic/server/runner', () => ({ runAgentTurn: mocks.runTurn }))
vi.mock('@/features/tasks/server/service', () => ({ getTask: mocks.getTask, moveTask: mocks.moveTask }))
vi.mock('@/features/ai/task-context-prompt', () => ({ buildTaskContextPrompt: vi.fn(() => 'tarefa') }))
// Varredura real dos PRs (OPE-266): revisão automática, relato e agenda mockados.
vi.mock('@/features/pr-review/server/gate', () => ({
  loadPrReviewGate: async () => ({ replan: () => ({ allowed: true, reason: null }), blocksAutoMerge: mocks.blocksAutoMerge, reviewStatus: async () => ({ enabled: true, state: 'running', verdict: null }) }),
}))
vi.mock('@/features/agentic/server/pr-watch-schedule', () => ({ loadPrWatchSchedule: async () => null }))
vi.mock('@/features/agentic/server/pr-watch-report', () => ({ startPrWatchReport: async () => ({ step: mocks.step, finish: vi.fn(async () => undefined), fail: vi.fn(async () => undefined) }) }))
// Sem espera real entre as leituras do estado de merge (GitHub calculando).
vi.mock('@/features/agentic/server/pull-merge-state', async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import('@/features/agentic/server/pull-merge-state')
  return { ...actual, readPullMergeState: (repo: string, number: number) => actual.readPullMergeState(repo, number, { delayMs: 0 }) }
})

import { AgenticCentral, AgenticEvent, AgenticWorkbench, type IAgenticWorkbench } from '@/lib/db/models/Agentic'
import { Epic, TaskDelivery, TaskDependency, type IEpic } from '@/lib/db/models/Epic'
import type { GitRoute } from '@/features/agentic/git-route'
import { watchPullRequests } from '@/features/agentic/server/pr-watch'
import { defaultCentralConfig, DEFAULT_AGENTIC_SETTINGS } from '@/features/agentic/schemas'
import { deleteWorkbench, handlePrAutoMerge, handlePrMerged, implement, interrupt, reconnect, reopen, retry, setWorkbenchStage, startPendingTurn, startWorkbench } from '@/features/agentic/server/workflow'
import { integrationOf } from '../../helpers/epic-integration'

const benches = AgenticWorkbench as unknown as MemoryModel
const centrals = AgenticCentral as unknown as MemoryModel
const epics = Epic as unknown as MemoryModel
const REPO = 'org/app'
const BRANCH = 'epic/x'

let taskId = ''
let projectId = ''

const bench = () => benches.docs[0] as unknown as IAgenticWorkbench
const epic = () => epics.docs[0] as unknown as IEpic
const route = (): GitRoute => ({ mode: 'isolated', epicId: 'e1', integrationId: `int-${BRANCH}`, repo: REPO, base: BRANCH, target: BRANCH, finalTarget: 'main', baseSha: null, at: new Date() })
const turns = () => mocks.runTurn.mock.calls.map(([, request]) => request as { stage: string; text: string })
const succeeded = (text = '```json\n{"ok": true}\n```') => ({ outcome: 'succeeded', text, message: null, costUsd: 0, durationMs: 1 })
const pull = (base: string, fields: Record<string, unknown> = {}) => mocks.refs.pull(REPO, 7, { state: 'open', merged: false, merged_at: null, merge_commit_sha: 'test-merge', mergeable: true, mergeable_state: 'clean', draft: false, base: { ref: base, sha: mocks.refs.head(REPO, base) }, head: { ref: 'feat/ope-2', sha: 'h1' }, ...fields })
/** CI do commit do PR: o GitHub simulado devolve as verificações dadas. */
const steps = () => mocks.step.mock.calls.map(([text]) => String(text)).join('\n')
const checks = (...conclusions: (string | null)[]) => mocks.refs.checks(REPO, 'h1', conclusions.map((conclusion, index) => ({ id: index + 1, name: `Vitest ${index}`, status: conclusion ? 'completed' : 'in_progress', conclusion })))
const open = (fields: Record<string, unknown> = {}) =>
  benches.create({ centralId: 'c1', taskId, taskCode: 'OPE-2', taskTitle: 'Tela', stage: 'pr_open', runState: 'idle', sessionId: 'sess-1', sessionDirectory: '/home/u/app', branch: 'feat/ope-2', worktreePath: '/home/u/app/worktrees/ope-50', pr: { number: 7, url: 'https://github.com/org/app/pull/7', state: 'open', lastReviewId: 0, lastCommentId: 0, closedNotified: false }, pendingSessionDeletions: [], plans: [{ version: 1, text: '# Plano', feedback: null, createdAt: new Date() }], gitRoute: route(), ...fields })

beforeEach(async () => {
  vi.clearAllMocks()
  for (const model of [benches, centrals, epics, TaskDelivery as unknown as MemoryModel, TaskDependency as unknown as MemoryModel, ...Object.values(mocks.models)]) model.docs.length = 0
  mocks.refs.reset()
  mocks.refs.set(REPO, 'main', ['app-m1', 'app-m2'])
  mocks.refs.set(REPO, BRANCH, ['app-m1', 'app-m2', 'x1'])
  projectId = String((await mocks.models.project!.create({ name: 'App', repo: REPO }))._id)
  taskId = String((await mocks.models.task!.create({ code: 'OPE-2', projectId, epicId: 'e1', taskType: 'feature' }))._id)
  await epics.create({ taskId: 'e1', status: 'active', integrations: [integrationOf(projectId, REPO, BRANCH)] })
  const base = defaultCentralConfig('/home/u/app')
  const config = { ...base, git: { ...base.git, autoMerge: true }, cleanup: { teardownEnvironment: false, removeWorktree: false, deleteBranch: false } }
  await centrals.create({ _id: 'c1', projectId, config })
  mocks.loadCentral.mockResolvedValue({ doc: { projectName: 'App', projectId }, config })
  mocks.settings.mockResolvedValue({ settings: DEFAULT_AGENTIC_SETTINGS })
  mocks.getTask.mockResolvedValue({ id: taskId, code: 'OPE-2', title: 'Tela', columnId: 'todo', project: { id: projectId }, epicId: 'e1', agenticFlow: null, taskType: 'feature', pluginTarget: null })
  mocks.runTurn.mockResolvedValue(succeeded())
})

describe('abertura', () => {
  it('a fila da prévia cria a mesa avulsa e preserva a retomada isolada do original', async () => {
    const { pumpCentralQueue } = await vi.importActual<typeof import('@/features/agentic/server/queue')>('@/features/agentic/server/queue')
    const centralId = 'c0000000000000000000000a'
    const config = { ...defaultCentralConfig('/home/u/app'), maxConcurrent: 1 }
    config.columns = { ...config.columns, inheritQueue: false, queue: 'fila' }
    await centrals.create({ _id: centralId, projectId, config })
    mocks.loadCentral.mockResolvedValue({ doc: { projectName: 'App', projectId }, config })
    const pendingTurn = { action: 'implement', stage: 'implementing', fromStage: 'plan_review', text: 'Plano', queuedAt: new Date(1) }
    await open({ centralId, stage: 'plan_review', pendingTurn, pr: null })
    const task = { code: 'OPE-3', title: 'Avulsa', columnId: 'fila', projectId, epicId: null, taskType: 'feature' }
    const id = String((await mocks.models.task!.create(task))._id)
    mocks.getTask.mockResolvedValue({ ...task, id, project: { id: projectId }, agenticFlow: null, pluginTarget: null })
    vi.stubEnv('OPEX_PREVIEW', '1')
    try {
      await pumpCentralQueue(centralId)
      expect(benches.docs).toHaveLength(2)
      expect(benches.docs[1]).toMatchObject({ centralId, taskId: id, gitRoute: null })
      await vi.waitFor(() => expect(mocks.runTurn).toHaveBeenCalledTimes(1))
      expect(bench()).toMatchObject({ stage: 'plan_review', pendingTurn, gitRoute: { mode: 'isolated', target: BRANCH } })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('prévia compartilhada não abre nem executa mesa isolada do original', async () => {
    vi.stubEnv('OPEX_PREVIEW', '1')
    try {
      await expect(startWorkbench('c1', taskId)).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
      expect(benches.docs).toHaveLength(0)
      await open({ stage: 'plan_review', pr: null })
      await expect(implement(String(bench()._id))).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
      expect(mocks.runTurn).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('recusa abertura manual durante a limpeza da central', async () => {
    mocks.loadCentral.mockResolvedValue({ doc: { projectId, projectName: 'App', deletion: { phase: 'cleaning' } }, config: defaultCentralConfig('/home/u/app') })
    await expect(startWorkbench('c1', taskId)).rejects.toMatchObject({ code: 'CENTRAL_DELETING' })
    expect(benches.docs).toHaveLength(0)
  })

  it('grava a rota com a mesa e o plano já nasce sobre a branch do épico', async () => {
    const dto = await startWorkbench('c1', taskId)
    expect(bench().gitRoute).toMatchObject({ mode: 'isolated', base: BRANCH, target: BRANCH, finalTarget: 'main' })
    expect(dto.route).toEqual({ mode: 'isolated', base: BRANCH, target: BRANCH, finalTarget: 'main' })
    await vi.waitFor(() => expect(turns()[0]!.text).toContain(`origin/${BRANCH}`))
  })

  it('branch removida: nenhuma mesa é criada, nem com outra branch', async () => {
    mocks.refs.remove(REPO, BRANCH)
    await expect(startWorkbench('c1', taskId)).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    expect(benches.docs).toHaveLength(0)
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })
})

describe('turnos da mesa aberta', () => {
  it('a implementação parte da branch do épico e grava o commit de origem', async () => {
    await open({ stage: 'plan_review', pr: null })
    await implement(String(bench()._id))
    await vi.waitFor(() => expect(turns()[0]!.text).toContain(`origin/${BRANCH}`))
    expect(bench().gitRoute!.baseSha).toBe('x1')
  })

  it('branch removida antes de implementar: o turno não começa e a mesa continua onde estava', async () => {
    await open({ stage: 'plan_review', pr: null })
    mocks.refs.remove(REPO, BRANCH)
    await expect(implement(String(bench()._id))).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE' })
    expect(bench()).toMatchObject({ stage: 'plan_review', runState: 'idle' })
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('trocar a branch do épico não redireciona a mesa aberta', async () => {
    await open({ stage: 'plan_review', pr: null })
    epic().integrations = [{ ...epic().integrations![0]!, state: 'retired' }, integrationOf(projectId, REPO, 'epic/y')]
    await implement(String(bench()._id))
    await vi.waitFor(() => expect(turns()[0]!.text).toContain(`origin/${BRANCH}`))
    expect(turns()[0]!.text).not.toContain('epic/y')
  })
})

describe('varredura do PR', () => {
  it('PR redirecionado para main nunca é mergeado sozinho', async () => {
    await open()
    pull('main')
    checks('success')
    await watchPullRequests()
    await watchPullRequests()
    expect(steps()).toContain(`o destino desta mesa é ${BRANCH}`)
    expect(bench().stage).toBe('pr_open')
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('PR com conflito ou CI com falha, mas com outro destino, também não é tocado', async () => {
    await open()
    pull('main', { mergeable: false, mergeable_state: 'dirty' })
    checks('failure')
    await watchPullRequests()
    expect(steps()).toContain(`o destino desta mesa é ${BRANCH}`)
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('só envia o SHA aprovado à integração e aguarda o GitHub confirmar o PR', async () => {
    await open()
    pull(BRANCH)
    checks(null)
    await watchPullRequests()
    expect(steps()).toContain('aguardando as verificações (CI) deste commit')
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.runTurn).not.toHaveBeenCalled()
    checks('success')
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledWith(REPO, expect.objectContaining({ base: BRANCH, baseSha: 'x1', head: 'h1' }))
    expect(mocks.runTurn).not.toHaveBeenCalled()
    expect(bench().stage).toBe('pr_open')
    pull(BRANCH, { merged: true, state: 'closed', merge_commit_sha: 'merge7' })
    await watchPullRequests()
    expect(mocks.recordMerge).toHaveBeenCalledWith(taskId, expect.objectContaining({ mergeCommitSha: 'merge7', baseRef: BRANCH }), expect.anything())
  })

  it('trocar o destino durante a escrita não redireciona o merge para main', async () => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.merge.mockImplementationOnce(async (_path, body) => {
      pull('main')
      mocks.refs.commit(REPO, body.base, body.head, 'merge7')
      return true
    })
    await watchPullRequests()
    expect(mocks.refs.head(REPO, BRANCH)).toBe('merge7')
    expect(mocks.refs.head(REPO, 'main')).toBe('app-m2')
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('com a automação desligada informa destino, merge manual e pendências de revisão e CI', async () => {
    const config = defaultCentralConfig('/home/u/app')
    await centrals.updateOne({ _id: 'c1' }, { $set: { config } })
    await open()
    pull(BRANCH)
    checks(null)
    mocks.blocksAutoMerge.mockResolvedValueOnce(true)
    await watchPullRequests()
    expect(steps()).toContain(`Merge manual necessário: confira o destino ${BRANCH}`)
    expect(steps()).toContain('aguardando a revisão automática')
    expect(steps()).toContain('aguardando as verificações')
    expect(steps()).not.toContain('Merge automático')
    checks('success')
    await watchPullRequests()
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('com a automação ligada aguarda a revisão sem prometer merge pelo agente', async () => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.blocksAutoMerge.mockResolvedValueOnce(true)
    await watchPullRequests()
    expect(steps()).toContain(`Destino do merge: ${BRANCH}`)
    expect(steps()).toContain('aguardando a revisão automática')
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('recusa do GitHub não aciona o agente nem conclui a entrega', async () => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.merge.mockResolvedValueOnce(false)
    await watchPullRequests()
    expect(steps()).toContain(`Merge manual necessário: confira o destino ${BRANCH}`)
    expect(steps()).toContain('exigir merge pelo PR')
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledTimes(1)
    expect(bench().stage).toBe('pr_open')
    expect(mocks.runTurn).not.toHaveBeenCalled()
    expect(mocks.recordMerge).not.toHaveBeenCalled()
  })

  it.each(['início', 'envio'])('central desativada no %s impede a escrita com autoMerge ligado', async (when) => {
    await open()
    pull(BRANCH)
    checks('success')
    const disable = async () => {
      const { config } = await mocks.loadCentral()
      mocks.loadCentral.mockResolvedValue({ doc: { projectId }, config: { ...config, enabled: false } })
    }
    if (when === 'início') await disable()
    else mocks.beforeSend.mockImplementationOnce(disable)
    await watchPullRequests()
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(bench().turnClaim ?? null).toBeNull()
  })

  it('desativação entre leitura e reserva do envio impede o merge', async () => {
    await open()
    pull(BRANCH)
    checks('success')
    const write = benches.updateOne
    const spy = vi.spyOn(benches, 'updateOne').mockImplementation(async (filter, change, ...rest) => {
      if (JSON.stringify(change).includes('"sendingMerge":true')) {
        const { config } = await mocks.loadCentral()
        mocks.loadCentral.mockResolvedValue({ doc: { projectId }, config: { ...config, enabled: false } })
      }
      return write(filter, change, ...rest)
    })
    try {
      await watchPullRequests()
      expect(mocks.merge).not.toHaveBeenCalled()
      expect(bench().turnClaim).toBeNull()
      expect((await mocks.loadCentral()).config.enabled).toBe(false)
    } finally { spy.mockRestore() }
  })

  it.each(['avanço', 'reescrita', 'incerto', 'proteção'])('após %s só repete com recusa da ref e avanço comprovado', async scenario => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.merge.mockImplementationOnce(async () => {
      if (scenario === 'reescrita') mocks.refs.set(REPO, BRANCH, ['outra'])
      else mocks.refs.commit(REPO, BRANCH, 'x2')
      if (scenario === 'incerto') throw new Error('timeout')
      return scenario === 'proteção' ? false : 'ref-conflict'
    })
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledTimes(1)
    expect(Boolean(bench().pr?.manualMergeRequired)).toBe(scenario !== 'avanço')
    pull(BRANCH)
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledTimes(scenario === 'avanço' ? 2 : 1)
    if (scenario === 'avanço') expect(mocks.merge).toHaveBeenLastCalledWith(REPO, expect.objectContaining({ baseSha: 'x2' }))
  })

  it.each(['varredura', 'reserva'])('destino final em colisão na %s mantém PR e rota sem merge', async when => {
    await open()
    pull(BRANCH)
    checks('success')
    const { config } = await mocks.loadCentral()
    const collision = { ...config, git: { ...config.git, prTargetBranch: BRANCH } }
    if (when === 'varredura') await centrals.updateOne({ _id: 'c1' }, { $set: { config: collision } })
    else mocks.beforeSend.mockImplementationOnce(async () => {
      mocks.loadCentral.mockResolvedValue({ doc: { projectId }, config: collision })
    })
    await watchPullRequests()
    expect(steps()).toContain('Corrija o destino final na central')
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(bench()).toMatchObject({ stage: 'pr_open', gitRoute: { target: BRANCH, finalTarget: 'main' }, pr: { number: 7, state: 'open' } })
  })

  it('após recusa e 503, ponta inalterada encerra a espera e orienta merge manual sem reenviar', async () => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.merge.mockImplementationOnce(async () => {
      mocks.refs.failWhen(path => path.includes('/ref/') ? { code: 'UNAVAILABLE', status: 503 } : null)
      return 'ref-conflict'
    })
    await watchPullRequests()
    expect(bench().pr?.pendingAdvanceFrom).toBe('x1')
    expect(bench().pr?.manualMergeRequired).not.toBe(true)
    mocks.refs.failWhen(null)
    await watchPullRequests()
    expect(bench().pr).toMatchObject({ state: 'open', pendingAdvanceFrom: null, manualMergeRequired: true })
    expect(steps()).toContain(`Merge manual necessário: confira o destino ${BRANCH}`)
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledTimes(1)
  })

  it.each(['ref', 'compare'])('503 na consulta de %s após recusa da ref aguarda avanço comprovado e CI verde', async operation => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.merge.mockImplementationOnce(async () => {
      mocks.refs.commit(REPO, BRANCH, 'x2')
      mocks.refs.failWhen(path => path.includes(`/${operation}/`) ? { code: 'UNAVAILABLE', status: 503 } : null)
      return 'ref-conflict'
    })
    await watchPullRequests()
    expect(bench().pr?.pendingAdvanceFrom).toBe('x1')
    expect(bench().pr?.manualMergeRequired).not.toBe(true)
    mocks.refs.failWhen(null)
    pull(BRANCH)
    checks(null)
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledTimes(1)
    checks('success')
    await watchPullRequests()
    expect(mocks.merge).toHaveBeenCalledTimes(2)
    expect(bench().pr?.pendingAdvanceFrom).toBeNull()
    expect(mocks.merge).toHaveBeenLastCalledWith(REPO, expect.objectContaining({ baseSha: 'x2' }))
  })

  it('exclusão durante a conferência cancela a escrita reservada', async () => {
    await open()
    mocks.refs.github.addPr(REPO, { number: 7, baseRef: BRANCH, state: 'OPEN' })
    pull(BRANCH)
    checks('success')
    const id = String(bench()._id)
    mocks.beforeSend.mockImplementationOnce(async () => { await deleteWorkbench(id) })
    await watchPullRequests()
    expect(benches.docs).toHaveLength(0)
    expect(mocks.merge).not.toHaveBeenCalled()
  })

  it('exclusão durante o envio aguarda o fim do merge', async () => {
    await open()
    mocks.refs.github.addPr(REPO, { number: 7, baseRef: BRANCH, state: 'OPEN' })
    pull(BRANCH)
    checks('success')
    const id = String(bench()._id)
    let refusal: unknown
    let stage: unknown
    let stop: unknown
    mocks.merge.mockImplementationOnce(async () => {
      stage = await setWorkbenchStage(id, { stage: 'changes_requested', reason: 'Alterar o pedido' }).catch(error => error)
      stop = await interrupt(id).catch(error => error)
      refusal = await deleteWorkbench(id).catch(error => error)
      return true
    })
    await watchPullRequests()
    expect(refusal).toMatchObject({ code: 'WORKBENCH_MERGE_SENDING' })
    expect(stage).toMatchObject({ code: 'WORKBENCH_MERGE_SENDING' })
    expect(stop).toMatchObject({ code: 'WORKBENCH_MERGE_SENDING' })
    expect(bench().stage).toBe('pr_open')
    expect(bench().deletionRequestedAt ?? null).toBeNull()
    await expect(deleteWorkbench(id)).resolves.toEqual({ deleted: true })
  })

  it('troca da base após a conferência não dispara merge nem reserva um turno', async () => {
    await open()
    pull(BRANCH)
    checks('success')
    mocks.blocksAutoMerge.mockImplementationOnce(async () => {
      pull('main')
      return false
    })
    await watchPullRequests()
    expect(mocks.blocksAutoMerge).toHaveBeenCalled()
    expect(mocks.merge).not.toHaveBeenCalled()
    await watchPullRequests()
    expect(steps()).toContain(`o destino desta mesa é ${BRANCH}`)
    expect(bench().stage).toBe('pr_open')
    expect(bench().pendingTurn ?? null).toBeNull()
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('sem verificações, só envia o merge na segunda varredura do mesmo SHA', async () => {
    await open()
    pull(BRANCH)
    await watchPullRequests()
    expect(steps()).toContain('Nenhuma verificação (CI) neste commit')
    expect(mocks.runTurn).not.toHaveBeenCalled()
    pull(BRANCH, { head: { ref: 'feat/ope-2', sha: 'h2' } })
    await watchPullRequests()
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.runTurn).not.toHaveBeenCalled()
    await watchPullRequests()
    expect(steps()).toContain('Nenhuma verificação (CI) neste commit.')
    expect(mocks.merge).toHaveBeenCalledWith(REPO, expect.objectContaining({ base: BRANCH, head: 'h2' }))
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('sem branch de integração, o merge continua como antes: não espera a segunda varredura', async () => {
    await open({ gitRoute: null })
    pull('main')
    await watchPullRequests()
    await vi.waitFor(() => expect(turns()[0]).toMatchObject({ stage: 'merging_pr' }))
  })
})

describe('repositório e PR da mesa', () => {
  it('o projeto que trocou de repositório não leva a mesa aberta junto', async () => {
    mocks.repoForProject.mockResolvedValue({ repo: 'org/outro', repoUrl: 'https://github.com/org/outro' })
    try {
      await open({ stage: 'plan_review', pr: null })
      await implement(String(bench()._id))
      await vi.waitFor(() => expect(turns()).not.toHaveLength(0))
      expect(turns()[0]!.text).not.toContain('org/outro')
      expect(mocks.refs.calls.filter((call) => call.path.includes('org/outro'))).toEqual([])
    } finally {
      mocks.repoForProject.mockResolvedValue({ repo: REPO, repoUrl: `https://github.com/${REPO}` })
    }
  })

  it.each([
    ['outro destino', { base: { ref: 'main' } }, 'aponta para main'],
    ['outra branch de origem', { head: { ref: 'feat/alheia', sha: 'h1' } }, 'sai da branch feat/alheia'],
  ])('voltar à abertura do PR com %s não publica nem comenta', async (_, fields, message) => {
    await open({ stage: 'opening_pr', runState: 'failed', lastStage: 'opening_pr', lastPrompt: { stage: 'opening_pr', text: 'abra' } })
    pull(BRANCH, fields)
    await expect(retry(String(bench()._id))).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE', message: expect.stringContaining(message) })
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('PR de outro repositório também é recusado, sem consultar o repositório alheio', async () => {
    await open({ stage: 'opening_pr', runState: 'failed', lastStage: 'opening_pr', lastPrompt: { stage: 'opening_pr', text: 'abra' }, pr: { number: 7, url: 'https://github.com/org/outro/pull/7', state: 'open', lastReviewId: 0, lastCommentId: 0, closedNotified: false } })
    await expect(retry(String(bench()._id))).rejects.toMatchObject({ message: expect.stringContaining('org/outro') })
    expect(mocks.refs.calls.filter((call) => call.path.includes('org/outro'))).toEqual([])
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('antes do primeiro push também confere os PRs manuais, inclusive um segundo PR fora da rota', async () => {
    await open({ pr: null, stage: 'opening_pr', runState: 'failed', lastStage: 'opening_pr', lastPrompt: { stage: 'opening_pr', text: 'abra' } })
    pull(BRANCH)
    mocks.refs.pull(REPO, 8, { state: 'open', head: { ref: 'feat/ope-2' }, base: { ref: 'main' } })
    await expect(retry(String(bench()._id))).rejects.toMatchObject({ code: 'EPIC_ROUTE_UNAVAILABLE', message: expect.stringContaining('aponta para main') })
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('com o PR certo, a etapa segue', async () => {
    await open({ stage: 'opening_pr', runState: 'failed', lastStage: 'opening_pr', lastPrompt: { stage: 'opening_pr', text: 'abra' } })
    pull(BRANCH)
    await retry(String(bench()._id))
    await vi.waitFor(() => expect(turns()[0]).toMatchObject({ stage: 'opening_pr' }))
  })
})

describe('merge', () => {
  const completed = async (centralId = 'c1') => {
    await open({ centralId, stage: 'done', completedAt: new Date(), pastPrs: [], pr: { number: 7, url: `https://github.com/${REPO}/pull/7`, state: 'merged', baseRef: BRANCH, mergeCommitSha: 'sha7', mergedAt: new Date() } })
    await mocks.models.task!.updateOne({ _id: taskId }, { $set: { epicId: null } })
    return String(bench()._id)
  }

  it.each([false, true])('reabertura após desvínculo preserva o PR antes de trocar a rota (fila: %s)', async (queued) => {
    const id = await completed()
    const gate = await vi.importActual<typeof import('@/features/epics/server/gate')>('@/features/epics/server/gate')
    const outside = String((await mocks.models.task!.create({ projectId, code: 'OPE-9', epicId: null, taskType: 'feature' }))._id)
    await TaskDependency.create({ taskId: outside, blockerKey: `task:${taskId}`, exception: null, parked: null })
    if (queued) {
      await open({ taskId: 'outra', pendingTurn: { queuedAt: new Date() } })
      await reopen(id, 'Ajustar')
      benches.docs.pop()
      expect(bench().pendingTurn?.action).toBe('reopen')
    }
    const attempt = () => queued ? startPendingTurn(id) : reopen(id, 'Ajustar')
    const write = vi.spyOn(TaskDelivery as unknown as MemoryModel, 'updateOne').mockRejectedValueOnce(new Error('falha'))
    if (queued) await expect(attempt()).resolves.toBe('dropped')
    else await expect(attempt()).rejects.toMatchObject({ code: 'EPIC_DELIVERY_NOT_SAVED' })
    write.mockRestore()
    expect(bench()).toMatchObject({ stage: 'done', gitRoute: { target: BRANCH }, pr: { number: 7 }, pastPrs: [] })
    await reopen(id, 'Ajustar')
    expect(bench()).toMatchObject({ gitRoute: null, pr: null, pastPrs: [{ number: 7 }], pendingTurn: null })
    expect(await TaskDelivery.findOne({ key: `task:${taskId}` }).lean()).toMatchObject({ prs: [{ mergeSha: 'sha7' }], evidence: { routes: [{ target: BRANCH }] } })
    await expect(gate.assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
  })

  it('reabertura durante a preservação impede a limpeza de forks, eventos e arquivos da central', async () => {
    const { deleteCentral } = await vi.importActual<typeof import('@/features/agentic/server/centrals')>('@/features/agentic/server/centrals')
    const deliveries = await import('@/features/epics/server/deliveries')
    const forks = await import('@/features/agentic/server/forks')
    const files = vi.spyOn(await import('@/features/agentic/server/files'), 'deleteWorkbenchFiles')
    const centralId = 'c0000000000000000000000a'
    await centrals.create({ _id: centralId, projectId, config: defaultCentralConfig('/home/u/app') })
    const id = await completed(centralId)
    await AgenticEvent.create({ workbenchId: id, seq: 1 })
    const preserve = deliveries.preserveWorkbenchDelivery
    const spy = vi.spyOn(deliveries, 'preserveWorkbenchDelivery').mockImplementationOnce(async (item) => {
      await reopen(id, 'Ajustar')
      await preserve(item)
    })
    await expect(deleteCentral(centralId, 'local')).rejects.toMatchObject({ code: 'CENTRAL_IN_USE' })
    spy.mockRestore()
    expect(bench().stage).not.toBe('done')
    expect(forks.deleteCentralForks).not.toHaveBeenCalled()
    expect(await AgenticEvent.exists({ workbenchId: id })).toBeTruthy()
    expect(files).not.toHaveBeenCalled()
    files.mockRestore()
  })

  it.each(['MERGED', 'OPEN', 'CLOSED'] as const)('excluir antes da varredura preserva o PR %s e mantém a avulsa bloqueada', async (state) => {
    const gate = await vi.importActual<typeof import('@/features/epics/server/gate')>('@/features/epics/server/gate')
    const { refreshDeliveries } = await import('@/features/epics/server/deliveries')
    const outside = String((await mocks.models.task!.create({ projectId, code: 'OPE-9', epicId: null, taskType: 'feature' }))._id)
    const key = `task:${taskId}`
    await TaskDependency.create({ taskId: outside, blockerKey: key, exception: null, parked: null })
    await open()
    const id = String(bench()._id)
    await mocks.models.task!.updateOne({ _id: taskId }, { $set: { epicId: null } })
    mocks.refs.github.addPr(REPO, { number: 7, baseRef: BRANCH, state })
    await expect(deleteWorkbench(id)).resolves.toEqual({ deleted: true })
    expect(benches.docs).toHaveLength(0)
    expect(await TaskDelivery.findOne({ key }).lean()).toMatchObject({ prs: [{ state: state.toLowerCase() }], evidence: { routes: [{ target: BRANCH }] } })
    await expect(gate.assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.github.addPr(REPO, { number: 7, baseRef: BRANCH, state: 'MERGED' })
    mocks.refs.commit(REPO, BRANCH, 'sha7')
    mocks.refs.squash(REPO, 32, BRANCH, 'main')
    await refreshDeliveries([key])
    await expect(gate.assertTaskStartable(outside)).resolves.toBeUndefined()
  })

  it('PR indisponível no GitHub mantém a mesa para nova tentativa', async () => {
    await open()
    await expect(deleteWorkbench(String(bench()._id))).rejects.toMatchObject({ status: 409 })
    expect(bench()).toMatchObject({ runState: 'failed', error: expect.stringContaining('org/app#7') })
  })

  it('falha atrasada do PR preserva a nova reabertura sem publicar aviso', async () => {
    const pending = { action: 'reopen', stage: 'planning', fromStage: 'done', reopen: true, feedback: 'Antigo', text: 'Plano', queuedAt: new Date(1) }
    await open({ stage: 'done', pendingTurn: pending })
    const id = String(bench()._id)
    const next = { ...pending, queuedAt: new Date(2), feedback: 'Novo' }
    const deliveries = await import('@/features/epics/server/deliveries')
    const preserve = deliveries.preserveWorkbenchDelivery
    const spy = vi.spyOn(deliveries, 'preserveWorkbenchDelivery').mockImplementationOnce(async item => {
      await benches.updateOne({ _id: id }, { $set: { pendingTurn: next } })
      return preserve(item)
    })
    try {
      await expect(startPendingTurn(id)).resolves.toBe('dropped')
      expect(spy).toHaveBeenCalled()
      expect(bench().pendingTurn).toEqual(next)
      expect(mocks.publish).not.toHaveBeenCalledWith(id, expect.objectContaining({ type: 'notice' }))
    } finally {
      spy.mockRestore()
    }
  })

  it('a fila real retira a reabertura com PR inacessível e inicia a próxima na mesma vaga', async () => {
    const { pumpCentralQueue } = await vi.importActual<typeof import('@/features/agentic/server/queue')>('@/features/agentic/server/queue')
    const centralId = 'c0000000000000000000000a'
    await centrals.create({ _id: centralId, projectId, config: { ...defaultCentralConfig('/home/u/app'), maxConcurrent: 1 } })
    const pending = { action: 'reopen', stage: 'planning', fromStage: 'done', reopen: true, feedback: 'Corrigir tela', text: 'Plano', queuedAt: new Date(1) }
    await open({ centralId, stage: 'done', pendingTurn: pending })
    await open({ centralId, stage: 'done', taskId: 'outra', pr: null, gitRoute: null, pendingTurn: { ...pending, queuedAt: new Date(2) } })
    await pumpCentralQueue(centralId)
    expect(bench()).toMatchObject({ stage: 'done', pendingTurn: null, pr: { number: 7 }, gitRoute: { target: BRANCH } })
    expect(mocks.publish).toHaveBeenCalledWith(String(bench()._id), expect.objectContaining({ message: expect.stringMatching(/app#7.*Corrigir tela/) }))
    expect(benches.docs[1]).toMatchObject({ pendingTurn: null })
    expect(benches.docs[1]!.stage).not.toBe('done')
    await vi.waitFor(() => expect(mocks.runTurn).toHaveBeenCalledTimes(1))
  })

  it.each(['reabrir', 'excluir'])('recupera reserva interrompida antes da limpeza ao %s e impede o executor antigo', async (action) => {
    const { deleteCentral } = await vi.importActual<typeof import('@/features/agentic/server/centrals')>('@/features/agentic/server/centrals')
    const centralId = 'c0000000000000000000000a'
    await centrals.create({ _id: centralId, projectId, config: defaultCentralConfig('/home/u/app'), deletion: { id: 'anterior', phase: 'reserving', at: new Date(0) } })
    const id = await completed(centralId)
    await benches.updateOne({ _id: id }, { $set: { centralDeletionId: 'anterior' } })
    if (action === 'reabrir') {
      await reopen(id, 'Ajustar')
      expect(bench().stage).not.toBe('done')
    } else {
      await deleteCentral(centralId, 'local')
      expect(benches.docs).toHaveLength(0)
    }
    expect((await centrals.updateOne({ _id: centralId, 'deletion.id': 'anterior', 'deletion.phase': 'reserving' }, { $set: { 'deletion.phase': 'cleaning' } })).matchedCount).toBe(0)
  })

  it('a limpeza interrompida bloqueia reabertura e permite retomar a exclusão', async () => {
    const { deleteCentral } = await vi.importActual<typeof import('@/features/agentic/server/centrals')>('@/features/agentic/server/centrals')
    const forks = await import('@/features/agentic/server/forks')
    const centralId = 'c0000000000000000000000a'
    await centrals.create({ _id: centralId, projectId, config: defaultCentralConfig('/home/u/app') })
    const id = await completed(centralId)
    vi.mocked(forks.deleteCentralForks).mockImplementationOnce(async () => {
      await expect(reopen(id, 'Ajustar')).rejects.toMatchObject({ code: 'WORKBENCH_BUSY' })
      throw new Error('limpeza pendente')
    })
    await expect(deleteCentral(centralId, 'local')).rejects.toThrow('limpeza pendente')
    expect(bench()).toMatchObject({ stage: 'done', centralDeletionId: expect.any(String) })
    await expect(reopen(id, 'Ajustar')).rejects.toMatchObject({ code: 'WORKBENCH_BUSY' })
    await deleteCentral(centralId, 'local')
    expect(benches.docs).toHaveLength(0)
  })

  it('exclusão da central preserva o merge e mantém o lote inteiro em caso de falha', async () => {
    const { deleteCentral } = await vi.importActual<typeof import('@/features/agentic/server/centrals')>('@/features/agentic/server/centrals')
    const gate = await vi.importActual<typeof import('@/features/epics/server/gate')>('@/features/epics/server/gate')
    const outside = String((await mocks.models.task!.create({ projectId, code: 'OPE-9', epicId: null, taskType: 'feature' }))._id)
    await TaskDependency.create({ taskId: outside, blockerKey: `task:${taskId}`, exception: null, parked: null })
    const centralId = 'c0000000000000000000000a'
    centrals.docs.length = 0
    await centrals.create({ _id: centralId, projectId, config: defaultCentralConfig('/home/u/app') })
    await open({ centralId, stage: 'done', taskId: 'outra', gitRoute: null })
    await open({ centralId, stage: 'done', pr: { number: 7, url: `https://github.com/${REPO}/pull/7`, state: 'merged', baseRef: BRANCH, mergeCommitSha: 'sha7', mergedAt: new Date() } })
    await mocks.models.task!.updateOne({ _id: taskId }, { $set: { epicId: null } })
    const write = vi.spyOn(TaskDelivery as unknown as MemoryModel, 'updateOne').mockRejectedValueOnce(new Error('falha'))
    await expect(deleteCentral(centralId, 'local')).rejects.toMatchObject({ code: 'EPIC_DELIVERY_NOT_SAVED' })
    write.mockRestore()
    expect(benches.docs).toHaveLength(2)
    expect(await centrals.exists({ _id: centralId })).toBeTruthy()
    await deleteCentral(centralId, 'local')
    expect(benches.docs).toHaveLength(0)
    expect(await centrals.exists({ _id: centralId })).toBeNull()
    expect(await TaskDelivery.findOne({ key: `task:${taskId}` }).lean()).toMatchObject({ prs: [{ mergeSha: 'sha7' }], evidence: { routes: [{ target: BRANCH }] } })
    await expect(gate.assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
  })

  it.each([true, false])('falha ao gravar o merge: preserva a obrigação antes de excluir (sincronização: %s)', async (sync) => {
    const deliveries = await vi.importActual<typeof import('@/features/epics/server/deliveries')>('@/features/epics/server/deliveries')
    const gate = await vi.importActual<typeof import('@/features/epics/server/gate')>('@/features/epics/server/gate')
    const outside = String((await mocks.models.task!.create({ projectId, code: 'OPE-9', epicId: null, taskType: 'feature' }))._id)
    const key = `task:${taskId}`
    await TaskDependency.create({ taskId: outside, blockerKey: key, exception: null, parked: null })
    await open()
    const id = String(bench()._id)
    mocks.refs.commit(REPO, BRANCH, 'sha7')
    mocks.refs.github.addPr(REPO, { number: 7, baseRef: BRANCH })
    const write = vi.spyOn(TaskDelivery as unknown as MemoryModel, 'updateOne').mockRejectedValueOnce(new Error('banco indisponível'))
    mocks.recordMerge.mockImplementationOnce(deliveries.recordWorkbenchMerge)
    await handlePrMerged(id, { mergedAt: new Date(), mergeCommitSha: 'sha7', baseRef: BRANCH })
    expect(write).toHaveBeenCalledOnce()
    expect(bench().stage).toBe('done')
    expect(await TaskDelivery.findOne({ key }).lean()).toBeNull()
    if (sync) {
      await deliveries.refreshDeliveries([key])
      expect(await TaskDelivery.findOne({ key }).lean()).toMatchObject({ prs: [{ number: 7 }], evidence: { routes: [{ target: BRANCH }] } })
    }
    await mocks.models.task!.updateOne({ _id: taskId }, { $set: { epicId: null } })
    if (!sync) {
      write.mockRejectedValueOnce(new Error('banco indisponível'))
      await expect(deleteWorkbench(id)).rejects.toMatchObject({ code: 'EPIC_DELIVERY_NOT_SAVED' })
      expect(bench().stage).toBe('done')
    }
    write.mockRestore()
    await expect(deleteWorkbench(id)).resolves.toEqual({ deleted: true })
    expect(benches.docs).toHaveLength(0)
    await expect(gate.assertTaskStartable(outside)).rejects.toMatchObject({ code: 'TASK_BLOCKED' })
    mocks.refs.squash(REPO, 31, BRANCH, 'main')
    await deliveries.refreshDeliveries([key])
    await expect(gate.assertTaskStartable(outside)).resolves.toBeUndefined()
  })

  it('recusa o disparo direto mesmo com o destino correto', async () => {
    await open()
    pull(BRANCH)
    await expect(handlePrAutoMerge(String(bench()._id), { baseBranch: BRANCH })).resolves.toBe(false)
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('descarta o merge isolado já enfileirado sem executar o prompt antigo', async () => {
    await open({ pendingTurn: { action: 'pr-auto-merge', stage: 'merging_pr', fromStage: 'pr_open', queuedAt: new Date(1), text: 'gh pr merge 7 --merge' } })
    pull(BRANCH)
    await expect(startPendingTurn(String(bench()._id))).resolves.toBe('dropped')
    expect(bench()).toMatchObject({ stage: 'pr_open', pendingTurn: null })
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it('recusa o disparo direto com destino divergente', async () => {
    await open()
    pull('main')
    await handlePrAutoMerge(String(bench()._id), { baseBranch: BRANCH }).catch(() => null)
    expect(mocks.runTurn).not.toHaveBeenCalled()
    expect(bench().stage).toBe('pr_open')
  })

  it('tentar de novo com o PR redirecionado volta a acompanhar sem reenviar', async () => {
    await open({ stage: 'merging_pr', runState: 'failed', lastStage: 'merging_pr', lastPrompt: { stage: 'merging_pr', text: 'merge' } })
    pull('main')
    await retry(String(bench()._id))
    expect(bench().stage).toBe('pr_open')
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it.each(['retry', 'watch', 'reconnect'])('recupera tentativa interrompida e acompanha manualmente (%s)', async (via) => {
    await open({ stage: 'merging_pr', runState: 'interrupted', lastPrompt: { stage: 'merging_pr', text: 'merge' } })
    pull(BRANCH)
    checks('success')
    if (via === 'retry') await retry(String(bench()._id))
    else if (via === 'reconnect') await reconnect(String(bench()._id))
    else await watchPullRequests()
    expect(bench()).toMatchObject({ stage: 'pr_open', runState: 'idle', pr: { manualMergeRequired: true } })
    await watchPullRequests()
    expect(steps()).toContain(`Merge manual necessário: confira o destino ${BRANCH}`)
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(mocks.runTurn).not.toHaveBeenCalled()
  })

  it.each(['retry', 'watch', 'reconnect'])('reconhece merge concluído sem marca de reconferência (%s)', async (via) => {
    await open({ stage: 'merging_pr', runState: 'interrupted', lastPrompt: { stage: 'merging_pr', text: 'merge' } })
    pull(BRANCH, { merged: true, state: 'closed', merge_commit_sha: 'merge7' })
    if (via === 'retry') await retry(String(bench()._id))
    else if (via === 'reconnect') await reconnect(String(bench()._id))
    else await watchPullRequests()
    expect(mocks.recordMerge).toHaveBeenCalledWith(taskId, expect.objectContaining({ mergeCommitSha: 'merge7', baseRef: BRANCH }), expect.anything())
    expect(mocks.merge).not.toHaveBeenCalled()
    expect(turns().some(turn => turn.stage === 'merging_pr')).toBe(false)
  })

  it('o merge confirmado registra a entrega com o destino do GitHub e a rota da mesa', async () => {
    await open()
    await handlePrMerged(String(bench()._id), { mergedAt: new Date(), mergeCommitSha: 'm1', baseRef: BRANCH })
    await vi.waitFor(() => expect(mocks.recordMerge).toHaveBeenCalledWith(taskId, expect.objectContaining({ number: 7, baseRef: BRANCH, mergeCommitSha: 'm1' }), expect.objectContaining({ integrationId: `int-${BRANCH}` })))
  })

  it('merge que entrou em outra branch avisa que as dependentes continuam esperando', async () => {
    await open()
    await handlePrMerged(String(bench()._id), { mergedAt: new Date(), mergeCommitSha: 'm1', baseRef: 'main' })
    expect(mocks.publish).toHaveBeenCalledWith(String(bench()._id), expect.objectContaining({ level: 'warn', message: expect.stringContaining(`O PR entrou em main, e não em ${BRANCH}`) }))
  })
})
