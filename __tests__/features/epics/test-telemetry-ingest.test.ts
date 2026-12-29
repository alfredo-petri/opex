import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MemoryModel } from '../../helpers/memory-model'
import empty from '../../fixtures/test-telemetry/v1/empty.json'
import invalid from '../../fixtures/test-telemetry/v1/invalid.json'
import valid from '../../fixtures/test-telemetry/v1/valid.json'

/** Recepção da telemetria de teste pela rota real (OPE-293), com o relógio parado e o banco em memória. */

const mocks = vi.hoisted(() => ({ publish: vi.fn(), audit: vi.fn(), logged: vi.fn(), pending: [] as Promise<unknown>[] }))
vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(), recordAudit: mocks.audit, AcaoAuditoria: { ATUALIZAR: 'ATUALIZAR' } }))
vi.mock('@/lib/logger', () => {
  const logger = { info: mocks.logged, warn: mocks.logged, error: mocks.logged, debug: mocks.logged }
  return { logger, loggerFor: () => logger, logApiError: mocks.logged, logApiOccurrence: mocks.logged }
})
vi.mock('@/lib/pusher/channels', () => ({ publishAppEvent: mocks.publish }))
vi.mock('@/lib/after-response', () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task()) }))

import { POST } from '@/app/api/v1/test-telemetry/batches/route'
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from '@/lib/db/models/EpicBranches'
import { EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour, type IEpicTestPublication, type IEpicTestTelemetryHour } from '@/lib/db/models/EpicTelemetry'
import { TELEMETRY_LIMITS, TEST_TELEMETRY_PATH } from '@/features/epics/telemetry/contract'
import { changeAir, issueCredential, RELEASE_HOLD, revokeTelemetry, settlePublications } from '@/features/epics/telemetry/server/credential'
import { readPublication } from '@/features/epics/telemetry/server/read'
import { getEnvironmentTelemetry } from '@/features/epics/telemetry/server/view'

const [environments, publications, hours, batches] = [EpicEnvironment, EpicTestPublication, EpicTestTelemetryHour, EpicTestTelemetryBatch] as unknown as MemoryModel[]
const STARTED = new Date('2026-12-29T18:00:00Z')
const NOW = new Date('2026-12-29T18:06:00Z')
const PROJECT = 'a'.repeat(24)
const EPIC = 'e'.repeat(24)

// Lotes montados errados de propósito: o tipo do contrato não os aceitaria.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>
interface Reply {
  status: number
  headers: Headers
  body: { success: boolean; code?: string; data?: { status: string; receivedAt: string }; details?: { path: string }[] }
}

let token = ''
const env = () => environments!.docs[0] as unknown as IEpicEnvironment
const publication = (index = 0) => publications!.docs[index] as unknown as IEpicTestPublication
const hour = (index = 0) => hours!.docs[index] as unknown as IEpicTestTelemetryHour

