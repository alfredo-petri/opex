import '../../helpers/observability-mocks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { calls } from '../../helpers/observability-mocks'
import { DAY, HOUR, MINUTE, resetObservability } from '../../helpers/observability'
import { addRelease, batchAt, COMMIT, duration, OLD, PROJECT, resetProduction, store, type Json } from '../../helpers/production-telemetry'

/** Leitura por versão (OPE-294): só entra o que chegou enquanto a versão esteve comprovadamente no ar. */

vi.mock('@/lib/db/models/ProductionTelemetry', async () => (await import('../../helpers/production-telemetry')).productionModels())
vi.mock('@/lib/after-response', () => ({ runAfterResponse: () => undefined }))

import { issueCredential } from '@/features/production-telemetry/server/credential'
import { ingestProductionBatch } from '@/features/production-telemetry/server/ingest'
import { collectionGaps, detailOf } from '@/features/production-telemetry/detail'
import { readRelease, releasesWithData } from '@/features/production-telemetry/server/read'
import { airReleases } from '@/features/production-telemetry/server/releases'
import { getReleaseDetail } from '@/features/production-telemetry/server/view'

const HOUR_START = Date.parse('2026-12-29T18:00:00Z')
const LIVE = HOUR_START - 3 * HOUR
const END = HOUR_START + HOUR
let token = ''

const send = (body: Json) => {
  const at = Date.parse(body.window.to) + 1_000
  vi.setSystemTime(at)
  return ingestProductionBatch(new Request('https://opex.exemplo/api', { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }), new Date(at))
}
/** Um lote com 10 medições no minuto pedido da hora. */
const minute = (at: number, commit = COMMIT) => send(batchAt(HOUR_START + at * MINUTE, (copy) => Object.assign(copy, { release: { commit }, measurements: [duration('rust', 10)] })))
const read = async (commit = COMMIT, period = { from: LIVE, to: END }, now = END) => {
  const release = (await airReleases(PROJECT, now)).find((item) => item.commit === commit)!
  return readRelease(PROJECT, release, period, new Date(now))
}
const countOf = ({ series }: { series: { kind: string }[] }) => series.reduce((sum, item) => sum + (item as unknown as { count: number }).count, 0)

beforeEach(async () => {
  vi.useFakeTimers({ now: LIVE, toFake: ['Date'] })
  vi.clearAllMocks()
  vi.stubEnv('APP_URL', 'https://opex.exemplo')
  calls.session = { kind: 'admin' }
  resetObservability()
  resetProduction(LIVE - DAY)
  addRelease(COMMIT, [LIVE])
  token = (await issueCredential(PROJECT, 0, 'dono', new Date(LIVE))).variables[1]!.value
})

describe('período comprovado', () => {
  it('um deploy descoberto depois tira os lotes de fora e refaz a hora com os guardados', async () => {
    for (const at of [0, 10, 30, 50]) await minute(at)
    expect(countOf(await read())).toBe(40)
    // Outra versão entrou às 18h10. Com a folga de 15 minutos, 0 e 10 continuam; 30 e 50 saem.
    addRelease(OLD, [HOUR_START + 10 * MINUTE])
    const reading = await read()
    expect(countOf(reading)).toBe(20)
    expect(reading).toMatchObject({ offAir: 2, expired: 0, cut: 0 })
    expect(collectionGaps(reading)).toContainEqual(expect.stringMatching(/^2 lotes ficaram de fora: os deploys/))
  })

  it('com os lotes já vencidos, a hora que não dá para refazer vira lacuna', async () => {
    for (const at of [0, 50]) await minute(at)
    addRelease(OLD, [HOUR_START + 10 * MINUTE])
    store.batches.docs.length = 0
    const reading = await read()
    expect(countOf(reading)).toBe(0)
    expect(reading).toMatchObject({ offAir: 1, expired: 1, batches: [] })
    expect(collectionGaps(reading)).toContainEqual(expect.stringMatching(/^1 lote ficou de fora: a hora precisava/))
    expect(detailOf(reading).ready).toBe(false)
  })

  it('uma versão que voltou soma os dois trechos e nunca o do meio', async () => {
    for (const at of [0, 30, 59]) await minute(at)
    addRelease(OLD, [HOUR_START + 5 * MINUTE])
    Object.assign((await import('../../helpers/observability')).db.releases.docs[0]!, { starts: [new Date(LIVE), new Date(HOUR_START + 58 * MINUTE)] })
    expect(await read()).toMatchObject({ offAir: 1, batches: [{}, {}] })
  })

  it('as versões da mesma hora não se misturam', async () => {
    await minute(0)
    addRelease(OLD, [HOUR_START + 5 * MINUTE])
    await minute(8, OLD)
    expect(countOf(await read())).toBe(10)
    expect(countOf(await read(OLD))).toBe(10)
  })
})

