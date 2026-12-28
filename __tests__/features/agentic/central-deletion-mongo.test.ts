import { randomUUID } from 'node:crypto'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { once } from 'node:events'
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { parse } from 'yaml'
import { persistRouteGuard } from '../../../scripts/deploy-production'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import mongoose from 'mongoose'
import { AgenticCentral, AgenticEvent, AgenticWorkbench } from '@/lib/db/models/Agentic'
import { insertInCentral, recoverReservation, reopenFilter } from '@/features/agentic/server/central-deletion'
import { deleteCentral } from '@/features/agentic/server/centrals'
import { withLinksLock } from '@/features/epics/server/lock'
import * as centrals from '@/features/agentic/server/centrals'
import { startWorkbench } from '@/features/agentic/server/workflow'
import { DEFAULT_AGENTIC_SETTINGS, defaultCentralConfig } from '@/features/agentic/schemas'

vi.unmock('@/lib/db/models/Epic')

vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(), recordAudit: vi.fn(), AcaoAuditoria: { EXCLUIR: 'EXCLUIR' } }))
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: vi.fn(async () => undefined) }))
vi.mock('@/features/agentic/server/files', () => ({ deleteWorkbenchFiles: vi.fn(), loadClaimableFiles: async () => [] }))
vi.mock('@/features/refinement/server/service', () => ({ refinementSnapshot: async () => null }))
vi.mock('@/features/tasks/server/service', () => ({ getTask: async () => ({ project: { id: 'p1' }, code: 'OPE-1', title: 'Teste', taskType: 'feature' }) }))
vi.mock('@/features/agentic/server/settings', () => ({
  loadAgenticSettings: async () => ({ settings: DEFAULT_AGENTIC_SETTINGS }),
  agenticAvailability: async () => ({ available: true }),
}))
vi.mock('@/features/agentic/server/attention', () => ({ forgetWorkbenchAttention: vi.fn() }))
vi.mock('@/features/ai/server/agent-memory-service', () => ({ archiveCentralMemories: vi.fn() }))
vi.mock('@/features/agentic/server/forks', () => ({ deleteCentralForks: vi.fn() }))
vi.mock('@/features/epics/server/deliveries', () => ({ preserveWorkbenchDelivery: vi.fn() }))

// Nunca usa a URI do app. Cada execução tem banco próprio no Mongo descartável de testes.
const db = `opex_test_${randomUUID().replaceAll('-', '')}`
const other = mongoose.createConnection()
let server: ChildProcess | undefined
let directory: string | undefined
let container: string | undefined
const exec = promisify(execFile)
async function runnerMongo(name: string, docker = async (args: string[]) => (await exec('docker', args, { timeout: 120_000 })).stdout) {
  await docker(['run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::27017', 'mongo:8.0'])
  const stdout = await docker(['port', name, '27017/tcp'])
  return Number(stdout.trim().split(':').at(-1))
}
function mongoPort(env: Record<string, string | undefined>, runner: () => Promise<number>) {
  if (env.TEST_MONGO_PORT) return Number(env.TEST_MONGO_PORT)
  return env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' ? runner() : localMongo()
}
async function localMongo() {
  directory = await mkdtemp(join(tmpdir(), 'opex-test-'))
  const child = spawn(process.env.TEST_MONGOD_BINARY || 'mongod', [
    '--dbpath', directory, '--bind_ip', '127.0.0.1', '--port', '0', '--nounixsocket',
  ], { stdio: ['ignore', 'pipe', 'inherit'] })
  server = child
  return new Promise<number>((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', () => reject(new Error('MongoDB de testes encerrado')))
    createInterface({ input: child.stdout }).on('line', line => {
      if (line.includes('Waiting for connections')) resolve(Number(JSON.parse(line).attr.port))
    })
  })
}
beforeAll(async () => {
  const port = await mongoPort(process.env, () => {
    container = `opex-mongo-${randomUUID()}`
    return runnerMongo(container)
  })
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Informe TEST_MONGO_PORT de um MongoDB descartável em loopback')
  const uri = `mongodb://127.0.0.1:${port}/${db}`
  await Promise.all([mongoose.connect(uri, { autoIndex: false }), other.openUri(uri, { autoIndex: false })])
}, 160_000)
afterAll(async () => {
  try {
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
  } finally {
    await Promise.all([other.close(), mongoose.disconnect()])
    if (container) await exec('docker', ['rm', '-f', container])
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit')
      server.kill()
      await exit
    }
    if (directory) await rm(directory, { recursive: true, force: true })
  }
})

