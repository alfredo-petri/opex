import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Publicação e encerramento do ambiente de teste do épico (OPE-290), com GitHub, servidor e build simulados. */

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
// A tarefa já vem pelo id: achar pelo código é das outras ferramentas.
vi.mock('@/features/opex-agent/server/tools/helpers', async () => ({ resolveTask: async (id: string) => ({ id }), taskRefSchema: (await import('zod')).z.string() }))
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
import { environmentRevision } from '@/features/epics/branches/rules'
import { recordWorkbenchMerge } from '@/features/epics/server/deliveries'
import { envServerAccess, type EnvServerAccess } from '@/features/environments/server/access'
import { Environment } from '@/features/environments/server/models'
import { composePlanOf } from '@/features/environments/server/service'
import { publishEnvironments } from '@/features/epics/server/environment/publish'
import { reviewPublish } from '@/features/epics/server/environment/review'
import { activeOperations } from '@/features/epics/server/environment/state'
import { stopEnvironment } from '@/features/epics/server/environment/teardown'
import { revealEnvironmentVariable, saveEnvironmentVariables } from '@/features/epics/server/environment/variables'
import { getEpicBranches } from '@/features/epics/server/environment/view'
import { epicBranchConfirmedTools, epicBranchReadTools } from '@/features/opex-agent/server/tools/epic-branches'
import { telemetry } from '@/lib/telemetry/server'
import { operationsOf, sha, withBranchDefaults } from '../../helpers/epic-branches'
import { integrationOf, integrationScene, mergeOf } from '../../helpers/epic-integration'

process.env.INTEGRATIONS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64')

const environments = EpicEnvironment as unknown as MemoryModel
const deployed = Environment as unknown as MemoryModel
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
/** Arquivos de `secrets` lidos no servidor. */
let files: Record<string, string> = {}
let mounts: string[] = []
let mountLinks: Record<string, string> = {}
let truncated = false
/** Containers no ar a partir do checkout da central. */
let checkout: Containers = []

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

type Containers = { service: string; env: Record<string, string>; project?: string; dir?: string }[]
const containersOutput = (items: Containers) => [...items.map(({ service, env, project = 'app', dir = '/srv/app' }) => `@@opex-container ${JSON.stringify([service, Object.entries(env).map(([key, value]) => `${key}=${value}`), project, dir])}`), '@@opex-containers-end'].join('\n')

/** Produção implantada pelos Ambientes, com este serviço no Compose em disco e, se diferentes, estes containers no ar. */
const deploy = async (service: Record<string, unknown>, containers: Containers | null = [{ service: 'app', env: (service.environment ?? {}) as Record<string, string> }], fields: Record<string, unknown> = {}) => {
  checkout = []
  await deployed.create({ projectId, name: 'Produção', deployedOn: { serverId: null, runOn: 'server', at: new Date() }, ...fields })
  const run = async (command: string) => {
    if (!command.includes('@@opex-containers-end')) return { exitCode: 0, output: JSON.stringify({ services: { app: service } }) }
    return containers ? { exitCode: 0, output: containersOutput(containers) } : { exitCode: 1, output: 'Cannot connect to the Docker daemon' }
  }
  const access = { run, settings: {}, access: { targets: { server: { machine: 'server', context: '', builder: '' } } } }
  vi.mocked(envServerAccess).mockResolvedValue(access as unknown as EnvServerAccess)
  vi.mocked(composePlanOf).mockReturnValue({ projectName: 'app', dir: '/srv/app', filesOn: 'server', composeFiles: ['docker-compose.yml'], services: [] })
}

/** Encerra o que está registrado agora, como quem acabou de abrir o diálogo. */
const stop = (removeVolumes = false, revision = environmentRevision(env())) => stopEnvironment(epicId, projectId, { removeVolumes, revision }, 'dono')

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
  files = {}
  mounts = []
  mountLinks = {}
  truncated = false
  checkout = [{ service: 'app', env: { MONGODB_URI: 'mongodb://mongodb:27017/app', S3_BUCKET: 'arquivos' } }]
  mocks.host.mockImplementation(async (command: string) => {
    if (command.includes('config --format json')) return { exitCode: 0, ...(truncated ? { truncated } : {}), output: `@@opex-env written\n@@opex-dir /srv/env\n${mounts.map((source) => `@@opex-mount ${source}\n`).join('')}${Object.entries(mountLinks).map(([link, target]) => `@@opex-inner-link ${link}\t${target}\n`).join('')}${Object.entries(files).map(([file, text]) => `@@opex-file ${file}\t${Buffer.from(text).toString('base64')}\n`).join('')}${JSON.stringify(compose)}` }
    if (command.includes('cat ') && command.includes('.env')) return { exitCode: 0, output: PROD_ENV }
    if (command.includes('@@opex-containers-end')) return { exitCode: 0, output: containersOutput(checkout) }
    if (command.includes('docker inspect')) return { exitCode: 0, output: created }
    return { exitCode: 0, output: '' }
  })
  for (const model of [...Object.values(mocks.models), ...stores, deployed]) model.docs.length = 0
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

