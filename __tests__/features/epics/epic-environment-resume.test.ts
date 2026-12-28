import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Retomada e acompanhamento do ambiente de teste do épico (OPE-290), com o relógio e o servidor simulados. */

const mocks = vi.hoisted(() => ({
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  pending: [] as Promise<unknown>[],
  audit: vi.fn(),
  publish: vi.fn(),
  preview: vi.fn(() => false),
  host: vi.fn(async (_command: string, _timeout?: number, _options?: Record<string, unknown>) => ({ exitCode: 0 as number | null, output: '' })),
  build: vi.fn(),
  release: vi.fn(async () => true),
  jobExists: vi.fn(async () => false as boolean | null),
  wait: vi.fn(async () => true),
  probe: vi.fn(async () => false),
  server: vi.fn(async () => ({ available: true, reason: null as string | null })),
  settled: vi.fn(),
  hold: vi.fn(async () => undefined),
  releaseJob: vi.fn(async () => true),
  destination: { current: 'opex@servidor (senha)' },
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
vi.mock('@/features/environments/server/settings', () => ({ runEnvHost: mocks.host }))
vi.mock('@/features/environments/server/servers', () => ({ opexServerStatus: mocks.server, pinnedOpexRunner: async () => ({ run: mocks.host, destination: mocks.destination.current }) }))
vi.mock('@/features/agentic/server/build-job-cleanup', () => ({ holdBuildJob: mocks.hold, releaseBuildJob: mocks.releaseJob }))
vi.mock('@/features/environments/server/access', () => ({ envServerAccess: vi.fn(), toRunners: vi.fn() }))
vi.mock('@/features/environments/server/service', () => ({ composePlanOf: vi.fn() }))
vi.mock('@/features/environments/server/models', async () => ({ Environment: (await import('../../helpers/memory-model')).memoryModel() }))
vi.mock('@/features/agentic/server/settings', () => ({ loadAgenticSettings: async () => ({ settings: { ports: { previewPortMin: 3160, previewPortMax: 3170 } } }) }))
vi.mock('@/features/agentic/server/build-queue', () => ({ runExclusiveBuild: async (run: () => Promise<unknown>) => run() }))
vi.mock('@/features/agentic/server/preview-build', () => ({ runPreviewBuild: mocks.build, releasePreviewBuild: mocks.release, previewJobExists: mocks.jobExists }))
vi.mock('@/features/agentic/server/github-run-follow', () => ({ createRunFollower: () => ({ output: vi.fn(), finish: vi.fn(async () => undefined), abort: vi.fn() }) }))
vi.mock('@/features/agentic/server/build-logs', () => ({ startBuild: vi.fn(), resumeBuild: vi.fn(), beginBuildSection: vi.fn(), restartBuildSection: vi.fn(), appendBuildOutput: vi.fn(), setBuildRun: vi.fn(), settleBuild: mocks.settled }))
vi.mock('@/features/agentic/server/ports', async (original) => {
  const actual = await original<typeof import('@/features/agentic/server/ports')>()
  return { ...actual, waitForPreview: mocks.wait, allocateEnvironmentPort: (...[id, owned, host, range]: Parameters<typeof actual.allocateEnvironmentPort>) => actual.allocateEnvironmentPort(id, owned, host, range, mocks.probe) }
})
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
import { EpicBranchSync, EpicEnvironment, type IEpicEnvironment } from '@/lib/db/models/EpicBranches'
import { releaseDeletedTask } from '@/features/epics/server/dependencies'
import { publishEnvironments } from '@/features/epics/server/environment/publish'
import { refreshEnvironmentHeads, resumeEnvironments } from '@/features/epics/server/environment/resume'
import { reviewPublish } from '@/features/epics/server/environment/review'
import { activeOperations } from '@/features/epics/server/environment/state'
import { saveEnvironmentVariables } from '@/features/epics/server/environment/variables'
import { getEpicBranches } from '@/features/epics/server/environment/view'
import { sha, withBranchDefaults } from '../../helpers/epic-branches'
import { integrationOf, integrationScene } from '../../helpers/epic-integration'

process.env.INTEGRATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const environments = EpicEnvironment as unknown as MemoryModel
const stores = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicBranchSync, EpicEnvironment] as unknown as MemoryModel[]
const scene = integrationScene(mocks, Epic)
withBranchDefaults(EpicBranchSync, EpicEnvironment)
const REPO = 'o/app'
const BRANCH = 'epic/x'
const [M1, X1, X2] = [sha('m1'), sha('x1'), sha('x2')]
const PROD_ENV = 'MONGODB_URI=mongodb://mongodb:27017/app\nS3_BUCKET=arquivos\n'
const SECRET = 'mongodb://teste:senha-de-teste@mongodb:27017/app_teste'

let projectId = ''
let epicId = ''
let created = ''
let compose: Record<string, unknown> = {}

const env = (id = projectId) => environments.docs.find((doc) => doc.projectId === id) as unknown as IEpicEnvironment
const commands = () => mocks.host.mock.calls.map(([command]) => command)
const settle = async () => scene.settle()
const view = async (id = projectId) => (await getEpicBranches(epicId)).repos.find((repo) => repo.projectId === id)!
const saveVariables = (variables: Record<string, string>, id = projectId, fields: Record<string, unknown> = {}) =>
  saveEnvironmentVariables(epicId, id, { revision: env(id)?.variablesRevision ?? null, variables: Object.entries(variables).map(([key, value]) => ({ key, value })), databaseKeys: [], noDatabase: false, noProduction: false, ...fields }, 'dono')
const publish = async (ids = [projectId], acceptShared = false) => {
  const { token } = await reviewPublish(epicId, ids)
  return publishEnvironments(epicId, { projectIds: ids, token, acceptShared }, 'dono')
}

beforeEach(async () => {
  vi.useRealTimers()
  vi.clearAllMocks()
  mocks.pending.length = 0
  activeOperations.clear()
  mocks.preview.mockReturnValue(false)
  mocks.build.mockImplementation(async ({ beforeStart }: { beforeStart?: () => Promise<void> }) => {
    await beforeStart?.()
    return { exitCode: 0, outcomeUnknown: false }
  })
  mocks.release.mockResolvedValue(true)
  mocks.jobExists.mockResolvedValue(false)
  mocks.wait.mockResolvedValue(true)
  mocks.probe.mockResolvedValue(false)
  mocks.server.mockResolvedValue({ available: true, reason: null })
  mocks.destination.current = 'opex@servidor (senha)'
  created = '2026-01-01T00:00:00Z'
  compose = { services: { app: { environment: {} } } }
  mocks.host.mockImplementation(async (command: string) => {
    if (command.includes('config --format json')) return { exitCode: 0, output: `@@opex-env written\n@@opex-dir /srv/env\n${JSON.stringify(compose)}` }
    if (command.includes('cat ') && command.includes('.env')) return { exitCode: 0, output: PROD_ENV }
    if (command.includes('@@opex-containers-end')) return { exitCode: 0, output: '@@opex-container ["app",["MONGODB_URI=mongodb://mongodb:27017/app"]]\n@@opex-containers-end' }
    if (command.includes('docker inspect')) return { exitCode: 0, output: created }
    return { exitCode: 0, output: '' }
  })
  for (const model of [...Object.values(mocks.models), ...stores]) model.docs.length = 0
  mocks.refs.reset()
  projectId = await scene.project('app', REPO)
  Object.assign(mocks.models.central!.docs[0]!, { config: { sessionDirectory: '/srv/app', environment: { previewMethod: 'local', previewHost: '10.0.0.1', inheritPorts: true } } })
  epicId = await scene.epic('OPE-1', projectId)
  scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH)]
  mocks.refs.set(REPO, 'main', [M1])
  mocks.refs.set(REPO, BRANCH, [M1, X1])
  await saveVariables({ MONGODB_URI: SECRET })
  mocks.host.mockClear()
  mocks.audit.mockClear()
})