it('rollback por tag e reexecução com Compose antigo impedem a imagem antiga de chegar à aprovação', async () => {
  const image = await mkdtemp(join(tmpdir(), 'opex-rollback-'))
  const compose = parse(await readFile('docker-compose.deploy.yml', 'utf8'))
  const [node, ...args] = compose.services.app.command as string[]
  expect(node).toBe('node')
  const centralId = new mongoose.Types.ObjectId().toHexString()
  const { insertedId } = await other.collection('agentic_workbenches').insertOne({
    centralId, taskId: randomUUID(), stage: 'preview', runState: 'idle', pr: null,
    gitRoute: { mode: 'isolated', target: 'epic/x', finalTarget: 'main' },
  })
  try {
    // Simula a aprovação no executor anterior: ignora gitRoute e aponta para main.
    await writeFile(join(image, 'server.js'), `
      const { MongoClient, ObjectId } = require(${JSON.stringify(require.resolve('mongoose'))}).mongo
      const client = new MongoClient(process.env.TEST_URI)
      async function approve() {
        if (process.opexEpicRoutesRuntime === 'v1') return console.log('compatível')
        await client.db().collection('agentic_workbenches').updateOne(
          { _id: new ObjectId('${insertedId}'), stage: 'preview' }, { $set: { pr: { base: 'main' } } })
      }
      approve().finally(() => client.close())
    `)
    const opts = { cwd: image, env: { TEST_URI: `mongodb://127.0.0.1:${other.port}/${db}` } }
    await expect(exec(process.execPath, args, opts)).rejects.toMatchObject({ stderr: expect.stringContaining("Cannot find module './epic-routes-v1.cjs'") })
    const row = () => other.collection('agentic_workbenches').findOne({ _id: insertedId })
    expect(await row()).toMatchObject({ stage: 'preview', pr: null })
    // O deploy anterior repõe os YAML, mas mantém o env_file do diretório de produção.
    const envFile = join(image, '.env')
    const custom = 'PORT=3100\nNODE_OPTIONS=--max-old-space-size=4096\n'
    await writeFile(envFile, custom)
    await exec('bash', ['-c', persistRouteGuard(envFile)])
    expect(await readFile(envFile, 'utf8')).toBe(custom)
    await writeFile(envFile, 'PORT=3100')
    await exec('bash', ['-c', persistRouteGuard(envFile)])
    await exec('bash', ['-c', persistRouteGuard(envFile)])
    await writeFile(join(image, 'docker-compose.yml'), 'services:\n  app:\n    env_file: [.env]\n')
    await writeFile(join(image, 'docker-compose.deploy.yml'), 'services:\n  app:\n    image: opex:anterior\n    pull_policy: never\n')
    const base = parse(await readFile(join(image, 'docker-compose.yml'), 'utf8')).services.app
    const override = parse(await readFile(join(image, 'docker-compose.deploy.yml'), 'utf8')).services.app
    const saved = await readFile(join(image, base.env_file[0]), 'utf8')
    expect(saved).toBe('PORT=3100\nNODE_OPTIONS=--require=/app/epic-routes-v1.cjs\n')
    const guarded = { ...opts, env: { ...opts.env, NODE_OPTIONS: saved.split('NODE_OPTIONS=')[1]!.trim().replace('/app/', `${image}/`) } }
    const [, ...oldArgs] = override.command ?? ['node', 'server.js']
    await expect(exec(process.execPath, oldArgs, guarded)).rejects.toMatchObject({ stderr: expect.stringContaining(`Cannot find module '${image}/epic-routes-v1.cjs'`) })
    expect(await row()).toMatchObject({ stage: 'preview', pr: null })
    await copyFile('scripts/epic-routes-v1.cjs', join(image, 'epic-routes-v1.cjs'))
    expect((await exec(process.execPath, args, guarded)).stdout).toContain('compatível')
    expect(await row()).toMatchObject({ pr: null })
    // Controle: sem a proteção, o mesmo servidor conseguiria alterar a mesa.
    await exec(process.execPath, ['server.js'], opts)
    expect(await row()).toMatchObject({ pr: { base: 'main' } })
  } finally {
    await rm(image, { recursive: true, force: true })
  }
})