describe('publicar', () => {
  it('fixa o commit confirmado, mostra as entregas e guarda a versão no ar', async () => {
    const included = await scene.task('OPE-2', projectId, { epicId })
    await scene.task('OPE-3', projectId, { epicId })
    await recordWorkbenchMerge(included, mergeOf(REPO, 7, BRANCH, X1))
    expect(await reviewPublish(epicId, [projectId])).toMatchObject({ repos: [{ sha: X1, current: null, deliveries: [{ code: 'OPE-2' }], pending: [{ code: 'OPE-3' }], blockers: [], sharedVariables: [] }], excluded: [] })
    await publish()
    // A branch avança durante a publicação: vale o que foi confirmado.
    mocks.refs.commit(REPO, BRANCH, X2)
    await settle()
    const { environment } = await view()
    expect(environment).toMatchObject({ status: 'running', published: { sha: X1, deliveries: [{ code: 'OPE-2' }] }, outdated: true, latestSha: X2, url: 'http://10.0.0.1:3170', target: null })
    expect(commands().some((command) => command.includes(X1) && command.includes('worktree add'))).toBe(true)
    expect(commands().some((command) => command.includes(X2))).toBe(false)
    expect(mocks.publish.mock.calls.filter(([event]) => event === 'epic-environment-updated').map(([, payload]) => payload.status)).toEqual(['queued', 'preparing', 'checking', 'building', 'building', 'starting', 'running'])
    expect(mocks.settled).toHaveBeenCalledWith(String(env()._id), 'succeeded')
  })

  it('não abre mesa, não toca na main nem em outra mesa', async () => {
    await mocks.models.workbench!.create({ taskCode: 'OPE-9', stage: 'preview', port: 3170 })
    await publish()
    await settle()
    expect(mocks.models.workbench!.docs).toEqual([expect.objectContaining({ taskCode: 'OPE-9', stage: 'preview', port: 3170 })])
    expect(env().port).toBe(3169)
    expect(mocks.refs.head(REPO, 'main')).toBe(M1)
  })

  it('as variáveis só vão pela entrada padrão: nem comando, nem evento, nem auditoria', async () => {
    await publish()
    await settle()
    const secret = mocks.host.mock.calls.flatMap(([, , options]) => Object.values((options?.secretEnv as Record<string, string> | undefined) ?? {}))
    expect(Buffer.from(secret[0]!, 'base64').toString()).toContain('senha-de-teste')
    expect(JSON.stringify([commands(), mocks.publish.mock.calls, mocks.audit.mock.calls, mocks.build.mock.calls, await view(), environments.docs])).not.toContain('senha-de-teste')
    expect(await revealEnvironmentVariable(epicId, projectId, 'MONGODB_URI', 'dono')).toEqual({ value: SECRET })
    expect(mocks.audit).toHaveBeenLastCalledWith(expect.objectContaining({ acao: 'REVELAR_SEGREDO', depois: { campo: 'MONGODB_URI' } }))
  })

  it('banco igual ao da produção bloqueia antes de qualquer gravação', async () => {
    await saveVariables({ MONGODB_URI: 'mongodb://localhost:27017/app' })
    expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers[0]).toContain('MONGODB_URI')
    await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
    expect(env().status).toBe('idle')
    expect(mocks.build).not.toHaveBeenCalled()
  })

  it('banco da produção no build.args bloqueia a revisão e, se aparecer depois dela, a tentativa antes do build', async () => {
    const own = { services: { app: { environment: { DATABASE_URL: SECRET }, build: { args: { DATABASE_URL: 'mongodb://mongodb:27017/app' } } } } }
    await publish()
    compose = own
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('DATABASE_URL (build.args') })
    expect(mocks.build).not.toHaveBeenCalled()
    expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('DATABASE_URL (build.args')
  })

  it('Redis: outro nome para o mesmo índice bloqueia; índice separado publica', async () => {
    const respond = mocks.host.getMockImplementation()!
    mocks.host.mockImplementation(async (command: string, ...rest: unknown[]) => (command.includes('cat ') && command.includes('.env') ? { exitCode: 0, output: `${PROD_ENV}REDIS_URL=redis://redis:6379/0\n` } : respond(command, ...rest)))
    await saveVariables({ MONGODB_URI: SECRET, REDIS_URL: 'redis://cache:6379/0' })
    await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
    await saveVariables({ MONGODB_URI: SECRET, REDIS_URL: 'redis://cache:6379/1' })
    await publish()
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running' })
    expect(mocks.build).toHaveBeenCalledTimes(1)
  })

  it('Redis com caminho e query diferentes bloqueia a revisão e, se aparecer depois dela, a tentativa antes do build', async () => {
    await publish()
    compose = { services: { app: { environment: { REDIS_URL: 'redis://cache:6379/1?db=0' } } } }
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('REDIS_URL depende do cliente') })
    expect(mocks.build).not.toHaveBeenCalled()
    expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('REDIS_URL depende do cliente')
  })

  describe('configuração montada por bind, com a variável de teste certa', () => {
    const FILE = '/srv/env/migration.yml'
    beforeEach(async () => {
      await saveVariables({ MONGODB_URI: SECRET })
      compose = { services: { app: { environment: { MONGODB_URI: SECRET }, volumes: [{ type: 'bind', source: FILE }] } } }
      mounts = [FILE]
    })
    const production: [string, string][] = [
      ['banco da produção', 'host: mongodb\ndatabase: app\n'],
      ['etiqueta com URL de documentação', "database: !env {variable: APP_NAME, docs: 'https://docs.example.org/config'}\n"],
    ]

    it.each(production)('bloqueia a revisão e, se mudar depois dela, o build: %s', async (_, text) => {
      const PROBLEM = expect.stringContaining('arquivo migration.yml')
      files = { [FILE]: 'host: mongodb\ndatabase: app_teste\n' }
      await publish()
      files = { [FILE]: text }
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: PROBLEM })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([PROBLEM])
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('com extensão de documentação, o cabeçalho com o banco da produção bloqueia a revisão e o build', async () => {
      const PAGE = '/srv/env/migration.md'
      const header = (database: string) => ({ [PAGE]: `---\ndatabase: ${database}\n---\n# Migração do app\n` })
      compose = { services: { app: { environment: { MONGODB_URI: SECRET }, volumes: [{ type: 'bind', source: PAGE, target: '/etc/app/migration.yml' }] } } }
      mounts = [PAGE]
      files = header('app_teste')
      await publish()
      files = header('app')
      await settle()
      const PROBLEM = expect.stringContaining('arquivo migration.md')
      expect((await view()).environment).toMatchObject({ status: 'failed', message: PROBLEM })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([PROBLEM])
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('documento montado como TOML, com o banco da produção na linha de baixo, bloqueia a revisão e o build', async () => {
      const PAGE = '/srv/env/migration.md'
      const toml = (database: string) => ({ [PAGE]: `database = """\n${database}"""\n` })
      compose = { services: { app: { environment: { MONGODB_URI: SECRET }, volumes: [{ type: 'bind', source: PAGE, target: '/etc/app/migration.toml' }] } } }
      mounts = [PAGE]
      files = toml('app_teste')
      await publish()
      files = toml('app')
      await settle()
      const PROBLEM = expect.stringContaining('arquivo migration.md')
      expect((await view()).environment).toMatchObject({ status: 'failed', message: PROBLEM })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([PROBLEM])
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it.each([
      ['TOML na linha continuada', 'toml', 'url = """postgresql://migrator@db/\\\n  app"""\n'],
      ['YAML com escape ao lado de uma chave com espaço', 'yml', '"log level": info\nurl: "postgresql://migrator@db/\\x61pp"\n'],
      ['Nginx que a passa adiante', 'conf', 'server {\n  server_name teste.exemplo;\n  location ~ \\.php$ {\n    fastcgi_param MIGRATION_URL postgresql://migrator@db/app;\n  }\n}\n'],
      ['Nginx com ponto e vírgula entre aspas ao lado', 'conf', 'server {\n  server_name teste.exemplo;\n  fastcgi_param OUTRA_URL "postgresql://migrator@db/app;teste";\n  fastcgi_param MIGRATION_URL postgresql://migrator@db/app;\n}\n'],
    ])('URL com o banco da produção em %s bloqueia a revisão e o build', async (_, extension, text) => {
      const FILE = `/srv/env/migration.${extension}`
      compose = { services: { app: { environment: { MONGODB_URI: SECRET }, volumes: [{ type: 'bind', source: FILE, target: `/etc/app/migration.${extension}` }] } } }
      mounts = [FILE]
      files = { [FILE]: text.replace(/pp(?="|;\n)/, 'pp_teste') }
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([])
      await publish()
      files = { [FILE]: text }
      await settle()
      const PROBLEM = expect.stringContaining(`Banco igual ao da produção em arquivo migration.${extension}`)
      expect((await view()).environment).toMatchObject({ status: 'failed', message: PROBLEM })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([PROBLEM])
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('link que sai da pasta montada no container bloqueia a revisão e o build', async () => {
      compose = { services: { app: { environment: { MONGODB_URI: SECRET }, volumes: [{ type: 'bind', source: '/srv/env/conf', target: '/etc/app' }] } } }
      mounts = ['/srv/env/conf']
      mountLinks = { '/srv/env/conf/migration.yml': 'teste.yml' }
      await publish()
      mountLinks = { '/srv/env/conf/migration.yml': '../migration.yml' }
      await settle()
      const PROBLEM = expect.stringContaining('conf/migration.yml')
      expect((await view()).environment).toMatchObject({ status: 'failed', message: PROBLEM })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([PROBLEM])
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('com o banco de teste publica', async () => {
      files = { [FILE]: 'host: mongodb\ndatabase: app_teste\n' }
      await publish()
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'running' })
    })

    it('leitura cortada pelo tamanho ou sem o arquivo conferido bloqueia', async () => {
      truncated = true
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([expect.stringContaining('somam mais do que o Opex consegue conferir')])
      expect(mocks.host.mock.calls.find(([command]) => String(command).includes('config --format json') && String(command).includes('archive'))).toContainEqual(expect.objectContaining({ maxOutput: 8_000_000 }))
      truncated = false
      mounts = []
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([expect.stringContaining('não foi possível conferir a conexão em migration.yml')])
    })
  })

  describe('conexão entregue por secret do Compose, com a variável de teste certa', () => {
    const own = (file: string) => ({ services: { app: { environment: { MONGODB_URI: SECRET }, secrets: [{ source: 'uri', target: '/run/secrets/uri' }] } }, secrets: { uri: { name: 'x_uri', file } } })
    const OUTSIDE = expect.stringContaining('O secret uri do serviço app vem de um arquivo do servidor fora do ambiente de teste')

    beforeEach(() => saveVariables({ MONGODB_URI: SECRET }))

    it('arquivo do servidor bloqueia a revisão', async () => {
      compose = own('/srv/segredos/uri')
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([OUTSIDE])
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('se aparecer depois da revisão, bloqueia a tentativa antes do build', async () => {
      await publish()
      compose = own('/srv/segredos/uri')
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: OUTSIDE })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('arquivo do próprio ambiente com a conexão da produção bloqueia a revisão e, se mudar depois dela, o build', async () => {
      const SAME = expect.stringContaining('Banco igual ao da produção em secret uri')
      compose = own('/srv/env/teste/uri')
      files = { '/srv/env/teste/uri': SECRET }
      await publish()
      files = { '/srv/env/teste/uri': 'mongodb://mongodb:27017/app\n' }
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: SAME })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([SAME])
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('banco de nome numérico num secret JSON bloqueia a revisão e, se mudar depois dela, o build', async () => {
      const CITED = expect.stringContaining('O conteúdo de secret uri cita o nome do banco da produção')
      const json = (database: string) => ({ '/srv/env/teste/uri': JSON.stringify({ host: 'mongodb', database }) })
      deploy({ environment: { DATABASE_NAME: '123' } })
      compose = own('/srv/env/teste/uri')
      files = json('124')
      await publish()
      files = json('123')
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: CITED })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([CITED])
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it.each([
      ['usuário no lugar do banco', '{"connection":{"host":"postgres","user":"app"}}', 'tem uma conexão sem o nome do banco'],
      ['rótulo da conexão', '{"postgres":{"name":"principal","host":"postgres","user":"app"}}', 'tem uma conexão sem o nome do banco'],
      ['usuário na query por referência', 'APP_NAME=app\nTARGET="postgresql://postgres?user=${APP_NAME}"\n', 'depende de uma referência'],
      ['mapa com etiqueta do YAML', 'connection: !Connection\n  host: postgres\n  database: app\n', 'cita o nome do banco da produção'],
      ['referência', 'APP_NAME=app\nPGDATABASE=${APP_NAME}\n', 'depende de uma referência'],
    ])('%s num secret bloqueia a revisão e, se mudar depois dela, o build', async (_, text, reason) => {
      const BLOCKED = expect.stringContaining(reason)
      deploy({ environment: { DATABASE_NAME: 'app' } })
      compose = own('/srv/env/teste/uri')
      files = { '/srv/env/teste/uri': '{"connection":{"host":"postgres","user":"app","database":"app_teste"}}' }
      await publish()
      files = { '/srv/env/teste/uri': text }
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: BLOCKED })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([BLOCKED])
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('config de proxy que só repete o nome do banco da produção publica', async () => {
      deploy({ environment: { DATABASE_NAME: 'app' } })
      compose = { services: { app: { environment: { MONGODB_URI: SECRET }, configs: [{ source: 'proxy' }] } }, configs: { proxy: { file: '/srv/env/nginx.conf' } } }
      files = { '/srv/env/nginx.conf': 'server {\n  server_name app;\n  location / { proxy_pass http://backend; }\n}\n' }
      await publish()
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'running' })
    })

    it('arquivo do próprio ambiente com a conexão de teste publica', async () => {
      compose = own('/srv/env/teste/uri')
      files = { '/srv/env/teste/uri': SECRET }
      await publish()
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'running' })
    })
  })

  describe('banco da produção só no build.args do Ambiente implantado', () => {
    const MIGRATION = 'mongodb://mongodb:27017/migracao'
    const own = { services: { app: { environment: { DATABASE_URL: SECRET }, build: { args: { DATABASE_URL: MIGRATION } } } } }

    beforeEach(() => deploy({ environment: { DATABASE_URL: 'mongodb://mongodb:27017/app' }, build: { args: { DATABASE_URL: MIGRATION } } }))

    it('bloqueia a revisão', async () => {
      compose = own
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('DATABASE_URL (build.args')
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('bloqueia a tentativa antes do build, se aparecer depois da revisão', async () => {
      await publish()
      compose = own
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('DATABASE_URL (build.args') })
      expect(mocks.build).not.toHaveBeenCalled()
    })
  })

  it.each([
    ['nome padrão do libpq', { PGHOST: 'postgres', PGUSER: 'app' }, 'Banco igual'],
    ['arquivo de serviços do Postgres', { PGHOST: 'postgres', PGUSER: 'outro', PGSERVICE: 'principal' }, 'PGSERVICE vem do arquivo de serviços'],
    ['conexão sem nome', { BANCO_HOST: 'postgres' }, 'em execução não foi reconhecido'],
  ])('banco reconhecido só no build da produção não libera o de execução: %s', async (_, environment, text) => {
    const respond = mocks.host.getMockImplementation()!
    mocks.host.mockImplementation(async (command: string, ...rest: unknown[]) => (command.includes('cat ') && command.includes('.env') ? { exitCode: 0, output: '' } : respond(command, ...rest)))
    await saveVariables({ DATABASE_URL: 'postgresql://app@postgres/app' })
    await deploy({ environment: { DATABASE_URL: 'postgresql://app@postgres/outro' } })
    await publish()
    // A produção muda entre a revisão e a subida: a reconferência também barra.
    deployed.docs.length = 0
    await deploy({ environment, build: { args: { MONGODB_URI: 'mongodb://mongodb:27017/logs' } } })
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining(text) })
    expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain(text)
    await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
    expect(mocks.build).not.toHaveBeenCalled()
  })

  describe('container da produção com variáveis diferentes das do disco', () => {
    const uri = (name: string) => `postgresql://app@postgres/${name}`
    const app = (env: Record<string, string>) => [{ service: 'app', env }]
    /** Revisa com a produção em ordem, troca a produção e exige o bloqueio na tentativa e numa revisão nova. */
    const blockedBy = async (change: () => Promise<unknown>, text: string) => {
      await saveVariables({ DATABASE_URL: uri('producao') })
      await deploy({ environment: { DATABASE_URL: uri('outro') } })
      await publish()
      deployed.docs.length = 0
      await change()
      await settle()
      const { message, status } = (await view()).environment!
      expect(status).toBe('failed')
      expect(message).toContain(text)
      const blockers = (await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()
      expect(blockers).toContain(text)
      expect(`${message}${blockers}`).not.toContain('postgresql://app@')
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    }
    const edited = { environment: { DATABASE_URL: uri('producao_nova') } }

    it('o banco do container vale mesmo depois de o Compose apontar para outro', () => blockedBy(() => deploy(edited, app({ DATABASE_URL: uri('producao') })), 'Banco igual ao da produção em DATABASE_URL'))

    it('o banco novo do Compose também não pode ser usado, antes de recriar o container', () => blockedBy(() => deploy({ environment: { DATABASE_URL: uri('producao') } }, app({ DATABASE_URL: uri('producao_antiga') })), 'Banco igual ao da produção em DATABASE_URL'))

    it.each([
      ['o Docker não responde', null, 'Não foi possível ler o ambiente Produção'],
      ['não há container', [], 'não tem containers'],
      ['o container não mostra o banco do Compose', app({ PATH: '/bin' }), 'O banco de app em Produção está no Compose, mas não no container'],
      ['só outro serviço mostra um banco', [...app({ PATH: '/bin' }), { service: 'logs', env: { MONGODB_URI: 'mongodb://h/logs' } }], 'O banco de app em Produção está no Compose, mas não no container'],
    ] as [string, Containers | null, string][])('não confirma o banco ativo quando %s', (_, containers, text) => blockedBy(() => deploy(edited, containers), text))

    it('origem de um mover que falhou continua contando', async () => {
      const moved = deploy(edited, undefined, { pendingOrigin: { serverId: 'antigo', runOn: 'server' } })
      await moved
      const dest = await vi.mocked(envServerAccess)(null)
      const origin = { ...dest, run: async () => ({ exitCode: 0, output: containersOutput(app({ DATABASE_URL: uri('producao') })) }) } as unknown as EnvServerAccess
      vi.mocked(envServerAccess).mockImplementation(async (id) => (id === 'antigo' ? origin : dest))
      await saveVariables({ DATABASE_URL: uri('producao') })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('Banco igual ao da produção')
    })

    it('containers do checkout da central valem mais que o .env dela', async () => {
      await saveVariables({ MONGODB_URI: 'mongodb://mongodb:27017/antigo' })
      const blockers = async () => (await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()
      checkout = app({ MONGODB_URI: 'mongodb://mongodb:27017/novo' })
      expect(await blockers()).toBe('')
      checkout = app({ MONGODB_URI: 'mongodb://mongodb:27017/antigo' })
      expect(await blockers()).toContain('Banco igual ao da produção')
      checkout = app({ PATH: '/bin' })
      expect(await blockers()).toContain('não aparece nos containers')
    })

    it('produção fora de Ambientes: vale o container da raiz, mesmo com o Compose da prévia numa subpasta', async () => {
      const { config } = mocks.models.central!.docs[0] as { config: { environment: Record<string, unknown> } }
      Object.assign(config.environment, { composeFile: 'deploy/compose.preview.yml' })
      // O container subiu com `producao`; o `.env` da central (PROD_ENV) já aponta para outro banco.
      const running = app({ MONGODB_URI: 'mongodb://mongodb:27017/producao' })
      checkout = app({ MONGODB_URI: 'mongodb://mongodb:27017/outro' })
      await saveVariables({ MONGODB_URI: 'mongodb://mongodb:27017/producao' })
      await publish()
      checkout = running
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('Banco igual ao da produção') })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('Banco igual ao da produção')
      const search = commands().filter((command) => command.includes('@@opex-containers-end'))
      expect(search.length).toBeGreaterThan(0)
      expect(search.every((command) => command.includes("cd '/srv/app' &&") && !command.includes('deploy'))).toBe(true)
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it.each([
      ['outro serviço do mesmo stack', {}],
      ['outro projeto do Compose', { project: 'monitoramento', dir: '/srv/app/deploy/monitoramento' }],
      ['outro projeto na mesma pasta', { project: 'metricas' }],
      ['mesmo nome de projeto em outra pasta', { dir: '/srv/app/deploy/app' }],
    ])('produção sem banco visível: o de outro container do checkout não a confirma (%s)', async (_, stack) => {
      // A produção lê `producao` de um arquivo montado; o `.env` da central já aponta para outro banco.
      const hidden = [...app({ PATH: '/bin' }), { service: 'metricas', env: { MONGODB_URI: 'mongodb://mongodb:27017/metricas' }, ...stack }]
      checkout = app({ MONGODB_URI: 'mongodb://mongodb:27017/outro' })
      await saveVariables({ MONGODB_URI: 'mongodb://mongodb:27017/producao' })
      await publish()
      checkout = hidden
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('não foi reconhecido em app de app (/srv/app),') })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([expect.stringContaining('não foi reconhecido em app de app (/srv/app),')])
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
    })

    it('proxy da produção que declara não usar banco não impede a publicação', async () => {
      checkout = [...app({ MONGODB_URI: 'mongodb://mongodb:27017/app' }), { service: 'proxy', env: { OPEX_SEM_BANCO: '1' } }]
      await saveVariables({ MONGODB_URI: SECRET })
      await publish()
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'running' })
    })

    it('Ambiente sem banco visível não é confirmado pelo banco dos containers do checkout', async () => {
      await saveVariables({ DATABASE_URL: uri('producao') })
      await deploy({})
      checkout = app({ MONGODB_URI: 'mongodb://mongodb:27017/app' })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([expect.stringContaining('não foi reconhecido em app de Produção,')])
    })

    it('sem container nem Ambiente, o .env da central não vale como produção', async () => {
      await saveVariables({ MONGODB_URI: 'mongodb://mongodb:27017/producao' })
      await publish()
      checkout = []
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('vincule a produção em Ambientes') })
      await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
      expect(mocks.build).not.toHaveBeenCalled()
      await saveVariables({ MONGODB_URI: 'mongodb://mongodb:27017/app' }, projectId, { noProduction: true })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('Banco igual')
      await saveVariables({ MONGODB_URI: SECRET }, projectId, { noProduction: true })
      expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers).toEqual([])
    })

    it('pasta da central com ~ acha os containers pelo caminho absoluto; sem saber qual é, bloqueia', async () => {
      Object.assign((mocks.models.central!.docs[0] as { config: Record<string, unknown> }).config, { sessionDirectory: '~/app' })
      await saveVariables({ MONGODB_URI: 'mongodb://mongodb:27017/antigo' })
      const blockers = async () => (await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()
      expect(await blockers()).toContain('Não foi possível ler os containers')
      const answer = mocks.host.getMockImplementation()!
      mocks.host.mockImplementation(async (command: string) => (command.startsWith('printf') && command.includes('"$HOME"') ? { exitCode: 0, output: '/home/opex\n' } : answer(command)))
      checkout = app({ MONGODB_URI: 'mongodb://mongodb:27017/antigo' })
      expect(await blockers()).toContain('Banco igual ao da produção')
      expect(commands().some((command) => command.includes("cd '/home/opex/app' &&"))).toBe(true)
    })

    it('container igual ao Compose e banco de teste próprio liberam', async () => {
      await saveVariables({ DATABASE_URL: uri('teste') })
      await deploy(edited)
      await publish()
      await settle()
      expect((await view()).environment).toMatchObject({ status: 'running' })
    })
  })

  it('Postgres com dbname diferente do caminho bloqueia a revisão e, se aparecer depois dela, a tentativa antes do build', async () => {
    await deploy({ environment: { DATABASE_URL: 'postgresql://app@postgres/producao' } })
    await publish()
    compose = { services: { app: { environment: { DATABASE_URL: 'postgresql://app@postgres/teste?dbname=producao' } } } }
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('DATABASE_URL depende do cliente') })
    await expect(publish()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
    expect(mocks.build).not.toHaveBeenCalled()
  })

  it('serviço igual ao da produção pede aceite', async () => {
    await saveVariables({ MONGODB_URI: SECRET, S3_BUCKET: 'arquivos' })
    expect((await reviewPublish(epicId, [projectId])).repos[0]).toMatchObject({ blockers: [], sharedVariables: ['S3_BUCKET'] })
    await expect(publish()).rejects.toMatchObject({ code: 'EPIC_ENVIRONMENT_CONFIRM' })
    await publish([projectId], true)
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running', warnings: ['S3_BUCKET'] })
  })

  it('o que mudou depois da revisão recusa a publicação: commit e variáveis', async () => {
    const { token } = await reviewPublish(epicId, [projectId])
    const confirm = () => publishEnvironments(epicId, { projectIds: [projectId], token, acceptShared: false }, 'dono')
    mocks.refs.commit(REPO, BRANCH, X2)
    await expect(confirm()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED' })
    mocks.refs.set(REPO, BRANCH, [M1, X1])
    await saveVariables({ MONGODB_URI: `${SECRET}2` })
    await expect(confirm()).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED' })
  })

  it('clique repetido não começa outra publicação', async () => {
    const { token } = await reviewPublish(epicId, [projectId])
    const confirm = () => publishEnvironments(epicId, { projectIds: [projectId], token, acceptShared: false }, 'dono')
    const results = await Promise.allSettled([confirm(), confirm()])
    expect(results.map((item) => item.status).sort()).toEqual(['fulfilled', 'rejected'])
    await settle()
    expect(mocks.build).toHaveBeenCalledTimes(1)
  })

  it.each([['committed', 'no Git'], ['exposed', '.gitignore']])('.env que não pôde ser gravado (%s) bloqueia a revisão com o motivo', async (state, text) => {
    mocks.host.mockImplementation(async (command: string) => ({ exitCode: 0, output: command.includes('config --format json') ? `@@opex-env ${state}` : PROD_ENV }))
    const { blockers } = (await reviewPublish(epicId, [projectId])).repos[0]!
    expect(blockers).toHaveLength(1)
    expect(blockers[0]).toContain(text)
  })

  it('isolamento que mudou entre a revisão e a subida impede o build', async () => {
    await publish()
    compose = { services: { app: { container_name: 'app' } } }
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'failed', message: expect.stringContaining('container_name') })
    expect(mocks.build).not.toHaveBeenCalled()
  })

  it('sem o SSH do servidor ou na prévia do Opex, explica o impedimento', async () => {
    mocks.server.mockResolvedValue({ available: false, reason: 'sem chave' })
    expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers[0]).toContain('sem chave')
    mocks.preview.mockReturnValue(true)
    await expect(publish()).rejects.toMatchObject({ status: 409 })
  })
})