async function send(body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  const req = new Request(`https://opex.exemplo${TEST_TELEMETRY_PATH}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) })
  const response = await POST(req as never, { params: Promise.resolve({}) } as never)
  await Promise.all(mocks.pending.splice(0))
  return { status: response.status, headers: response.headers, body: await response.json() }
}
const answer = async (...args: Parameters<typeof send>) => {
  const { status, body } = await send(...args)
  return [status, body.code ?? body.data?.status]
}
let serial = 0
const another = (change?: (copy: Json) => void): Json => {
  const copy = structuredClone(valid) as Json
  serial += 1
  copy.batch = `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`
  copy.sequence = serial
  change?.(copy)
  return copy
}

/** Publicação nova pela emissão real da credencial; `live` = passou no teste de saúde. */
async function issue(attempt: string, live = true): Promise<string> {
  const version = { publicationId: 'pub', sha: attempt.padEnd(40, '0'), branch: 'epic/x', deliveries: [], pending: [], by: 'dono', at: new Date() } as IEpicEnvironmentVersion
  const issued = await issueCredential(env(), attempt, version)
  const target = { ...version, telemetry: issued.id }
  const fields = { attempt, ...(live ? { status: 'running', published: target, target: null } : { status: 'building', target }) }
  if (live) await changeAir(String(env()._id), async (held) => (await environments!.updateOne(held, { $set: { ...fields, ...RELEASE_HOLD } })).matchedCount > 0)
  else Object.assign(env(), fields)
  if (live) await settlePublications(String(env()._id))
  return issued.variables.find(({ key }) => key === 'OPEX_TELEMETRY_TOKEN')!.value
}

beforeEach(async () => {
  vi.useFakeTimers({ now: STARTED, toFake: ['Date'] })
  vi.clearAllMocks()
  vi.stubEnv('APP_URL', 'https://opex.exemplo')
  for (const model of [environments, publications, hours, batches]) model!.docs.length = 0
  await environments!.create({ epicId: EPIC, projectId: PROJECT, repo: 'o/app', status: 'idle', attempt: null, target: null, published: null, offline: false, telemetry: true })
  token = await issue('a1')
  vi.setSystemTime(NOW)
  mocks.publish.mockClear()
})

describe('gravação', () => {
  it('soma o exemplo compartilhado na hora e na publicação da credencial', async () => {
    const { status, body } = await send(valid)
    expect([status, body.data]).toEqual([200, { status: 'accepted', batch: valid.batch, receivedAt: NOW.toISOString() }])
    expect(hour()).toMatchObject({ publicationId: String(publication()._id), hour: STARTED, revision: 1, series: valid.measurements })
    expect(publication()).toMatchObject({ epicId: EPIC, projectId: PROJECT, accepted: 1, lastReceivedAt: NOW })
    expect(publication().catalog.operations).toEqual(valid.operations)
  })

  it('lotes simultâneos da mesma hora entram todos, uma vez cada', async () => {
    const replies = await Promise.all(Array.from({ length: 5 }, () => answer(another())))
    expect(replies).toEqual(Array(5).fill([200, 'accepted']))
    expect(hours!.docs).toHaveLength(1)
    expect(hour().series[0]).toMatchObject({ count: 600, sum: 4200 })
    expect(hour().batches).toHaveLength(5)
  })

  it('reenvio não soma de novo, mesmo com os campos em outra ordem', async () => {
    await send(valid)
    expect(await answer(Object.fromEntries(Object.entries(valid).reverse()))).toEqual([200, 'duplicate'])
    expect(hour().series[0]).toMatchObject({ count: 120 })
    expect(publication()).toMatchObject({ accepted: 1, duplicated: 1 })
  })

  it('o mesmo lote enviado duas vezes ao mesmo tempo soma uma vez', async () => {
    const replies = await Promise.all([answer(valid), answer(valid)])
    expect(replies.map(([, status]) => status).sort()).toEqual(['accepted', 'duplicate'])
    expect(hour().series[0]).toMatchObject({ count: 120 })
  })

  it('o identificador já usado com outro conteúdo é recusado, inclusive em outra hora', async () => {
    await send(valid)
    expect(await answer({ ...valid, sequence: 99 })).toEqual([409, 'BATCH_CONFLICT'])
    vi.setSystemTime(new Date('2026-12-29T19:06:00Z'))
    expect(await answer({ ...valid, window: { from: '2026-12-29T19:00:00Z', to: '2026-12-29T19:01:00Z' } })).toEqual([409, 'BATCH_CONFLICT'])
    expect(hours!.docs).toHaveLength(1)
  })

  it('o mesmo identificador em duas horas ao mesmo tempo: só um conteúdo entra', async () => {
    const at = new Date('2026-12-29T19:02:00Z')
    vi.setSystemTime(at)
    const later = { ...valid, window: { from: '2026-12-29T19:00:00Z', to: '2026-12-29T19:01:00Z' } }
    const replies = await Promise.all([answer(valid), answer(later)])
    expect(replies.map(([status]) => status).sort()).toEqual([200, 409])
    expect(hours!.docs.flatMap((doc) => doc.batches)).toHaveLength(1)
    expect((await readPublication(publication(), null)).series[0]).toMatchObject({ count: 120 })
  })

  it('lote sem uso comprova a coleta', async () => {
    expect(await answer({ ...empty, window: valid.window })).toEqual([200, 'accepted'])
    expect(hour()).toMatchObject({ series: [], batches: [{ received: 0 }] })
  })

  it('só responde sucesso depois de gravar: banco fora do ar pede reenvio, e o reenvio entra', async () => {
    const create = vi.spyOn(hours!, 'create').mockRejectedValueOnce(new Error('mongodb://usuario:senha@host'))
    expect(await answer(valid)).toEqual([503, 'STORAGE_UNAVAILABLE'])
    create.mockRestore()
    expect(JSON.stringify(mocks.logged.mock.calls)).not.toContain('senha')
    expect(await answer(valid)).toEqual([200, 'accepted'])
  })
})

describe('credencial', () => {
  it.each([
    ['ausente', ''],
    ['de sistema', 'Bearer opex_token_de_sistema'],
    ['com outro segredo', () => `Bearer ${token.slice(0, -4)}AAAA`],
    ['de publicação que não existe', () => `Bearer mt_pub_${'f'.repeat(24)}.${token.split('.')[1]}`],
  ])('%s: 401, sem gravar nada', async (_label, authorization) => {
    expect(await answer(valid, { authorization: typeof authorization === 'string' ? authorization : authorization() })).toEqual([401, 'UNAUTHENTICATED'])
    expect(hours!.docs).toHaveLength(0)
    expect(publication()).toMatchObject({ refused: 0, rate: null })
  })

  it('vencida ou revogada: 401', async () => {
    await revokeTelemetry(EPIC, PROJECT, String(publication()._id), 'dono')
    expect(await answer(valid)).toEqual([401, 'UNAUTHENTICATED'])
    expect(env().telemetry).toBe(false)
    publication().revokedAt = null
    publication().credentialExpiresAt = NOW
    expect(await answer(valid)).toEqual([401, 'UNAUTHENTICATED'])
  })

  it('o banco guarda só o hash', () => {
    expect(JSON.stringify(publications!.docs)).not.toContain(token.split('.')[1])
  })

  it.each(['origin', 'sec-fetch-site'])('chamada do navegador (%s): 403', async (header) => {
    expect(await answer(valid, { [header]: 'https://site.exemplo' })).toEqual([403, 'SERVER_ONLY'])
  })
})

describe('troca de versão', () => {
  it('a nova só recebe no ar; até lá, a anterior continua recebendo', async () => {
    const old = token
    const next = await issue('a2', false)
    token = next
    expect(await answer(valid)).toEqual([409, 'PUBLICATION_PENDING'])
    token = old
    expect(await answer(another())).toEqual([200, 'accepted'])
    Object.assign(env(), { status: 'running', published: env().target, target: null })
    // Sem esperar a marcação: a validade vem do vínculo do ambiente.
    expect(await answer(another())).toEqual([410, 'PUBLICATION_ENDED'])
    token = next
    expect(await answer(another((copy) => (copy.window = { from: NOW.toISOString(), to: '2026-12-29T18:06:30Z' })))).toEqual([200, 'accepted'])
    expect(publications!.docs.map((item) => [item.accepted, item.endedAt === null])).toEqual([[1, false], [1, true]])
  })

  it('a tentativa que falhou nunca passa a valer', async () => {
    const old = token
    token = await issue('a2', false)
    Object.assign(env(), { status: 'running', target: null })
    await settlePublications(String(env()._id))
    expect(await answer(another())).toEqual([410, 'PUBLICATION_ENDED'])
    token = old
    expect(await answer(another())).toEqual([200, 'accepted'])
  })

  it('ambiente em encerramento não recebe mais', async () => {
    env().status = 'stopping'
    expect(await answer(valid)).toEqual([410, 'PUBLICATION_ENDED'])
  })
})

describe('vigência durante o envio', () => {
  /** Corpo que só termina de chegar depois de `meanwhile`: a credencial já foi conferida no começo do pedido. */
  const slow = (meanwhile: () => Promise<unknown>) => {
    const text = new TextEncoder().encode(JSON.stringify(valid))
    return new ReadableStream<Uint8Array>({
      async pull(controller) {
        await meanwhile()
        controller.enqueue(text)
        controller.close()
      },
      // Sem fila: o corpo só começa a chegar quando a rota lê.
    }, { highWaterMark: 0 })
  }
  const sendSlow = async (meanwhile: () => Promise<unknown>) => {
    const req = new Request(`https://opex.exemplo${TEST_TELEMETRY_PATH}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: slow(meanwhile), duplex: 'half' } as RequestInit)
    const response = await POST(req as never, { params: Promise.resolve({}) } as never)
    await Promise.all(mocks.pending.splice(0))
    return (await response.json() as Reply['body']).code
  }
  /** Para o lote no último instante: tudo conferido, falta só a gravação da soma. */
  const beforeWrite = (meanwhile: () => Promise<unknown>) => {
    const write = hours!.updateOne
    vi.spyOn(hours!, 'updateOne').mockImplementationOnce(async (...args) => {
      await meanwhile()
      return write(...args)
    })
  }
  const revoke = () => revokeTelemetry(EPIC, PROJECT, String(publication()._id), 'dono')
  const stored = () => hours!.docs.flatMap((doc) => [...(doc.series as unknown[]), ...(doc.batches as unknown[])])

  it.each<[string, () => Promise<unknown>, string]>([
    ['parar de receber', revoke, 'UNAUTHENTICATED'],
    ['versão nova no ar', () => issue('a2'), 'PUBLICATION_ENDED'],
  ])('%s enquanto o corpo chega: nada é gravado', async (_label, change, code) => {
    expect(await sendSlow(change)).toBe(code)
    expect(stored()).toEqual([])
  })

  it.each<[string, () => Promise<unknown>, string]>([
    ['parar de receber', revoke, 'UNAUTHENTICATED'],
    ['versão nova no ar', () => issue('a2'), 'PUBLICATION_ENDED'],
  ])('%s entre a conferência e a gravação: nada é gravado', async (_label, change, code) => {
    beforeWrite(change)
    expect((await answer(valid))[1]).toBe(code)
    expect(stored()).toEqual([])
    expect(publication()).toMatchObject({ accepted: 0, lastReceivedAt: null })
  })
})