it('workflow antigo do runner hospedado usa porta dinâmica do Docker; com serviço usa a porta publicada', async () => {
  const docker = vi.fn(async (args: string[]) => args[0] === 'port' ? '127.0.0.1:32123\n' : 'id')
  const run = () => runnerMongo('teste', docker)
  const env = { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }
  expect(await mongoPort(env, run)).toBe(32123)
  expect(await mongoPort({ ...env, TEST_MONGO_PORT: '32124' }, run)).toBe(32124)
  expect(docker.mock.calls).toEqual([
    [['run', '--rm', '-d', '--name', 'teste', '-p', '127.0.0.1::27017', 'mongo:8.0']],
    [['port', 'teste', '27017/tcp']],
  ])
})

it('a exclusão recupera a abertura interrompida e impede a inserção tardia de outra conexão', async () => {
  const openingId = new mongoose.Types.ObjectId()
  const central = await AgenticCentral.create({ projectId: randomUUID(), projectName: 'App' })
  const centralId = String(central._id)
  await other.collection('agentic_centrals').updateOne({ _id: central._id }, { $set: {
    openingId: String(openingId), openingAt: new Date(Date.now() - 91_000),
  } })
  await deleteCentral(centralId, 'local')
  await expect(other.collection('agentic_workbenches').insertOne({
    _id: openingId, taskId: randomUUID(), centralId, stage: 'planning',
  })).rejects.toMatchObject({ code: 11000 })
  expect(await AgenticWorkbench.findById(openingId)).toBeNull()
  expect(await AgenticWorkbench.countDocuments({ _id: openingId })).toBe(0)
  expect(await AgenticCentral.exists({ _id: central._id })).toBeNull()
})

it('o titular antigo recebe aviso de expiração e não libera a abertura que o substituiu', async () => {
  const central = await AgenticCentral.create({ projectId: randomUUID(), projectName: 'App' })
  const centralId = String(central._id)
  const paused = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const old = insertInCentral(centralId, async id => {
    paused.resolve()
    await resume.promise
    return AgenticWorkbench.create({ _id: id, centralId, taskId: randomUUID(), taskCode: 'OPE-2', taskTitle: 'Teste', stage: 'planning', runState: 'idle', composeProject: 'teste' })
  })
  await Promise.race([paused.promise, old])
  await other.collection('agentic_centrals').updateOne({ _id: central._id }, { $set: { openingAt: new Date(Date.now() - 91_000) } })
  await insertInCentral(centralId, async id => {
    resume.resolve()
    await expect(old).rejects.toMatchObject({ code: 'CENTRAL_BUSY', message: expect.stringContaining('expirou') })
    expect((await AgenticCentral.findById(centralId).lean())?.openingId).toBe(id)
  })
  expect(await AgenticWorkbench.countDocuments({ centralId })).toBe(0)
})

