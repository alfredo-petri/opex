import '../../helpers/observability-mocks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { calls } from '../../helpers/observability-mocks'
import { db, github, HOUR, MINUTE, resetObservability } from '../../helpers/observability'
import { addRelease, batchAt, COMMIT, OLD, PROJECT, resetProduction, store, type Json } from '../../helpers/production-telemetry'
import invalid from '../../fixtures/production-telemetry/v1/invalid.json'
import valid from '../../fixtures/production-telemetry/v1/valid.json'

/** Recepção da telemetria de produção pela rota real (OPE-294), com o relógio parado e o banco em memória. */

const mocks = vi.hoisted(() => ({ pending: [] as Promise<unknown>[] }))
vi.mock('@/lib/db/models/ProductionTelemetry', async () => (await import('../../helpers/production-telemetry')).productionModels())
vi.mock('@/lib/after-response', () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task()) }))
vi.mock('@/lib/db/models/EpicTelemetry', async () => (await import('../../helpers/epic-telemetry')).telemetryModels())

import { POST } from '@/app/api/v1/production-telemetry/batches/route'
import { DELETE, GET as STATUS, POST as ISSUE } from '@/app/api/observability/projects/[id]/telemetry/route'
import { POST as TEST_POST } from '@/app/api/v1/test-telemetry/batches/route'
import { TELEMETRY_LIMITS } from '@/features/epics/telemetry/contract'
import { PRODUCTION_TELEMETRY_PATH } from '@/features/production-telemetry/contract'
import { updateObservabilityProjectSchema } from '@/features/observability/project-schemas'
import { archiveObservabilityProject, updateObservabilityProject } from '@/features/observability/server/registry-write'
import { revokeCredential } from '@/features/production-telemetry/server/credential'
import { getProductionTelemetry } from '@/features/production-telemetry/server/view'

const NOW = Date.parse('2026-12-29T18:06:00Z')
const LIVE = NOW - 2 * HOUR
const RELEASE = COMMIT.slice(0, 12)

let token = ''
type Handler = (req: never, context: never) => Promise<Response>
async function call(handler: unknown, { path = '', method = 'POST', body, headers = {} }: { path?: string; method?: string; body?: unknown; headers?: Record<string, string> }) {
  const req = new Request(`https://opex.exemplo${path}`, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
  const response = await (handler as Handler)(req as never, { params: Promise.resolve({ id: PROJECT }) } as never)
  await Promise.all(mocks.pending.splice(0))
  return { status: response.status, headers: response.headers, body: (await response.json()) as Json }
}
const send = (body: unknown, headers: Record<string, string> = {}) => call(POST, { path: PRODUCTION_TELEMETRY_PATH, body, headers: { authorization: `Bearer ${token}`, ...headers } })
const answer = async (...args: Parameters<typeof send>) => {
  const { status, body } = await send(...args)
  return [status, body.code ?? body.data?.status]
}
const issue = async (revision: number) => {
  const { status, body } = await call(ISSUE, { body: { revision } })
  return { status, code: body.code, token: body.data?.variables.find(({ key }: Json) => key === 'OPEX_PRODUCTION_TELEMETRY_TOKEN')?.value as string }
}
const fresh = (change?: (copy: Json) => void) => batchAt(NOW - 2 * MINUTE, change)
const hour = () => store.hours.docs[0] as Json
const source = () => store.sources.docs[0] as Json

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.stubEnv('APP_URL', 'https://opex.exemplo')
  calls.session = { kind: 'admin' }
  resetObservability()
  resetProduction(LIVE - HOUR)
  addRelease(COMMIT, [LIVE])
  token = (await issue(0)).token
  calls.publish.mockClear()
})