describe('reserva de quem muda a versão no ar', () => {
  const held = () => env().telemetryHold
  const change = (meanwhile: () => Promise<unknown>) =>
    changeAir(String(env()._id), async (filter) => {
      await meanwhile()
      return (await environments!.updateOne(filter, { $set: { status: 'stopping', ...RELEASE_HOLD } })).matchedCount > 0
    })

  it('lote que chega durante a mudança espera, e depois dela é recusado', async () => {
    const during: unknown[] = []
    expect(await change(async () => void during.push(await answer(valid)))).toBe(true)
    expect(during).toEqual([[503, 'STORAGE_UNAVAILABLE']])
    expect(await answer(valid)).toEqual([410, 'PUBLICATION_ENDED'])
    expect([held(), hours!.docs]).toEqual([null, []])
  })

  it('mudança que não acontece devolve a recepção', async () => {
    expect(await changeAir(String(env()._id), async () => false)).toBe(false)
    await expect(changeAir(String(env()._id), async () => Promise.reject(new Error('banco')))).rejects.toThrow('banco')
    expect(held()).toBeNull()
    expect(await answer(valid)).toEqual([200, 'accepted'])
  })

  it('reserva abandonada não prende a recepção, e a mudança atrasada só entra com uma reserva nova', async () => {
    const seen: unknown[] = []
    const late = async () => {
      if (seen.length) return
      vi.setSystemTime(new Date(Date.now() + 20_000))
      seen.push(await answer(valid))
    }
    expect(await change(late)).toBe(true)
    // O lote entrou antes da mudança, com a versão ainda no ar.
    expect(seen).toEqual([[200, 'accepted']])
    expect(env().status).toBe('stopping')
    expect(await answer(another())).toEqual([410, 'PUBLICATION_ENDED'])
  })
})

