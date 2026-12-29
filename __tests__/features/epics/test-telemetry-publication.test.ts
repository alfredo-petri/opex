import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TestPublicationListDto } from '@/features/epics/telemetry/types'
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
import { EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour } from '@/lib/db/models/EpicTelemetry'
import { GET } from '@/app/api/epics/[id]/test-publications/route'
import { POST } from '@/app/api/v1/test-telemetry/batches/route'
import { revokeTelemetry } from '@/features/epics/telemetry/server/credential'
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
const publications = EpicTestPublication as unknown as MemoryModel
const hours = EpicTestTelemetryHour as unknown as MemoryModel
const stores = [Epic, EpicLock, TaskDelivery, TaskDependency, EpicBranchSync, EpicEnvironment, EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour] as unknown as MemoryModel[]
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
const envFiles = (kind: (command: string) => boolean) =>
  mocks.host.mock.calls.filter(([command]) => kind(command)).flatMap(([, , options]) => Object.values((options?.secretEnv as Record<string, string> | undefined) ?? {})).map((secret) => Object.fromEntries(Buffer.from(secret, 'base64').toString('utf8').trim().split('\n').map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])))
/** O completo, com que o serviço sobe, e o que a pasta tem durante o build. */
const delivered = () => envFiles((command) => command.includes('config --format json')).at(-1)!
const duringBuild = () => envFiles((command) => command.includes('mv -fT -- .env')).at(-1)

