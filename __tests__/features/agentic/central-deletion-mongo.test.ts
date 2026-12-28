import { randomUUID } from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import mongoose from 'mongoose'
import { AgenticCentral, AgenticEvent, AgenticWorkbench } from '@/lib/db/models/Agentic'
import { recoverReservation, reopenFilter } from '@/features/agentic/server/central-deletion'
import { deleteCentral } from '@/features/agentic/server/centrals'
import { withLinksLock } from '@/features/epics/server/lock'

vi.unmock('@/lib/db/models/Epic')

vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(), recordAudit: vi.fn(), AcaoAuditoria: { EXCLUIR: 'EXCLUIR' } }))
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: vi.fn(async () => undefined) }))
vi.mock('@/features/agentic/server/files', () => ({ deleteWorkbenchFiles: vi.fn() }))
vi.mock('@/features/agentic/server/attention', () => ({ forgetWorkbenchAttention: vi.fn() }))
vi.mock('@/features/ai/server/agent-memory-service', () => ({ archiveCentralMemories: vi.fn() }))
vi.mock('@/features/agentic/server/forks', () => ({ deleteCentralForks: vi.fn() }))
vi.mock('@/features/epics/server/deliveries', () => ({ preserveWorkbenchDelivery: vi.fn() }))

// Nunca usa a URI do app. Cada execução tem banco próprio no Mongo descartável de testes.
const db = `opex_test_${randomUUID().replaceAll('-', '')}`
const other = mongoose.createConnection()
let server: ChildProcess | undefined
let directory: string | undefined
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
  const port = process.env.TEST_MONGO_PORT ? Number(process.env.TEST_MONGO_PORT) : await localMongo()
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Informe TEST_MONGO_PORT de um MongoDB descartável em loopback')
  const uri = `mongodb://127.0.0.1:${port}/${db}`
  await Promise.all([mongoose.connect(uri, { autoIndex: false }), other.openUri(uri, { autoIndex: false })])
})
afterAll(async () => {
  try {
    if (mongoose.connection.name === db) await mongoose.connection.dropDatabase()
  } finally {
    await Promise.all([other.close(), mongoose.disconnect()])
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exit = once(server, 'exit')
      server.kill()
      await exit
    }
    if (directory) await rm(directory, { recursive: true, force: true })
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