describe('gravação', () => {
  it('soma o exemplo compartilhado na versão comprovada', async () => {
    const { status, body } = await send(valid)
    expect([status, body.data]).toEqual([200, { status: 'accepted', batch: valid.batch, receivedAt: new Date(NOW).toISOString() }])
    expect(hour()).toMatchObject({ project: PROJECT, releaseId: RELEASE, series: valid.measurements })
    expect(store.releases.docs[0]).toMatchObject({ commit: COMMIT, catalog: { operations: valid.operations } })
    expect(calls.publish).toHaveBeenCalledWith('observability-updated', { project: PROJECT, part: 'telemetry' })
  })

  it('o mesmo lote ao mesmo tempo soma uma vez, e o reenvio não soma', async () => {
    const replies = await Promise.all([answer(valid), answer(valid)])
    expect(replies.map(([, status]) => status).sort()).toEqual(['accepted', 'duplicate'])
    expect(await answer(valid)).toEqual([200, 'duplicate'])
    expect(hour().series[0]).toMatchObject({ count: 120 })
    expect(hour().batches).toHaveLength(1)
    expect((await getProductionTelemetry(PROJECT, new Date(NOW))).batches).toEqual({ accepted: 1, duplicated: 2, refused: [] })
  })

  it('lotes simultâneos diferentes entram todos', async () => {
    expect(await Promise.all(Array.from({ length: 5 }, () => answer(fresh())))).toEqual(Array(5).fill([200, 'accepted']))
    expect(hour().series[0]).toMatchObject({ count: 600 })
  })

  it('o identificador repetido com outro conteúdo ou outro commit é conflito', async () => {
    addRelease(OLD, [LIVE - 10 * MINUTE])
    await send(valid)
    expect(await answer({ ...valid, sequence: 99 })).toEqual([409, 'BATCH_CONFLICT'])
    expect(await answer(batchAt(LIVE - 5 * MINUTE, (copy) => Object.assign(copy, { batch: valid.batch, release: { commit: OLD }, window: { from: new Date(LIVE - 5 * MINUTE).toISOString(), to: new Date(LIVE - 4 * MINUTE).toISOString() } })))).toEqual([409, 'BATCH_CONFLICT'])
    expect(hour().batches).toHaveLength(1)
  })

  it('banco fora do ar pede reenvio, e o reenvio entra', async () => {
    const create = vi.spyOn(store.hours, 'create').mockRejectedValueOnce(new Error('mongodb://usuario:senha@host'))
    expect(await answer(valid)).toEqual([503, 'STORAGE_UNAVAILABLE'])
    create.mockRestore()
    expect(JSON.stringify(calls.log.mock.calls)).not.toContain('senha')
    expect(await answer(valid)).toEqual([200, 'accepted'])
  })

  it('uma falha ao atualizar a situação não perde nem esconde o lote gravado', async () => {
    const update = store.sources.updateOne
    vi.spyOn(store.sources, 'updateOne').mockImplementation(async (...args) => {
      if ('unproven.commit' in args[0]) throw new Error('mongodb://usuario:senha@host')
      return update(...args)
    })
    expect(await answer(valid)).toEqual([200, 'accepted'])
    vi.restoreAllMocks()
    expect(JSON.stringify(calls.log.mock.calls)).not.toContain('senha')
    const view = await getProductionTelemetry(PROJECT, new Date(NOW))
    expect(view).toMatchObject({ status: 'partial', lastReceivedAt: new Date(NOW).toISOString(), batches: { accepted: 1 }, versions: [{ id: RELEASE, accepted: 1 }] })
  })
})

describe('recusas', () => {
  it('nomeia o problema sem devolver nem registrar o que recebeu', async () => {
    const { status, body } = await send(invalid.batch)
    expect([status, body.code]).toEqual([422, 'INVALID_BATCH'])
    expect(JSON.stringify([body, calls.log.mock.calls, store.sources.docs])).not.toMatch(/Maria/)
    expect(await getProductionTelemetry(PROJECT, new Date(NOW))).toMatchObject({ status: 'refused', refusal: { code: 'INVALID_BATCH' }, batches: { refused: [{ code: 'INVALID_BATCH', count: 1 }] } })
  })

  it('só aceita servidor, tamanho e quantidade dentro do limite', async () => {
    expect(await answer(valid, { origin: 'https://dndicas.com' })).toEqual([403, 'SERVER_ONLY'])
    expect((await send(JSON.stringify({ ...valid, extra: 'x'.repeat(TELEMETRY_LIMITS.bodyBytes) }))).status).toBe(413)
    source().rate = { hour: new Date('2026-12-29T18:00:00Z'), count: TELEMETRY_LIMITS.batchesPerHour }
    const limited = await send(valid)
    expect(limited.status).toBe(429)
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0)
    expect(store.hours.docs).toHaveLength(0)
  })

  it('versão sem deploy comprovado espera e não cria nada', async () => {
    const unknown = 'd'.repeat(40)
    expect(await answer(fresh((copy) => (copy.release.commit = unknown)))).toEqual([409, 'RELEASE_PENDING'])
    expect(store.releases.docs).toHaveLength(0)
    expect(await getProductionTelemetry(PROJECT, new Date(NOW))).toMatchObject({ status: 'unproven', unproven: { commit: unknown } })
    // A procura no GitHub acontece no máximo uma vez por minuto.
    const before = github.calls
    await send(fresh((copy) => (copy.release.commit = unknown)))
    expect(github.calls).toBe(before)
  })
})