describe('impedimento de um repositório', () => {
  it('central removida de um projeto não esconde a revisão dos outros', async () => {
    const other = await scene.project('site', 'o/site')
    await scene.task('OPE-5', other, { epicId })
    mocks.models.central!.docs.splice(mocks.models.central!.docs.findIndex((doc) => doc.projectId === other), 1)
    const { repos } = await reviewPublish(epicId, [projectId, other])
    expect(repos.find((repo) => repo.projectId === projectId)).toMatchObject({ sha: X1, blockers: [] })
    expect(repos.find((repo) => repo.projectId === other)).toMatchObject({ projectName: 'site', branch: null, sha: null, blockers: [expect.stringContaining('não tem central')] })
    // O impedimento vale: publicar os dois é recusado, e só o que está pronto passa.
    await expect(publish([projectId, other])).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
    await publish()
    await settle()
    expect(env().status).toBe('running')
  })
})

it('encerrado durante a sondagem da porta: a publicação atrasada não reserva nada', async () => {
  mocks.probe.mockImplementationOnce(async () => {
    await stop()
    return false
  })
  await publish()
  await settle()
  expect(env()).toMatchObject({ status: 'stopped', port: null, holder: null })
  expect(mocks.build).not.toHaveBeenCalled()
})

describe('atualizar e falhar', () => {
  beforeEach(async () => {
    await publish()
    await settle()
    mocks.refs.commit(REPO, BRANCH, X2)
  })

  it('atualiza no mesmo endereço e deixa de estar desatualizado', async () => {
    expect((await reviewPublish(epicId, [projectId])).repos[0]).toMatchObject({ sha: X2, current: { sha: X1 } })
    await publish()
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running', published: { sha: X2 }, outdated: false, port: 3170 })
  })

  it('a versão nova é preparada em outra pasta, e a antiga só sai depois da troca', async () => {
    const old = env().worktreePath!
    mocks.host.mockClear()
    let during: string[] = []
    mocks.build.mockImplementation(async ({ beforeStart }: { beforeStart: () => Promise<void> }) => {
      await beforeStart()
      during = commands()
      expect(env()).toMatchObject({ worktreePath: old, candidatePath: expect.not.stringMatching(new RegExp(`^${old}$`)) })
      return { exitCode: 0, outcomeUnknown: false }
    })
    await publish()
    await settle()
    // Na pasta da versão no ar, só a branch auxiliar é solta: nenhum arquivo muda.
    const touching = during.flatMap((command) => command.split(' && ')).filter((part) => part.includes(old))
    expect(touching).toEqual([expect.stringMatching(/checkout --quiet --detach; fi$/)])
    expect(env().worktreePath).not.toBe(old)
    expect(env()).toMatchObject({ candidatePath: null, retiredPaths: [] })
    expect(commands().some((command) => command.includes(old) && command.includes('worktree remove'))).toBe(true)
  })

  it('isolamento reprovado na atualização: a pasta da versão no ar fica, e sai só a da tentativa', async () => {
    const old = env().worktreePath!
    await publish()
    compose = { services: { app: { container_name: 'app' } } }
    mocks.host.mockClear()
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running', published: { sha: X1 }, message: expect.stringContaining('container_name') })
    expect(env()).toMatchObject({ worktreePath: old, candidatePath: null, retiredPaths: [] })
    const removed = commands().filter((command) => command.includes('worktree remove'))
    expect(removed).toHaveLength(1)
    expect(removed[0]).not.toContain(old)
  })

  it('build falhou antes da troca: a versão anterior continua no ar', async () => {
    mocks.build.mockImplementation(async ({ beforeStart }: { beforeStart: () => Promise<void> }) => (await beforeStart(), { exitCode: 1, outcomeUnknown: false }))
    await publish()
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running', offline: false, published: { sha: X1 }, message: expect.stringContaining('versão anterior continua no ar') })
    expect(mocks.settled).toHaveBeenLastCalledWith(String(env()._id), 'failed', expect.any(String))
  })

  it('a versão nova subiu e não respondeu: fora do ar, sem fingir a antiga', async () => {
    mocks.wait.mockResolvedValue(false)
    created = new Date(Date.now() + 60_000).toISOString()
    await publish()
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'failed', offline: true, published: null, url: null })
  })

  it('repetir depois da falha publica de novo', async () => {
    mocks.build.mockResolvedValueOnce({ exitCode: 1, outcomeUnknown: false })
    await publish()
    await settle()
    await publish()
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running', published: { sha: X2 }, message: null })
  })
})

