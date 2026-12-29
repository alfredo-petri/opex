import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'
import valid from '../../fixtures/test-telemetry/v1/valid.json'

/**
 * Telemetria do ambiente de teste (OPE-293) do começo ao fim: a publicação grava o `.env` pelo SSH simulado, a aplicação envia
 * com o que recebeu nele e a rota real aceita ou recusa.
 */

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
import { EpicTestPublication, EpicTestTelemetryHour } from '@/lib/db/models/EpicTelemetry'
import { POST } from '@/app/api/v1/test-telemetry/batches/route'
import { listTestPublications } from '@/features/epics/telemetry/server/view'
import { publishEnvironments } from '@/features/epics/server/environment/publish'
import { resumeEnvironments } from '@/features/epics/server/environment/resume'
import { environmentVariablesSchema } from '@/features/epics/branches/schemas'
import { reviewPublish } from '@/features/epics/server/environment/review'
import { activeOperations } from '@/features/epics/server/environment/state'
import { stopEnvironment } from '@/features/epics/server/environment/teardown'
import { saveEnvironmentVariables } from '@/features/epics/server/environment/variables'
import { getEpicBranches } from '@/features/epics/server/environment/view'
import { sha, withBranchDefaults } from '../../helpers/epic-branches'
import { integrationOf, integrationScene } from '../../helpers/epic-integration'

process.env.INTEGRATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const environments = EpicEnvironment as unknown as MemoryModel
const stores = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicBranchSync, EpicEnvironment, EpicTestPublication, EpicTestTelemetryHour] as unknown as MemoryModel[]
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
/** O Compose do projeto: por padrão, um serviço com `env_file`. */
let compose: (env: Record<string, string>) => object = () => ({})

const env = (id = projectId) => environments.docs.find((doc) => doc.projectId === id) as unknown as IEpicEnvironment
const commands = () => mocks.host.mock.calls.map(([command]) => command)
const settle = async () => scene.settle()
const view = async (id = projectId) => (await getEpicBranches(epicId)).repos.find((repo) => repo.projectId === id)!
const saveVariables = (variables: Record<string, string>, id = projectId, fields: Record<string, unknown> = {}) =>
  saveEnvironmentVariables(epicId, id, { revision: env(id)?.variablesRevision ?? null, variables: Object.entries(variables).map(([key, value]) => ({ key, value })), databaseKeys: [], noDatabase: false, noProduction: false, ...fields }, 'dono')
const publish = async (telemetry = true) => {
  const { token } = await reviewPublish(epicId, [projectId])
  return publishEnvironments(epicId, { projectIds: [projectId], token, acceptShared: false, telemetry: telemetry ? [projectId] : [] }, 'dono')
}
const review = async () => (await reviewPublish(epicId, [projectId])).repos[0]!

/** O `.env` que cada comando entregou ao servidor, na ordem. */
const envFiles = () =>
  mocks.host.mock.calls.flatMap(([, , options]) => Object.values((options?.secretEnv as Record<string, string> | undefined) ?? {})).map((secret) => Object.fromEntries(Buffer.from(secret, 'base64').toString('utf8').trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])))
const delivered = () => envFiles().at(-1)!

/** O que a aplicação faz: envia para o endereço e com a credencial do próprio ambiente. */
let serial = 0
async function send(from: Record<string, string>) {
  serial += 1
  const window = { from: new Date(Date.now() - 1).toISOString(), to: new Date().toISOString() }
  const body = { ...valid, batch: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`, sequence: serial, window }
  const response = await POST(new Request(from.OPEX_TELEMETRY_URL!, { method: 'POST', headers: { authorization: `Bearer ${from.OPEX_TELEMETRY_TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }) as never, { params: Promise.resolve({}) } as never)
  await settle()
  const result = (await response.json()) as { code?: string; data?: { status: string } }
  return result.code ?? result.data?.status
}