describe('recorte e cobertura', () => {
  it('o lote que cruza a ponta do período fica de fora e é contado', async () => {
    for (const at of [0, 10]) await minute(at)
    const reading = await read(COMMIT, { from: HOUR_START + 10.5 * MINUTE, to: END })
    expect([countOf(reading), reading.cut]).toEqual([0, 1])
    expect(countOf(await read(COMMIT, { from: HOUR_START + 5 * MINUTE, to: END }))).toBe(10)
  })

  it('acima dos 7 dias a soma da hora inteira continua valendo', async () => {
    for (const at of [0, 10]) await minute(at)
    store.batches.docs.length = 0
    expect(countOf(await read(COMMIT, { from: LIVE, to: HOUR_START + 8 * DAY }, HOUR_START + 8 * DAY))).toBe(20)
  })
})

describe('cobertura', () => {
  const ratio = async (now: number) => (await read(COMMIT, { from: HOUR_START, to: END }, now)).coverage

  it('num período encerrado, os minutos finais sem coleta contam como falta', async () => {
    for (let at = 0; at < 49; at++) await minute(at)
    const { ratio: covered, holes } = await ratio(END + 3 * DAY)
    expect(covered).toBeCloseTo(49 / 60, 2)
    expect(holes.length).toBeGreaterThan(0)
  })

  it('o envio que ainda pode estar a caminho não conta', async () => {
    for (let at = 0; at < 60; at++) await minute(at)
    expect((await read(COMMIT, { from: HOUR_START, to: END + 5 * MINUTE }, END + 5 * MINUTE)).coverage.ratio).toBe(1)
  })
})

describe('versões com dados', () => {
  it('aparecem pelos recibos, sem depender de nenhum contador', async () => {
    await minute(0)
    store.releases.docs.length = 0
    expect((await releasesWithData(PROJECT, { from: LIVE, to: END }, new Date(END))).map(({ commit }) => commit)).toEqual([COMMIT])
    expect(await releasesWithData(PROJECT, { from: LIVE - DAY, to: LIVE - HOUR }, new Date(END))).toEqual([])
  })

  it('uma hora aberta sem lote gravado não conta como dado', async () => {
    await store.hours.create({ project: PROJECT, releaseId: COMMIT.slice(0, 12), hour: new Date(HOUR_START), revision: 0, series: [], batches: [] })
    expect(await releasesWithData(PROJECT, { from: LIVE, to: END }, new Date(END))).toEqual([])
  })

  it('a tela só abre versão do próprio projeto', async () => {
    await minute(0)
    expect(await getReleaseDetail(PROJECT, COMMIT.slice(0, 12), new Date(END))).toMatchObject({ batches: 1, operations: [{ count: 10, side: 'Rust' }] })
    await expect(getReleaseDetail('opex', COMMIT.slice(0, 12), new Date(END))).rejects.toMatchObject({ code: 'UNKNOWN_RELEASE' })
  })
})