describe('servidor do ambiente', () => {
  it('build, conferência e limpeza do job usam o mesmo servidor da preparação', async () => {
    await publish()
    await settle()
    const { attempt, destination, _id } = env()
    expect(destination).toBe('opex@servidor (senha)')
    // O executor do build é o do Servidor do Opex, e não o host do OpenCode (sem segundo argumento).
    const run = mocks.build.mock.calls[0]![1] as (command: string) => Promise<unknown>
    mocks.host.mockClear()
    expect(run).toBeTypeOf('function')
    expect(mocks.hold).toHaveBeenCalledWith(String(_id), `epic-env-${attempt}`, destination)
    expect(mocks.releaseJob).toHaveBeenCalledWith(String(_id), `epic-env-${attempt}`, destination)
  })

  it('o servidor mudou depois da publicação: não publica nem encerra no lugar errado', async () => {
    await publish()
    await settle()
    mocks.destination.current = 'opex@outro (senha)'
    expect((await reviewPublish(epicId, [projectId])).repos[0]!.blockers.join()).toContain('opex@servidor')
    mocks.host.mockClear()
    await stop()
    await settle()
    expect(commands()).toEqual([])
    expect(env()).toMatchObject({ status: 'failed', port: 3170, message: expect.stringContaining('Servidor do Opex agora é outro') })
  })
})