/** Estado de uma tentativa cujo processo morreu. */
const interrupted = async (fields: Partial<IEpicEnvironment>) => {
  await publish()
  await settle()
  const target = env().published!
  Object.assign(env(), { published: null, target, attempt: 'tentativa', holder: 'morto', leaseUntil: new Date(Date.now() - 1), ...fields })
  mocks.build.mockClear()
  mocks.host.mockClear()
}
const drain = async () => {
  await Promise.all([...activeOperations.values()].map((operation) => operation.done))
}

describe('reinício do Opex', () => {
  it('build já enviado: acompanha o mesmo job, sem preparar a pasta de novo', async () => {
    await interrupted({ status: 'building', buildSent: true })
    mocks.jobExists.mockResolvedValue(true)
    expect(await resumeEnvironments()).toBe(1)
    await drain()
    expect(mocks.build).toHaveBeenCalledTimes(1)
    expect(mocks.build.mock.calls[0]![0]).toMatchObject({ jobId: 'epic-env-tentativa', follow: true, maybeStarted: true })
    expect(commands().some((command) => command.includes('worktree add'))).toBe(false)
    expect(env()).toMatchObject({ status: 'running', published: { sha: X1 }, holder: null })
  })

  it('parou antes do build: refaz a preparação e a conferência', async () => {
    await interrupted({ status: 'checking', buildSent: false })
    await resumeEnvironments()
    await drain()
    expect(commands().some((command) => command.includes('config --format json'))).toBe(true)
    expect(env()).toMatchObject({ status: 'running', published: { sha: X1 } })
  })

  it('encerramento interrompido termina sozinho', async () => {
    await interrupted({ status: 'stopping' })
    await resumeEnvironments()
    await drain()
    expect(env()).toMatchObject({ status: 'stopped', port: null })
  })

  it('operação com processo vivo não é assumida, nem duas vezes', async () => {
    await interrupted({ status: 'building', buildSent: true, leaseUntil: new Date(Date.now() + 60_000) })
    expect(await resumeEnvironments()).toBe(0)
    env().leaseUntil = new Date(Date.now() - 1)
    expect((await Promise.all([resumeEnvironments(), resumeEnvironments()])).reduce((sum, item) => sum + item, 0)).toBe(1)
    await drain()
    expect(mocks.build).toHaveBeenCalledTimes(1)
  })

  it('quem perdeu a reserva e volta não grava, não comanda o servidor e não larga o job do outro', async () => {
    let release: (() => void) | undefined
    const paused = new Promise<void>((resolve) => (release = resolve))
    mocks.build.mockImplementationOnce(async ({ beforeStart }: { beforeStart: () => Promise<void> }) => {
      await beforeStart()
      await paused
      return { exitCode: 1, outcomeUnknown: false }
    })
    await publish()
    await vi.waitFor(() => expect(env().buildSent).toBe(true))
    const first = env().holder
    // O outro processo não vê a operação viva neste: só a reserva vencida.
    const stalled = activeOperations.get(String(env()._id))!
    activeOperations.clear()
    env().leaseUntil = new Date(Date.now() - 1)
    mocks.jobExists.mockResolvedValue(true)
    expect(await resumeEnvironments()).toBe(1)
    await drain()
    expect(env()).toMatchObject({ status: 'running', published: { sha: X1 }, holder: null })
    const [saved, sent, settled] = [structuredClone(env()), mocks.host.mock.calls.length, mocks.settled.mock.calls.length]
    expect(first).not.toBeNull()
    release!()
    await stalled.done
    await settle()
    expect(env()).toEqual(saved)
    expect(mocks.host).toHaveBeenCalledTimes(sent)
    expect(mocks.settled).toHaveBeenCalledTimes(settled)
  })

  it('retomada antes do build usa tentativa e pasta novas: um comando atrasado não a alcança', async () => {
    await interrupted({ status: 'preparing', buildSent: false, worktreePath: null, candidatePath: '/srv/app/worktrees/antiga' })
    await resumeEnvironments()
    await drain()
    expect(env().attempt).not.toBe('tentativa')
    expect(env().worktreePath).not.toBe('/srv/app/worktrees/antiga')
    expect(commands().some((command) => command.includes('/srv/app/worktrees/antiga') && command.includes('worktree remove'))).toBe(true)
  })

  it('a prévia do Opex não assume operações', async () => {
    await interrupted({ status: 'building', buildSent: true })
    mocks.preview.mockReturnValue(true)
    expect(await resumeEnvironments()).toBe(0)
  })
})