it.each([false, true])('outra abertura recupera a reserva abandonada (inserção anterior: %s)', async inserted => {
  const openingId = new mongoose.Types.ObjectId()
  const central = await AgenticCentral.create({ projectId: randomUUID(), projectName: 'App', openingId: String(openingId), openingAt: new Date(Date.now() - 91_000) })
  const centralId = String(central._id)
  const remote = other.collection('agentic_workbenches')
  if (inserted) await remote.insertOne({ _id: openingId, taskId: randomUUID(), centralId, stage: 'planning' })
  await insertInCentral(centralId, id => AgenticWorkbench.collection.insertOne({
    _id: new mongoose.Types.ObjectId(id), taskId: randomUUID(), centralId, stage: 'refining',
  }))
  expect(await remote.countDocuments({ centralId })).toBe(inserted ? 2 : 1)
  expect(await AgenticWorkbench.countDocuments({ centralId, stage: 'planning' })).toBe(inserted ? 1 : 0)
  expect((await AgenticCentral.findById(centralId).lean())?.openingId).toBeNull()
})

it('a exclusão não toma a guarda de uma inserção já autorizada e a falha libera a guarda', async () => {
  const central = await AgenticCentral.create({ projectId: randomUUID(), projectName: 'App' })
  const id = String(central._id)
  await expect(insertInCentral(id, async () => {
    await expect(deleteCentral(id, 'local')).rejects.toMatchObject({ code: 'CENTRAL_IN_USE' })
    expect((await other.collection('agentic_centrals').findOne({ _id: central._id }))?.openingId).toBeTruthy()
    throw new Error('falha na inserção')
  })).rejects.toThrow('falha na inserção')
  await deleteCentral(id, 'local')
  expect(await AgenticCentral.exists({ _id: id })).toBeNull()
})

it('abertura suspensa perde a trava e não insere mesa durante o arquivamento da central', async () => {
  const { archiveCentralMemories } = await import('@/features/ai/server/agent-memory-service')
  const { withStartableTask } = await import('@/features/epics/server/gate')
  vi.mocked(withStartableTask).mockImplementationOnce((_task, create) => withLinksLock(create))
  const central = await AgenticCentral.create({ projectId: 'p1', projectName: 'App', config: defaultCentralConfig('/home/u/app') })
  const id = String(central._id)
  const read = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const archiving = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<boolean>()
  const load = centrals.loadCentral
  const spy = vi.spyOn(centrals, 'loadCentral').mockImplementationOnce(load).mockImplementationOnce(async key => {
    const current = await load(key)
    read.resolve()
    await resume.promise
    return current
  })
  vi.mocked(archiveCentralMemories).mockImplementationOnce(() => { archiving.resolve(); return finish.promise })
  const opening = startWorkbench(id, 't1')
  try {
    await Promise.race([read.promise, opening])
    const locks = other.db!.collection<{ _id: string; expiresAt: Date }>('epic_locks')
    expect((await locks.updateOne({ _id: 'links' }, { $set: { expiresAt: new Date(0) } })).matchedCount).toBe(1)
    const deleting = deleteCentral(id, 'local')
    await Promise.race([archiving.promise, deleting])
    resume.resolve()
    await expect(opening).rejects.toMatchObject({ code: 'CENTRAL_BUSY' })
    expect(await other.collection('agentic_workbenches').countDocuments({ centralId: id })).toBe(0)
    finish.resolve(true)
    await deleting
    expect(await AgenticCentral.exists({ _id: id })).toBeNull()
  } finally {
    resume.resolve()
    finish.resolve(true)
    spy.mockRestore()
  }
})