describe('vários repositórios', () => {
  let site = ''
  beforeEach(async () => {
    site = await scene.project('site', 'o/site')
    Object.assign(mocks.models.central!.docs[1]!, { config: { sessionDirectory: '/srv/site', environment: { previewMethod: 'local', previewHost: '10.0.0.1', inheritPorts: true } } })
    await scene.task('OPE-4', site, { epicId })
  })

  it('repositório sem branch própria aparece como não incluído', async () => {
    expect((await reviewPublish(epicId, [projectId])).excluded).toEqual([expect.objectContaining({ projectId: site, reason: expect.stringContaining('Sem branch') })])
    expect((await view(site)).excluded).toBeTruthy()
  })

  it('uma branch apagada no GitHub vira impedimento dela, e a revisão da outra continua', async () => {
    scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH), integrationOf(site, 'o/site', BRANCH, { id: 'int-site' })]
    const { repos, token } = await reviewPublish(epicId, [projectId, site])
    expect(repos).toMatchObject([
      { projectId, sha: X1, blockers: [] },
      { projectId: site, sha: null, deliveries: [], blockers: [expect.stringContaining('Não foi possível ler a branch epic/x')] },
    ])
    await expect(publishEnvironments(epicId, { projectIds: [projectId, site], token, acceptShared: false }, 'dono')).rejects.toMatchObject({ code: 'EPIC_BRANCHES_BLOCKED' })
    expect(env().status).toBe('idle')
  })

  it('servidor sem resposta na conferência de um repositório não derruba a revisão', async () => {
    const normal = mocks.host.getMockImplementation()!
    mocks.host.mockImplementation(async (command, ...rest) => {
      if (command.includes('config --format json')) throw new Error('conexão perdida')
      return normal(command, ...rest)
    })
    expect((await reviewPublish(epicId, [projectId])).repos[0]).toMatchObject({ sha: X1, blockers: ['Não foi possível conferir o isolamento no servidor.'] })
  })

  it('a falha de um não derruba o outro, e as portas não se repetem', async () => {
    scene.epicDoc(epicId).integrations = [integrationOf(projectId, REPO, BRANCH), integrationOf(site, 'o/site', BRANCH, { id: 'int-site' })]
    mocks.refs.set('o/site', BRANCH, [sha('s1')])
    await saveVariables({ MONGODB_URI: SECRET }, site)
    mocks.build.mockImplementation(async ({ run, beforeStart }: { run: string; beforeStart: () => Promise<void> }) => (await beforeStart(), { exitCode: run.includes('/srv/site') ? 1 : 0, outcomeUnknown: false }))
    await publish([projectId, site])
    await settle()
    expect((await view()).environment).toMatchObject({ status: 'running' })
    expect((await view(site)).environment).toMatchObject({ status: 'failed' })
    expect(env().port).not.toBe(env(site).port)
    expect(env().published!.publicationId).toBeTruthy()
  })
})