describe('credencial', () => {
  it('uma credencial de teste ou de sistema não abre a produção, nem o contrário', async () => {
    for (const other of [token.replace('mt_prd_', 'mt_pub_'), 'opex_token', '', `${token}x`]) expect(await answer(valid, { authorization: `Bearer ${other}` })).toEqual([401, 'UNAUTHENTICATED'])
    const test = await call(TEST_POST, { path: '/api/v1/test-telemetry/batches', body: valid, headers: { authorization: `Bearer ${token}` } })
    expect(test.status).toBe(401)
    expect(store.hours.docs).toHaveLength(0)
  })

  it('o banco e a auditoria não guardam o segredo', async () => {
    const secret = token.split('.')[1]!
    expect(JSON.stringify([store.sources.docs, calls.audit.mock.calls, calls.log.mock.calls, (await call(STATUS, { method: 'GET' })).body])).not.toContain(secret)
  })

  it('trocar mantém a anterior por 24 horas', async () => {
    const next = await issue(1)
    expect(await answer(fresh())).toEqual([200, 'accepted'])
    expect(await answer(fresh(), { authorization: `Bearer ${next.token}` })).toEqual([200, 'accepted'])
    vi.setSystemTime(NOW + 24 * HOUR)
    expect(await answer(batchAt(NOW + 24 * HOUR - MINUTE))).toEqual([401, 'UNAUTHENTICATED'])
  })

  it('uma mudança feita em outra janela é recusada', async () => {
    expect(await issue(0)).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' })
    expect((await call(DELETE, { method: 'DELETE', body: { revision: 9 } })).body.code).toBe('VERSION_CONFLICT')
    expect(await answer(valid)).toEqual([200, 'accepted'])
  })

  it('revogar vale na hora, inclusive para o lote que já passou pela conferência', async () => {
    await send(fresh())
    const update = store.hours.updateOne
    let revoked = false
    vi.spyOn(store.hours, 'updateOne').mockImplementation(async (...args) => {
      if (!revoked) {
        revoked = true
        await revokeCredential(PROJECT, 1, 'dono', new Date(NOW))
      }
      return update(...args)
    })
    expect(await answer(fresh())).toEqual([401, 'UNAUTHENTICATED'])
    vi.restoreAllMocks()
    expect(hour().batches).toHaveLength(1)
    expect(await getProductionTelemetry(PROJECT, new Date(NOW))).toMatchObject({ configured: false, status: 'off' })
  })

  it('na prévia, nem revogar nem arquivar o projeto corta a credencial da produção', async () => {
    vi.stubEnv('OPEX_PREVIEW', '1')
    const before = structuredClone(source())
    expect((await call(DELETE, { method: 'DELETE', body: { revision: 1 } })).body).toMatchObject({ code: 'TELEMETRY_BLOCKED' })
    const { version } = db.projects.docs.find(({ _id }) => _id === PROJECT)! as { version: number }
    await expect(archiveObservabilityProject(PROJECT, version, { id: 'dono', name: 'Dono', via: 'screen' }, new Date(NOW))).rejects.toMatchObject({ code: 'TELEMETRY_BLOCKED' })
    expect(source()).toEqual(before)
    expect(db.projects.docs.find(({ _id }) => _id === PROJECT)!.archivedAt).toBeNull()
    expect(await getProductionTelemetry(PROJECT, new Date(NOW))).toMatchObject({ configured: true, revokeBlocked: expect.stringContaining('prévia') })
    vi.stubEnv('OPEX_PREVIEW', '')
    expect(await answer(fresh())).toEqual([200, 'accepted'])
  })

  it('na prévia, trocar a fonte de deploy de quem está enviando é recusado e a coleta segue', async () => {
    const project = db.projects.docs.find(({ _id }) => _id === PROJECT)! as Json
    const before = structuredClone(project)
    const edit = (change: object) => updateObservabilityProject(PROJECT, updateObservabilityProjectSchema.parse({ version: project.version, ...change }), { id: 'dono', name: 'Dono', via: 'screen' }, new Date(NOW - 30 * MINUTE))
    vi.stubEnv('OPEX_PREVIEW', '1')
    for (const change of [{ deploy: null }, { repository: 'nandobfer/outro' }, { deploy: { workflow: 'ci-cd.yml', job: 'Outro', branch: 'main' } }]) await expect(edit(change)).rejects.toMatchObject({ code: 'PREVIEW_LOCKED' })
    expect(project).toEqual(before)
    await edit({ name: 'Dndicas VTT' })
    vi.stubEnv('OPEX_PREVIEW', '')
    expect(await answer(fresh())).toEqual([200, 'accepted'])
  })

  it('projeto arquivado, prévia e acesso sem sessão não recebem nem geram credencial', async () => {
    const project = db.projects.docs.find(({ _id }) => _id === PROJECT)!
    project.archivedAt = new Date(NOW)
    expect(await answer(valid)).toEqual([401, 'UNAUTHENTICATED'])
    expect((await issue(1)).code).toBe('TELEMETRY_BLOCKED')
    project.archivedAt = null
    vi.stubEnv('OPEX_PREVIEW', '1')
    expect((await issue(1)).code).toBe('TELEMETRY_BLOCKED')
    vi.stubEnv('OPEX_PREVIEW', '')
    calls.session = null
    expect((await issue(1)).status).toBe(401)
  })
})