describe('limites', () => {
  it('corpo grande, tipo errado, compactado e JSON quebrado', async () => {
    expect(await answer(`"${'x'.repeat(TELEMETRY_LIMITS.bodyBytes)}"`)).toEqual([413, 'PAYLOAD_TOO_LARGE'])
    expect(await answer(valid, { 'content-type': 'text/plain' })).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE'])
    expect(await answer(valid, { 'content-encoding': 'gzip' })).toEqual([415, 'UNSUPPORTED_MEDIA_TYPE'])
    expect(await answer('{')).toEqual([400, 'INVALID_JSON'])
  })

  it('o exemplo inválido volta com os caminhos, e a tela mostra a recusa sem o valor', async () => {
    const { status, body } = await send(invalid.batch)
    expect([status, body.code]).toEqual([422, 'INVALID_BATCH'])
    expect(body.details!.map(({ path }) => path).sort()).toEqual([...invalid.response.paths].sort())
    const view = await getEnvironmentTelemetry(EPIC, PROJECT)
    expect(view).toMatchObject({ status: 'refused', refusal: { code: 'INVALID_BATCH' }, batches: { accepted: 0, refused: 1 } })
    expect(JSON.stringify([body, view, publications!.docs, mocks.logged.mock.calls])).not.toContain('Maria')
  })

  it('o lote 241 da hora espera a próxima', async () => {
    publication().rate = { hour: STARTED, count: TELEMETRY_LIMITS.batchesPerHour }
    const { status, headers } = await send(valid)
    expect([status, headers.get('retry-after')]).toEqual([429, String(54 * 60)])
    vi.setSystemTime(new Date('2026-12-29T19:00:00Z'))
    expect(await answer(valid)).toEqual([200, 'accepted'])
  })

  it('séries demais na hora são recusadas sem somar parte do lote', async () => {
    const wide = (base: number) =>
      another((copy) => {
        copy.dimensions = ['a', 'b'].map((id) => ({ id, label: id, comparable: false }))
        copy.measurements = Array.from({ length: 200 }, (_, index) => ({ operation: 'campaigns.table.compose', metric: `m${base}`, kind: 'total', unit: 'count', dimensions: { a: `v${index % 20}`, b: `v${Math.floor(index / 20)}` }, total: 1 }))
      })
    expect([await answer(wide(1)), await answer(wide(2)), await answer(wide(3))]).toEqual([[200, 'accepted'], [200, 'accepted'], [422, 'CARDINALITY_EXCEEDED']])
    expect([hour().series.length, hour().batches.length]).toEqual([400, 2])
  })
})