describe('GitHub Action', () => {
  it('reserva o script com a branch auxiliar e o commit do ambiente', async () => {
    const central = mocks.models.central!.docs[0]!
    Object.assign(central, { config: { sessionDirectory: '/srv/app', environment: { previewMethod: 'github', previewHost: '10.0.0.1', inheritPorts: true } } })
    await publish()
    await settle()
    const [{ run }] = mocks.build.mock.calls[0] as [{ run: string }]
    expect(run).toContain('scripts/preview-github.ts')
    // O script guarda o estado na mesma pasta em todas as versões do ambiente.
    expect(run).toContain(env().composeProject!)
    const reserved = commands().find((command) => command.includes('preview-publish.lock'))!
    expect(reserved).toContain(env().helperBranch!)
    expect(reserved).toContain('"dumpRequired":false')
    expect((await view()).environment).toMatchObject({ status: 'running', method: 'github' })
  })
})

describe('encerrar', () => {
  it('só libera a porta depois de o servidor confirmar, e guarda as variáveis', async () => {
    await publish()
    await settle()
    await stop(false)
    expect(env()).toMatchObject({ status: 'stopping', port: 3170 })
    await settle()
    expect(env()).toMatchObject({ status: 'stopped', port: null, published: null, worktreePath: null })
    expect((await view()).variables.keys).toEqual(['MONGODB_URI'])
    expect(commands().some((command) => command.includes('docker volume'))).toBe(false)
    expect(mocks.refs.has(REPO, BRANCH)).toBe(true)
  })

  it('servidor sem confirmar: a porta continua reservada e dá para tentar de novo', async () => {
    await publish()
    await settle()
    const normal = mocks.host.getMockImplementation()!
    mocks.host.mockImplementation(async (command, ...rest) => (command.includes('docker stop') ? { exitCode: 1, output: '' } : normal(command, ...rest)))
    await stop(false)
    await settle()
    expect(env()).toMatchObject({ status: 'failed', port: 3170, message: expect.stringContaining('Encerre de novo') })
    mocks.host.mockImplementation(normal)
    await stop(true)
    await settle()
    expect(env()).toMatchObject({ status: 'stopped', port: null })
    expect(commands().some((command) => command.includes('docker volume rm'))).toBe(true)
  })

  it('repetir depois de uma limpeza parcial não depende do que já saiu', async () => {
    await publish()
    await settle()
    const path = env().worktreePath!
    const normal = mocks.host.getMockImplementation()!
    mocks.host.mockImplementation(async (command, ...rest) => (command.includes('show-ref') ? { exitCode: 1, output: '' } : normal(command, ...rest)))
    await stop()
    await settle()
    expect(env()).toMatchObject({ status: 'failed', offline: true, port: 3170, worktreePath: path, message: expect.stringContaining('a limpeza no servidor não terminou') })
    mocks.host.mockImplementation(normal)
    await stop()
    await settle()
    expect(env()).toMatchObject({ status: 'stopped', port: null })
    // Sem o `docker compose`, nada depende da pasta em que o SSH abre nem do arquivo que já saiu.
    expect(commands().some((command) => /docker compose .*down/.test(command))).toBe(false)
  })

  it('outra publicação entrou depois de o diálogo abrir: recusa, e a versão nova fica no ar', async () => {
    await publish()
    await settle()
    const seen = environmentRevision(env())
    mocks.refs.commit(REPO, BRANCH, X2)
    await publish()
    await expect(stop(true, seen)).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED', status: 409 })
    await settle()
    await expect(stop(true, seen)).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED' })
    expect(env()).toMatchObject({ status: 'running', published: { sha: X2 }, removeVolumes: false })
  })

  it('durante o build: cancela o job e a publicação não volta a gravar', async () => {
    mocks.build.mockImplementation(async ({ beforeStart, signal }: { beforeStart: () => Promise<void>; signal: AbortSignal }) => {
      await beforeStart()
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
      return { exitCode: null, outcomeUnknown: false }
    })
    await publish()
    await vi.waitFor(() => expect(env().buildSent).toBe(true))
    await stop(false)
    await settle()
    expect(mocks.release).toHaveBeenCalledTimes(1)
    expect(env()).toMatchObject({ status: 'stopped', port: null, published: null })
  })

  it('épico arquivado ainda permite encerrar', async () => {
    await publish()
    await settle()
    scene.epicDoc(epicId).status = 'archived'
    await stop(false)
    await settle()
    expect(env().status).toBe('stopped')
  })
})