/** O que a aplicação faz: envia para o endereço e com a credencial do próprio ambiente. */
let serial = 0
async function send(from: Record<string, string>) {
  serial += 1
  const window = { from: new Date().toISOString(), to: new Date(Date.now() + 1).toISOString() }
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
    expect((await listTestPublications(epicId)).publications.map(({ sha: commit, live, batches }) => [commit, live, batches]).sort()).toEqual([[X1, false, 1], [X2, true, 1]].sort())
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

  it('o build local só vê o .env sem a credencial', async () => {
    await publish()
    await settle()
    expect(duringBuild()).toEqual({ MONGODB_URI: SECRET })
    expect(JSON.stringify(mocks.build.mock.calls)).toContain('/env-')
  })

  it('build cujo contexto alcança a pasta da credencial é recusado', async () => {
    compose = (given) => ({ services: { app: { environment: given, build: { context: '/' } } } })
    await expect(publish()).rejects.toMatchObject({ status: 409 })
  })

  describe('queda logo depois de a versão entrar no ar', () => {
    /** A troca foi gravada, mas o processo parou antes de marcar as publicações. */
    const interrupted = async () => {
      const find = publications.find
      const crash = vi.spyOn(publications, 'find').mockImplementation((filter) => {
        if (env().status === 'running') throw new Error('processo encerrado')
        return find(filter)
      })
      await publish()
      await settle()
      crash.mockRestore()
      expect(env().status).toBe('running')
      expect((await listTestPublications(epicId)).publications.map(({ sha: commit }) => commit)).not.toContain(env().published!.sha)
    }
    const history = async () => (await listTestPublications(epicId)).publications.map(({ sha: commit, live, activatedAt, endedAt }) => ({ commit, live, activatedAt, endedAt }))

    it('a rotina marca a versão com o horário da troca, sem esperar um lote', async () => {
      await interrupted()
      const liveAt = env().published!.liveAt!.toISOString()
      vi.useFakeTimers({ now: Date.now() + 3_600_000, toFake: ['Date'] })
      await resumeEnvironments()
      expect(await history()).toEqual([{ commit: X1, live: true, activatedAt: liveAt, endedAt: null }])
    })

    it('a anterior sai com o horário da troca, e a seguinte não apaga a que ficou sem marca', async () => {
      await publish()
      await settle()
      mocks.refs.commit(REPO, BRANCH, X2)
      await interrupted()
      const second = env().published!.liveAt!.toISOString()
      mocks.refs.commit(REPO, BRANCH, sha('x3'))
      await publish(false)
      await settle()
      expect(await history()).toEqual([
        { commit: X2, live: false, activatedAt: second, endedAt: env().published!.liveAt!.toISOString() },
        { commit: X1, live: false, activatedAt: expect.any(String), endedAt: second },
      ])
    })

    it('encerrar o ambiente antes da rotina também guarda a versão', async () => {
      await interrupted()
      await stopEnvironment(epicId, projectId, { removeVolumes: false, revision: (await view()).environment!.revision }, 'dono')
      await settle()
      expect(await history()).toEqual([{ commit: X1, live: false, activatedAt: expect.any(String), endedAt: expect.any(String) }])
    })

    it('encerramento retomado sem a rotina ter marcado: a versão é marcada antes de o vínculo sumir', async () => {
      await interrupted()
      const liveAt = env().published!.liveAt!
      const stoppedAt = new Date(Number(liveAt) + 1)
      Object.assign(env(), { status: 'stopping', airChangedAt: stoppedAt, holder: 'morto', leaseUntil: new Date(Date.now() - 1) })
      vi.spyOn(publications, 'distinct').mockRejectedValueOnce(new Error('banco fora do ar'))
      await resumeEnvironments()
      await Promise.all([...activeOperations.values()].map((operation) => operation.done))
      expect(env()).toMatchObject({ status: 'stopped', published: null })
      expect(await history()).toEqual([{ commit: X1, live: false, activatedAt: liveAt.toISOString(), endedAt: stoppedAt.toISOString() }])
    })
  })

  describe('lote conferido antes da mudança e gravado logo depois dela', () => {
    /** Segura a soma do lote e, com ela parada, faz `change`; o processo para assim que a mudança é gravada. */
    const caught = async (change: () => Promise<unknown>, happened: () => boolean) => {
      await publish()
      await settle()
      const given = delivered()
      const [write, find] = [hours.updateOne, publications.find]
      vi.spyOn(hours, 'updateOne').mockImplementationOnce(async (...args) => {
        const crash = vi.spyOn(publications, 'find').mockImplementation((filter) => {
          if (happened()) throw new Error('processo encerrado')
          return find(filter)
        })
        await change()
        await settle()
        crash.mockRestore()
        expect(happened()).toBe(true)
        // Quem mudou não chegou a marcar a publicação.
        expect(publications.docs[0]).toMatchObject({ endedAt: null, revokedAt: null })
        return write(...args)
      })
      const answer = await send(given)
      expect(hours.docs.flatMap((doc) => doc.batches as unknown[])).toEqual([])
      return answer
    }

    it('versão nova no ar', async () => {
      const change = async () => {
        mocks.refs.commit(REPO, BRANCH, X2)
        await publish()
      }
      expect(await caught(change, () => env().status === 'running' && env().published?.sha === X2)).toBe('PUBLICATION_ENDED')
    })

    it('ambiente encerrado', async () => {
      const change = async () => stopEnvironment(epicId, projectId, { removeVolumes: false, revision: (await view()).environment!.revision }, 'dono').catch(() => undefined)
      expect(await caught(change, () => env().status === 'stopping')).toBe('PUBLICATION_ENDED')
    })

    it('parar de receber', async () => {
      const change = () => revokeTelemetry(epicId, projectId, String(publications.docs[0]!._id), 'dono').catch(() => undefined)
      expect(await caught(change, () => Boolean(env().published?.telemetryRevokedAt))).toBe('UNAUTHENTICATED')
      // A rotina termina a marcação.
      await resumeEnvironments()
      expect(publications.docs[0]).toMatchObject({ revokedAt: env().published!.telemetryRevokedAt, endedAt: null })
    })
  })

  describe('parar de receber', () => {
    const revoke = () => revokeTelemetry(epicId, projectId, String(publications.docs[0]!._id), 'dono')

    it('sem outra publicação em andamento, a próxima nasce desligada', async () => {
      await publish()
      await settle()
      await revoke()
      expect(env().telemetry).toBe(false)
    })

    // 1 = ao reservar o ambiente; 2 = ao gravar a revogação.
    it.each([1, 2])('a publicação confirmada no meio da revogação mantém a escolha dela (gravação %s)', async (moment) => {
      await publish()
      await settle()
      const first = delivered()
      mocks.refs.commit(REPO, BRANCH, X2)
      let finish!: () => void
      const held = new Promise<void>((resolve) => (finish = resolve))
      mocks.build.mockImplementationOnce(async ({ beforeStart }: { beforeStart?: () => Promise<void> }) => {
        await beforeStart?.()
        await held
        return { exitCode: 0, outcomeUnknown: false }
      })
      const write = environments.updateOne
      let writes = 0
      const race = vi.spyOn(environments, 'updateOne').mockImplementation(async (...args) => {
        writes += 1
        if (writes === moment) await publish()
        return write(...args)
      })
      await revoke()
      race.mockRestore()
      finish()
      await settle()
      expect(env()).toMatchObject({ status: 'running', telemetry: true, published: { sha: X2 } })
      expect([await send(first), await send(delivered())]).toEqual(['UNAUTHENTICATED', 'accepted'])
    })

    it('com a versão nova em construção, só a que está no ar para', async () => {
      await publish()
      await settle()
      mocks.refs.commit(REPO, BRANCH, X2)
      let finish!: () => void
      const held = new Promise<void>((resolve) => (finish = resolve))
      mocks.build.mockImplementationOnce(async ({ beforeStart }: { beforeStart?: () => Promise<void> }) => {
        await beforeStart?.()
        await held
        return { exitCode: 0, outcomeUnknown: false }
      })
      await publish()
      await vi.waitFor(() => expect(env()).toMatchObject({ status: 'building', buildSent: true }))
      await revoke()
      expect(env().telemetry).toBe(true)
      finish()
      await settle()
      expect(await send(delivered())).toBe('accepted')
    })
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
    expect(await listTestPublications(epicId)).toEqual({ publications: [], next: null })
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

describe('seletor de publicações', () => {
  const request = (params: Record<string, string>, epic = epicId) => GET(new NextRequest(`https://opex.exemplo/api/epics/${epic}/test-publications?${new URLSearchParams(params)}`), { params: Promise.resolve({ id: epic }) } as never)
  const list = async (q = '', epic = epicId, after = '') => ((await (await request({ ...(q ? { q } : {}), ...(after ? { after } : {}) }, epic)).json()) as { data: TestPublicationListDto }).data
  const store = (fields: Record<string, unknown>) => publications.create({ epicId, projectId, repo: REPO, branch: BRANCH, attempt: 'a', deliveries: [], ...fields })

  it('mostra as mais novas, diz de onde continuar e a busca acha qualquer uma guardada', async () => {
    for (let index = 0; index < 120; index++) await store({ sha: `c${String(index).padStart(3, '0')}`.padEnd(40, 'f'), activatedAt: new Date(Date.UTC(2026, 11, 1, 0, index)), ...(index === 3 ? { deliveries: [{ taskId: 't', code: 'OPE-77' }] } : {}) })
    const first = await list()
    expect([first.publications.length, first.next === null, first.publications[0]!.sha.slice(0, 4)]).toEqual([50, false, 'c119'])
    const name = first.publications[0]!.projectName
    const commits = async (q: string) => (await list(q)).publications.map((item) => item.sha.slice(0, 4))
    expect(await commits('c003fff')).toEqual(['c003'])
    // O texto que o seletor mostra também serve de busca.
    expect(await commits(`${name} · c003fff`)).toEqual(['c003'])
    expect(await commits('ope-77')).toEqual(['c003'])
    expect(await commits('.*')).toEqual([])
    expect((await list('c003', 'f'.repeat(24))).publications).toEqual([])
  })

  it.each(['', 'aaaa'])('republicações do mesmo commit aparecem todas, uma vez, página a página (busca "%s")', async (q) => {
    // Várias no mesmo instante, inclusive na virada da página: só o id separa.
    for (let index = 0; index < 120; index++) await store({ sha: 'a'.repeat(40), activatedAt: new Date(Date.UTC(2026, 11, 1, 0, Math.floor(index / 40))) })
    const pages: string[][] = []
    for (let after: string | null = ''; after !== null && pages.length < 5; ) {
      const page = await list(q, epicId, after)
      pages.push(page.publications.map(({ id }) => id))
      after = page.next
    }
    expect(pages.map(({ length }) => length)).toEqual([50, 50, 20])
    expect(new Set(pages.flat()).size).toBe(120)
    expect(pages.at(-1)!.at(-1)).toBe(String(publications.docs[0]!._id))
  })

  it('cursor que a lista não emitiu é recusado', async () => {
    expect((await request({ after: '{"$ne":1}' })).status).toBe(400)
  })
})