describe('versão publicada', () => {
  it('a branch avançou: marca como desatualizado, sem mudar a versão nem publicar sozinho', async () => {
    await publish()
    await settle()
    mocks.build.mockClear()
    mocks.refs.commit(REPO, BRANCH, X2)
    expect(await refreshEnvironmentHeads()).toBe(1)
    await settle()
    expect((await view()).environment).toMatchObject({ outdated: true, latestSha: X2, published: { sha: X1 } })
    expect(mocks.build).not.toHaveBeenCalled()
  })

  it('GitHub fora do ar não muda o que já se sabia', async () => {
    await publish()
    await settle()
    mocks.refs.denyAccess()
    expect(await refreshEnvironmentHeads()).toBe(0)
    expect((await view()).environment).toMatchObject({ outdated: false, status: 'running' })
  })
})

describe('exclusão do épico', () => {
  const remove = () => releaseDeletedTask({ _id: epicId, kind: 'epic', projectId } as never)

  it.each([
    ['no ar', { status: 'running', port: 3170 }],
    ['ainda na fila, sem porta', { status: 'queued', port: null }],
  ] as const)('ambiente %s impede a exclusão e continua registrado', async (_label, fields) => {
    Object.assign(env(), fields)
    await expect(remove()).rejects.toMatchObject({ code: 'EPIC_HAS_ENVIRONMENT' })
    expect(env()).toMatchObject(fields)
  })

  it('ambiente encerrado sai junto com o épico', async () => {
    Object.assign(env(), { status: 'stopped', port: null })
    await remove()
    expect(env()).toBeUndefined()
  })
})