beforeEach(async () => {
  vi.useRealTimers()
  vi.clearAllMocks()
  vi.stubEnv('APP_URL', 'https://opex.exemplo')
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
  compose = (env) => ({ services: { app: { environment: env } } })
  mocks.host.mockImplementation(async (command: string) => {
    if (command.includes('config --format json')) return { exitCode: 0, output: `@@opex-env written\n@@opex-dir /srv/env\n${JSON.stringify(compose(delivered()))}` }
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

describe('publicação com telemetria', () => {
  it('a aplicação envia com o que recebeu no .env, e a republicação troca a credencial', async () => {
    expect((await review()).telemetry).toEqual({ enabled: false, blocked: null, delivered: true })
    await publish()
    await settle()
    const first = delivered()
    expect(first).toMatchObject({ MONGODB_URI: SECRET, OPEX_TELEMETRY_URL: 'https://opex.exemplo/api/v1/test-telemetry/batches', OPEX_TELEMETRY_VERSION: '1' })
    expect(await send(first)).toBe('accepted')
    expect((await view()).environment!.telemetry).toBe(true)

    mocks.refs.commit(REPO, BRANCH, X2)
    expect((await review()).telemetry.enabled).toBe(true)
    await publish()
    await settle()
    const second = delivered()
    expect(second.OPEX_TELEMETRY_TOKEN).not.toBe(first.OPEX_TELEMETRY_TOKEN)
    expect([await send(first), await send(second)]).toEqual(['PUBLICATION_ENDED', 'accepted'])
    expect((await listTestPublications(epicId)).map(({ sha: commit, live, batches }) => [commit, live, batches]).sort()).toEqual([[X1, false, 1], [X2, true, 1]].sort())
  })

  it('falha na versão nova: a anterior segue recebendo, com a credencial dela', async () => {
    await publish()
    await settle()
    const first = delivered()
    mocks.refs.commit(REPO, BRANCH, X2)
    mocks.build.mockImplementationOnce(async ({ beforeStart }: { beforeStart?: () => Promise<void> }) => {
      await beforeStart?.()
      return { exitCode: 1, outcomeUnknown: false }
    })
    await publish()
    await settle()
    const failed = delivered()
    expect(failed.OPEX_TELEMETRY_TOKEN).not.toBe(first.OPEX_TELEMETRY_TOKEN)
    expect(env()).toMatchObject({ status: 'running', published: { sha: X1 } })
    expect([await send(failed), await send(first)]).toEqual(['PUBLICATION_ENDED', 'accepted'])
  })

  it('durante o build a versão nova ainda não recebe', async () => {
    let finish!: () => void
    const held = new Promise<void>((resolve) => (finish = resolve))
    mocks.build.mockImplementationOnce(async ({ beforeStart }: { beforeStart?: () => Promise<void> }) => {
      await beforeStart?.()
      await held
      return { exitCode: 0, outcomeUnknown: false }
    })
    await publish()
    await vi.waitFor(() => expect(env().buildSent).toBe(true))
    const { OPEX_TELEMETRY_URL: url, OPEX_TELEMETRY_TOKEN: token } = delivered()
    const early = await POST(new Request(url!, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(valid) }) as never, { params: Promise.resolve({}) } as never)
    expect(await early.json()).toMatchObject({ code: 'PUBLICATION_PENDING' })
    finish()
    await settle()
    expect(await send(delivered())).toBe('accepted')
  })

  it('retomada depois de um reinício mantém a credencial que já está na pasta', async () => {
    await publish()
    await settle()
    const given = delivered()
    Object.assign(env(), { status: 'building', target: env().published, published: null, buildSent: true, holder: 'morto', leaseUntil: new Date(Date.now() - 1) })
    mocks.jobExists.mockResolvedValue(true)
    await resumeEnvironments()
    await Promise.all([...activeOperations.values()].map((operation) => operation.done))
    expect(env().status).toBe('running')
    expect(await send(given)).toBe('accepted')
  })

  it('encerrar o ambiente para a recepção na hora', async () => {
    await publish()
    await settle()
    const given = delivered()
    await stopEnvironment(epicId, projectId, { removeVolumes: false, revision: (await view()).environment!.revision }, 'dono')
    expect(await send(given)).toBe('PUBLICATION_ENDED')
  })

  it('o segredo não aparece em comando, tela, auditoria nem evento', async () => {
    await publish()
    await settle()
    const secret = delivered().OPEX_TELEMETRY_TOKEN!.split('.')[1]!
    expect(JSON.stringify([commands(), await view(), mocks.audit.mock.calls, mocks.publish.mock.calls, environments.docs, (EpicTestPublication as unknown as MemoryModel).docs])).not.toContain(secret)
  })
})

describe('sem telemetria', () => {
  it('desligada: nenhuma variável vai para o ambiente', async () => {
    await publish(false)
    await settle()
    expect(Object.keys(delivered()).some((key) => key.startsWith('OPEX_TELEMETRY'))).toBe(false)
    expect((await view()).environment!.telemetry).toBe(false)
    expect(await listTestPublications(epicId)).toEqual([])
  })

  it.each(['', 'http://localhost:3100'])('endereço do Opex "%s": bloqueada, e publicar sem ela continua possível', async (url) => {
    vi.stubEnv('APP_URL', url)
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '')
    expect((await review()).telemetry.blocked).toContain('APP_URL')
    await expect(publish()).rejects.toMatchObject({ status: 409 })
    await publish(false)
    await settle()
    expect(env().status).toBe('running')
  })

  it('Compose que não entrega as variáveis: avisa, sem impedir', async () => {
    compose = () => ({ services: { app: { environment: {} } } })
    expect((await review()).telemetry).toMatchObject({ blocked: null, delivered: false })
    await publish()
    await settle()
    expect((EpicTestPublication as unknown as MemoryModel).docs[0]).toMatchObject({ delivered: false })
  })

  it.each<[string, typeof compose]>([
    ['build.args', (given) => ({ services: { app: { environment: given, build: { args: { OPEX_TELEMETRY_TOKEN: given.OPEX_TELEMETRY_TOKEN } } } } })],
    ['NEXT_PUBLIC_', (given) => ({ services: { app: { environment: { ...given, NEXT_PUBLIC_TELEMETRY: given.OPEX_TELEMETRY_TOKEN } } } })],
  ])('credencial em %s impede a publicação com telemetria', async (_label, exposed) => {
    compose = exposed
    expect((await review()).telemetry.blocked).toContain('build.args')
    await expect(publish()).rejects.toMatchObject({ status: 409 })
  })

  it('os nomes são reservados na tela de variáveis', () => {
    const parsed = environmentVariablesSchema.safeParse({ revision: null, variables: [{ key: 'OPEX_TELEMETRY_TOKEN', value: 'x' }], databaseKeys: [], noDatabase: false, noProduction: false })
    expect(parsed.error?.issues[0]?.message).toContain('reservado')
  })
})