it('a reserva aguarda a inserção em outra conexão e recusa excluir a central da mesa nova', async () => {
  const central = await AgenticCentral.create({ projectId: randomUUID(), projectName: 'Teste' })
  const centralId = String(central._id)
  const deliveries = await import('@/features/epics/server/deliveries')
  await mongoose.connection.collection('agentic_workbenches').insertOne({
    centralId, taskId: randomUUID(), stage: 'done', gitRoute: { mode: 'isolated' }, pr: { number: 7 },
  })
  const ready = Promise.withResolvers<void>()
  vi.mocked(deliveries.preserveWorkbenchDelivery).mockImplementationOnce(async () => { ready.resolve() })
  const remote = other.collection('agentic_workbenches')
  let deletion: Promise<void> | undefined
  await withLinksLock(async () => {
    deletion = deleteCentral(centralId, 'local')
    await Promise.race([ready.promise, deletion])
    await remote.insertOne({ centralId, taskId: randomUUID(), stage: 'planning' })
  })
  await expect(deletion).rejects.toMatchObject({ code: 'CENTRAL_IN_USE' })
  expect((await AgenticCentral.findById(centralId).lean())?.deletion).toBeNull()
  expect(await remote.countDocuments({ centralId })).toBe(2)
})

it('a recuperação no Mongo impede o executor antigo de entrar em limpeza', async () => {
  const deletion = { id: randomUUID(), phase: 'reserving', at: new Date(0) }
  const central = await AgenticCentral.create({ projectId: randomUUID(), projectName: 'Teste', deletion })
  const centralId = String(central._id)
  const mesa = await mongoose.connection.collection('agentic_workbenches').insertOne({ centralId, stage: 'done', centralDeletionId: deletion.id })
  expect(await recoverReservation(centralId, deletion.id)).toBe(true)
  const stale = await other.collection('agentic_centrals').updateOne(
    { _id: central._id, 'deletion.id': deletion.id, 'deletion.phase': 'reserving' },
    { $set: { 'deletion.phase': 'cleaning' } },
  )
  expect(stale.matchedCount).toBe(0)
  expect((await AgenticWorkbench.findById(mesa.insertedId).lean())?.centralDeletionId).toBeNull()
})

it.each(['reabertura', 'exclusão'])('mesa antiga em duas conexões MongoDB: vence a %s', async (winner) => {
  const { preserveWorkbenchDelivery } = await import('@/features/epics/server/deliveries')
  const { deleteCentralForks } = await import('@/features/agentic/server/forks')
  const centralId = String((await AgenticCentral.create({ projectId: randomUUID(), projectName: 'Teste' }))._id)
  const _id = new mongoose.Types.ObjectId()
  const workbenchId = String(_id)
  await mongoose.connection.collection('agentic_workbenches').insertOne({
    _id, centralId, taskId: randomUUID(), stage: 'done', gitRoute: { mode: 'isolated' }, pr: { number: 7 },
  })
  await AgenticEvent.create({ workbenchId, seq: 1, payload: { type: 'notice' } })
  const remote = other.model(AgenticWorkbench.modelName, AgenticWorkbench.schema)
  const ready = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const pause = async () => { ready.resolve(); await resume.promise }
  const reopening = winner === 'reabertura'
  if (reopening) vi.mocked(preserveWorkbenchDelivery).mockImplementationOnce(pause)
  else vi.mocked(deleteCentralForks).mockImplementationOnce(pause)
  const deletion = deleteCentral(centralId, 'local')
  await Promise.race([ready.promise, deletion])
  try {
    const result = await remote.updateOne({ _id, ...reopenFilter({ completedAt: null, pendingTurn: null }) }, { $set: { stage: 'planning' } })
    expect(result.matchedCount).toBe(reopening ? 1 : 0)
  } finally {
    resume.resolve()
  }
  if (reopening) await expect(deletion).rejects.toMatchObject({ code: 'CENTRAL_IN_USE' })
  else await deletion
  expect((await remote.findById(_id).lean())?.stage).toBe(reopening ? 'planning' : undefined)
  expect(await AgenticEvent.countDocuments({ workbenchId })).toBe(reopening ? 1 : 0)
})