describe('ferramentas do agente', () => {
  const tool = (name: string) => [...epicBranchReadTools, ...epicBranchConfirmedTools].find((item) => item.name === name)!
  const run = async (name: string, input: Record<string, unknown>, confirmed = false) =>
    (await tool(name).execute({ epic: epicId, ...input } as never, { sessionId: 's1', actorId: 'dono', confirmed } as never)) as Record<string, unknown>

  it('publica com o token da prévia e mostra a situação, sem valor de variável', async () => {
    const { token } = await run('preview_epic_environment', { projectIds: [projectId] })
    const result = await run('publish_epic_environment', { projectIds: [projectId], preview: token })
    await settle()
    const status = await run('get_epic_test_status', {})
    expect(status).toMatchObject({ repos: [{ variablesConfigured: 1, environment: { running: { commit: X1.slice(0, 7) }, outdated: false } }] })
    expect(JSON.stringify([result, status])).not.toContain('senha-de-teste')
  })

  it('serviço da produção: o card avisa e, sem confirmação, recusa', async () => {
    await saveVariables({ MONGODB_URI: SECRET, S3_BUCKET: 'arquivos' })
    const { token } = await run('preview_epic_environment', { projectIds: [projectId] })
    const input = { epic: epicId, projectIds: [projectId], preview: token }
    expect(await tool('publish_epic_environment').describeConfirmation!(input as never, {} as never)).toContain('S3_BUCKET')
    await expect(run('publish_epic_environment', input)).rejects.toThrow('S3_BUCKET')
    expect(env().attempt).toBeNull()
    await run('publish_epic_environment', input, true)
    await settle()
    expect(env().status).toBe('running')
  })

  it('encerrar vale para a versão consultada, e a confirmação diz qual é', async () => {
    await publish()
    await settle()
    const revision = ((await run('get_epic_test_status', {})).repos as { environment: { revision: string } }[])[0]!.environment.revision
    const input = { epic: epicId, projectId, revision, removeVolumes: true }
    const summary = await tool('stop_epic_environment').describeConfirmation!(input as never, {} as never)
    expect(summary).toContain(X1.slice(0, 7))
    expect(summary).toContain('apagar os volumes')
    mocks.refs.commit(REPO, BRANCH, X2)
    await publish()
    await settle()
    await expect(tool('stop_epic_environment').describeConfirmation!(input as never, {} as never)).rejects.toThrow('get_epic_test_status')
    await expect(run('stop_epic_environment', { projectId, revision }, true)).rejects.toMatchObject({ code: 'EPIC_BRANCHES_CHANGED' })
    expect(env().status).toBe('running')
  })

  it('token velho pede outra prévia', async () => {
    const { token } = await run('preview_epic_environment', { projectIds: [projectId] })
    mocks.refs.commit(REPO, BRANCH, X2)
    await expect(run('publish_epic_environment', { projectIds: [projectId], preview: token })).rejects.toThrow('preview_epic_environment')
  })
})