describe('leitura e aviso às telas', () => {
  it('devolve só a publicação pedida, com volume, perdas e nomes', async () => {
    await send(valid)
    await publications!.create({ epicId: EPIC, tokenHash: '' })
    await hours!.create({ publicationId: 'outra', hour: STARTED, revision: 1, series: valid.measurements, batches: [] })
    const reading = await readPublication(publication(), null)
    expect(reading.series[0]).toMatchObject({ count: 120 })
    // O emissor começou em 42: os anteriores ainda podem chegar.
    expect(reading).toMatchObject({ batches: 1, losses: { received: 130, discarded: { invalid: 2 }, missingBatches: 0 } })
    vi.setSystemTime(new Date('2026-12-29T18:17:00Z'))
    expect((await readPublication(publication(), null)).losses.missingBatches).toBe(41)
  })

  it('avisa no primeiro lote e, sem mudança, no máximo uma vez por minuto', async () => {
    await send(another())
    await send(another())
    expect(mocks.publish.mock.calls).toEqual([['epic-telemetry-updated', { epicId: EPIC, environmentId: String(env()._id) }]])
    await send(invalid.batch)
    expect(mocks.publish).toHaveBeenCalledTimes(2)
    vi.setSystemTime(Number(NOW) + 61_000)
    await send(another())
    expect(mocks.publish).toHaveBeenCalledTimes(3)
  })
})