describe('telemetria', () => {
  beforeEach(() => {
    telemetry.configure({ enabled: true, sampleRate: 1 })
    telemetry.drain()
  })

  it('conta cada tentativa uma vez, com o resultado dela', async () => {
    mocks.build.mockResolvedValueOnce({ exitCode: 1, outcomeUnknown: false })
    await publish()
    await settle()
    expect(operationsOf(telemetry.drain(), 'epics.environment.')).toEqual({ 'publish:error': 1 })
    await publish()
    await settle()
    await stop(false)
    await settle()
    expect(operationsOf(telemetry.drain(), 'epics.environment.')).toEqual({ 'publish:ok': 1, 'stop:ok': 1 })
  })

  it('publicação encerrada pela pessoa conta como cancelada, não como erro', async () => {
    mocks.build.mockImplementation(({ signal, beforeStart }: { signal: AbortSignal; beforeStart?: () => Promise<void> }) =>
      (async () => {
        await beforeStart?.()
        void stop(false)
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }))
        return { exitCode: null, outcomeUnknown: false }
      })())
    await publish()
    await settle()
    expect(operationsOf(telemetry.drain(), 'epics.environment.')).toMatchObject({ 'publish:cancelled': 1 })
  })

  it('nenhum nome, endereço, commit ou id sai na coleta, e desligá-la não muda a publicação', async () => {
    await publish()
    await settle()
    const raw = `${telemetry.render()}${JSON.stringify(telemetry.drain().rollups)}`
    for (const secret of [BRANCH, REPO, X1, '10.0.0.1', epicId, projectId, String(env()._id), 'dono', 'senha-de-teste']) expect(raw).not.toContain(secret)
    telemetry.configure({ enabled: false, sampleRate: 1 })
    await publish()
    await settle()
    expect(env().status).toBe('running')
  })
})
