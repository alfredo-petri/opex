import { calls } from '../../helpers/observability-mocks'
import { TelemetrySourceError } from '@nandobfer/integracoes/telemetria/integration/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { clearLiveCache } from '@/features/observability/server/live'
import { runObservabilityRollup } from '@/features/observability/server/consolidate'
import { runObservabilityRead } from '@/features/observability/server/contract'
import { GithubError } from '@/features/github/client'
import type { StatsDto } from '@/features/observability/types'
import { addDelivery, addOpexRelease, addRollup, addTask, DAY, db, github, HOUR, MINUTE, projectDoc, prometheus, resetObservability, sha, taskId, umami } from '../../helpers/observability'

/** Rotina `observability-rollup` (OPE-276): horas fechadas no MongoDB, versões, entregas e situação das fontes. */

const NOW = Date.parse('2026-12-24T12:00:00Z')
const at = (time: number) => new Date(time)
const opexHours = () => db.hours.docs.filter(({ project }) => project === 'opex')
interface Segment {
  startAt: Date
  endAt: Date
  releaseId: string | null
  coverage: number
  rows: { count: number }[]
}
/** Trechos da hora. Uma hora é sempre um documento só. */
const segmentsOf = (hour: number) => {
  const found = opexHours().filter((item) => Number(item.hour) === hour)
  expect(found).toHaveLength(1)
  return found[0]!.segments as Segment[]
}
const state = (project = 'opex') => db.states.docs.find(({ _id }) => _id === `${project}|production`)!

async function apiTotal(now = NOW, period: '24h' | '7d' | '30d' = '7d'): Promise<StatsDto> {
  clearLiveCache()
  const { data } = await runObservabilityRead({ query: 'overview', project: 'opex', period }, { kind: 'owner' }, now)
  return data.totals.find(({ layer }) => layer === 'request')!.current
}

beforeEach(() => {
  resetObservability()
  clearLiveCache()
  calls.publish.mockClear()
  prometheus.oldest = NOW - 2 * DAY
})

describe('consolidação', () => {
  it('soma histórico e trecho recente sem contar nenhuma hora duas vezes', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    for (let hour = 1; hour <= 40; hour++) prometheus.request(NOW - hour * HOUR + 10 * MINUTE, { times: 5 })
    expect((await apiTotal()).count).toBe(200)
    await runObservabilityRollup(at(NOW))
    expect(state().consolidatedUntil).toEqual(at(NOW - HOUR))
    expect((await apiTotal()).count).toBe(200)
    // A hora avança com a rotina parada: o recente cresce e o total continua exato.
    prometheus.request(NOW + 20 * MINUTE, { times: 7 })
    expect((await apiTotal(NOW + 30 * MINUTE)).count).toBe(207)
  })

  it('rodar de novo não muda os totais nem duplica documentos', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 2 * HOUR, { times: 9 })
    await runObservabilityRollup(at(NOW))
    const before = structuredClone(opexHours().map(({ computedAt: _at, ...hour }) => hour))
    await runObservabilityRollup(at(NOW))
    expect(opexHours().map(({ computedAt: _at, ...hour }) => hour)).toEqual(before)
    expect((await apiTotal()).count).toBe(9)
  })

  it('a hora do deploy vira dois trechos, cada um com a própria versão', async () => {
    const deploy = NOW - 5 * HOUR + 20 * MINUTE
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    addOpexRelease('b2', sha(2), [deploy])
    prometheus.request(deploy - 5 * MINUTE, { times: 3 })
    prometheus.request(deploy + 5 * MINUTE, { times: 4 })
    await runObservabilityRollup(at(NOW))
    expect(segmentsOf(NOW - 5 * HOUR).map(({ releaseId, rows }) => [releaseId, rows[0]?.count])).toEqual([['b1', 3], ['b2', 4]])
    expect((await apiTotal()).count).toBe(7)
  })

  it('um deploy registrado depois não divide a hora já medida', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 110 * MINUTE, { times: 2 })
    prometheus.request(NOW - 70 * MINUTE, { times: 2 })
    await runObservabilityRollup(at(NOW))
    addOpexRelease('b2', sha(2), [NOW - 90 * MINUTE])
    await runObservabilityRollup(at(NOW))
    expect(segmentsOf(NOW - 2 * HOUR).map(({ releaseId }) => releaseId)).toEqual(['b1'])
    expect((await apiTotal()).count).toBe(4)
  })

  describe('prova que chega depois de a hora sair do reprocessamento', () => {
    const [A, B] = [sha(1).slice(0, 12), sha(2).slice(0, 12)]
    const CUT = NOW - 10 * HOUR
    const release = (commit: string, start: number) => db.releases.docs.push({ _id: `opex|production|${commit}`, project: 'opex', environment: 'production', releaseId: commit, version: null, commit, starts: [at(start)], source: 'github', expiresAt: at(NOW + 400 * DAY) })
    const read = async (id: string) => {
      clearLiveCache()
      const { data, gaps } = await runObservabilityRead({ query: 'operations', project: 'opex', period: '24h', releases: [id] }, { kind: 'owner' }, NOW)
      return { count: data.items.reduce((sum, { count }) => sum + count, 0), gap: gaps.some(({ message }) => message.includes('fora da separação por versão')) }
    }
    beforeEach(async () => {
      release(A, NOW - 3 * DAY)
      projectDoc('opex').proofCuts = [{ at: at(CUT), source: 'env-x-0' }]
      prometheus.request(NOW - 8 * HOUR + 10 * MINUTE, { times: 3 })
      prometheus.request(NOW - 8 * HOUR + 50 * MINUTE, { times: 4 })
      await runObservabilityRollup(at(NOW))
      expect(segmentsOf(NOW - 8 * HOUR)).toMatchObject([{ releaseId: null }])
      expect((await read(A)).count).toBe(0)
      expect(db.operations.docs).toMatchObject([{ operation: 'api.tasks' }])
    })
    /** A continuou no ar desde o corte. */
    const proveA = () => (db.releases.docs[0]!.starts as Date[]).push(at(CUT))

    it('a mesma versão recupera a hora, mesmo sem o Prometheus', async () => {
      db.operations.docs[0]!.firstSeenAt = at(NOW - 8 * HOUR)
      proveA()
      prometheus.events = []
      expect(await read(A)).toEqual({ count: 7, gap: false })
      await runObservabilityRollup(at(NOW))
      expect(db.operations.docs[0]).toMatchObject({ firstReleaseId: A })
    })

    it('a hora que cruza a troca fica inteira e sem versão, e a consulta por versão avisa', async () => {
      proveA()
      release(B, NOW - 8 * HOUR + 30 * MINUTE)
      const saved = structuredClone(segmentsOf(NOW - 8 * HOUR))
      await runObservabilityRollup(at(NOW))
      expect(segmentsOf(NOW - 8 * HOUR)).toEqual(saved)
      expect([await read(A), await read(B)]).toEqual([{ count: 0, gap: true }, { count: 0, gap: true }])
      expect((await apiTotal(NOW, '24h')).count).toBe(7)
    })
  })

  describe('hora já medida', () => {
    const operationsOf = async (project: string, releases?: string[]) => {
      clearLiveCache()
      return runObservabilityRead({ query: 'operations', project, period: '24h', ...(releases ? { releases } : {}) }, { kind: 'owner' }, NOW)
    }
    const warned = async (project: string, release: string) => (await operationsOf(project, [release])).gaps.some(({ message }) => message.includes('fora da separação por versão'))

    // Uma hora fora do reprocessamento normal e outra ainda dentro dele.
    it.each([8, 2])('um deploy no último minuto, comprovado depois, mantém o total de %s h atrás', async (ago) => {
      const hour = NOW - ago * HOUR
      addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
      prometheus.request(hour + 10 * MINUTE, { times: 5 })
      prometheus.request(hour + 59.5 * MINUTE, { times: 2 })
      await runObservabilityRollup(at(NOW))
      addOpexRelease('b2', sha(2), [hour + 59 * MINUTE])
      for (let run = 0; run < 2; run++) await runObservabilityRollup(at(NOW))
      expect(segmentsOf(hour)).toHaveLength(1)
      expect([(await apiTotal(NOW, '24h')).count, await warned('opex', 'b1')]).toEqual([7, true])
    })

    it.each([8, 2])('a extrapolação não esconde a requisição lenta entre as duas coletas do corte, há %s h', async (ago) => {
      const [hour, id] = [NOW - ago * HOUR, 'engramind']
      const deploy = hour + 30 * MINUTE
      const release = (commit: string, start: number) => db.releases.docs.push({ _id: `${id}|production|${commit}`, project: id, environment: 'production', releaseId: commit, version: null, commit, starts: [at(start)], source: 'github', expiresAt: at(NOW + 400 * DAY) })
      const { groups } = projectDoc(id).mappings[0]
      const group = groups.find(({ durationSum }: { durationSum: string | null }) => durationSum)
      const request = (when: number, times: number, seconds: number) => {
        prometheus.add(id, group.total.metric, { [group.operationLabel]: 'busca' }, when, times)
        prometheus.add(id, group.durationSum, { [group.operationLabel]: 'busca' }, when, times * seconds)
      }
      prometheus.scrapeEvery = 30_000
      release('a1', NOW - 3 * DAY)
      request(hour + 10 * MINUTE, 60, 0.1)
      request(deploy + 10 * MINUTE, 60, 0.1)
      request(deploy - 5_000, 1, 12)
      await runObservabilityRollup(at(NOW))
      const read = async () => (await operationsOf(id)).data.items.find(({ operation }) => operation === `${group.id}.busca`)!
      const before = await read()
      expect(before.count).toBeCloseTo(122.02, 1)
      expect(before.averageMs).toBeCloseTo(198, 0)
      release('b2', deploy)
      await runObservabilityRollup(at(NOW))
      expect(await read()).toEqual(before)
      expect(await warned(id, 'b2')).toBe(true)
    })

    it.each([
      ['as durações', ['opex_api_request_duration_seconds_sum', 'opex_api_request_duration_seconds_bucket']],
      ['só a soma das durações', ['opex_api_request_duration_seconds_sum']],
      ['só as faixas de duração', ['opex_api_request_duration_seconds_bucket']],
    ])('recupera %s que faltaram na primeira leitura', async (_name, absent) => {
      const hour = NOW - 2 * HOUR
      addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
      prometheus.request(hour + 10 * MINUTE, { times: 120, seconds: 0.2 })
      prometheus.absent = absent
      await runObservabilityRollup(at(NOW))
      const read = async () => (await operationsOf('opex')).data.items.find(({ operation }) => operation === 'api.tasks')!
      const before = await read()
      expect(before.count).toBe(120)
      expect(before.averageMs === null || before.p95 === null).toBe(true)
      prometheus.absent = []
      await runObservabilityRollup(at(NOW))
      const after = await read()
      expect(after).toMatchObject({ count: 120, averageMs: 200 })
      expect(after.p95).not.toBeNull()
      // E a leitura que volta a perdê-las não as apaga.
      prometheus.absent = absent
      await runObservabilityRollup(at(NOW))
      expect(await read()).toEqual(after)
    })

    const partialIn = (gaps: { message: string }[]) => ['Duração média', 'Taxa de erro'].filter((metric) => gaps.some(({ message }) => message.startsWith(`${metric} parcial em`)))

    describe('a contagem se recupera antes das durações e das falhas', () => {
      const [hour, id] = [NOW - 2 * HOUR, 'engramind']
      const setup = () => {
        const group = projectDoc(id).mappings[0].groups.find(({ durationSum }: { durationSum: string | null }) => durationSum)
        group.failures = { metric: 'falhas_total', outcomeLabel: null, outcomes: [], outcome: 'unknown' }
        const add = (metric: string, minute: number, value: number) => prometheus.add(id, metric, { [group.operationLabel]: 'busca' }, hour + minute * MINUTE, value)
        for (const [minute, calls, seconds, failures] of [[10, 60, 12, 6], [40, 60, 24, 18]] as const) {
          add(group.total.metric, minute, calls)
          add(group.durationSum, minute, seconds)
          add('falhas_total', minute, failures)
        }
        const late = (...metrics: string[]) => (prometheus.late = metrics.map((metric) => ({ metric, from: hour + 30 * MINUTE, to: hour + HOUR })))
        const read = async () => {
          await runObservabilityRollup(at(NOW))
          const { data, gaps } = await operationsOf(id)
          const { count, averageMs, errorRate } = data.items.find(({ operation }) => operation === `${group.id}.busca`)!
          return { count, averageMs, errorRate, partial: partialIn(gaps) }
        }
        return { add, late, read, total: group.total.metric as string, sum: group.durationSum as string }
      }

      it('valem a duração e as falhas da amostra anterior, com aviso, mesmo quando todas as séries crescem', async () => {
        const { late, read, total, sum } = setup()
        late(total, sum, 'falhas_total')
        expect(await read()).toEqual({ count: 60, averageMs: 200, errorRate: 0.1, partial: [] })
        const kept = { count: 120, averageMs: 200, errorRate: 0.1, partial: ['Duração média', 'Taxa de erro'] }
        for (const metrics of [[sum, 'falhas_total'], [sum, 'falhas_total'], [sum], [], []]) {
          late(...metrics)
          expect(await read()).toEqual(kept)
        }
      })

      it('uma recuperação parcial na mesma janela e instância não muda a média nem a taxa', async () => {
        const { add, late, read, total, sum } = setup()
        late(total, sum, 'falhas_total')
        await read()
        // Tudo no mesmo instante da primeira amostra: 60 chamadas a mais, 1 s a mais e nenhuma falha nova.
        add(total, 10, 60)
        add(sum, 10, 1)
        expect(await read()).toEqual({ count: 120, averageMs: 200, errorRate: 0.1, partial: ['Duração média', 'Taxa de erro'] })
      })

      it('com a mesma contagem, a duração que cresce entra com aviso', async () => {
        const { late, read, sum } = setup()
        late(sum)
        expect(await read()).toEqual({ count: 120, averageMs: 100, errorRate: 0.2, partial: [] })
        late()
        for (let run = 0; run < 2; run++) expect(await read()).toEqual({ count: 120, averageMs: 300, errorRate: 0.2, partial: ['Duração média'] })
      })
    })

    it.each([['a duração', 0], ['as falhas', 1]])('com a contagem estável, %s primeiro não impede a outra série', async (_name, first) => {
      const [hour, id] = [NOW - 2 * HOUR, 'engramind']
      const group = projectDoc(id).mappings[0].groups.find(({ durationSum }: { durationSum: string | null }) => durationSum)
      group.failures = { metric: 'falhas_total', outcomeLabel: null, outcomes: [], outcome: 'unknown' }
      const add = (metric: string, value: number) => prometheus.add(id, metric, { [group.operationLabel]: 'busca' }, hour + 10 * MINUTE, value)
      const late = [[group.durationSum, 36], ['falhas_total', 24]] as [string, number][]
      add(group.total.metric, 120)
      await runObservabilityRollup(at(NOW))
      for (const index of [first, 1 - first]) {
        add(...late[index]!)
        await runObservabilityRollup(at(NOW))
      }
      expect((await operationsOf(id)).data.items.find(({ operation }) => operation === `${group.id}.busca`)).toMatchObject({ count: 120, averageMs: 300, errorRate: 0.2 })
    })

    it('sem duração na primeira leitura, a que chega depois de a contagem crescer não é aceita', async () => {
      const [hour, id] = [NOW - 2 * HOUR, 'engramind']
      const group = projectDoc(id).mappings[0].groups.find(({ durationSum }: { durationSum: string | null }) => durationSum)
      group.failures = null
      const add = (metric: string, value: number) => prometheus.add(id, metric, { [group.operationLabel]: 'busca' }, hour + 10 * MINUTE, value)
      add(group.total.metric, 60)
      await runObservabilityRollup(at(NOW))
      expect(partialIn((await operationsOf(id)).gaps)).toEqual([])
      add(group.total.metric, 60)
      for (const seconds of [0, 12, 0]) {
        if (seconds > 0) add(group.durationSum, seconds)
        await runObservabilityRollup(at(NOW))
        const { data, gaps } = await operationsOf(id)
        expect(data.items.find(({ operation }) => operation === `${group.id}.busca`)).toMatchObject({ count: 120, averageMs: null })
        // Os resultados vêm da própria contagem: a taxa de erro não é afetada.
        expect(partialIn(gaps)).toEqual(['Duração média'])
      }
    })

    it('um trecho de 15 min e 18 s com contagem recuperada é gravado, e a rotina avança', async () => {
      const hour = NOW - 2 * HOUR
      const cut = hour + 15 * MINUTE + 18_000
      addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
      addOpexRelease('b2', sha(2), [cut])
      prometheus.request(hour + 5 * MINUTE, { times: 3 })
      await runObservabilityRollup(at(NOW))
      prometheus.request(hour + 6 * MINUTE, { times: 2 })
      prometheus.request(NOW + 10 * MINUTE, { times: 4 })
      await runObservabilityRollup(at(NOW + HOUR))
      expect(segmentsOf(hour).map(({ endAt, rows }) => [endAt.getTime(), rows[0]?.count])).toEqual([[cut, 5], [hour + HOUR, undefined]])
      expect(state().consolidatedUntil).toEqual(at(NOW))
    })

    it('a série de falhas que chega depois corrige os resultados', async () => {
      const hour = NOW - 2 * HOUR
      addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
      prometheus.request(hour + 10 * MINUTE, { times: 58 })
      await runObservabilityRollup(at(NOW))
      const [segment] = segmentsOf(hour)
      // Como se duas falhas tivessem sido lidas como sucesso.
      prometheus.request(hour + 10 * MINUTE, { times: 2, result: 'error' })
      Object.assign(segment!.rows[0]!, { count: 60, ok: 60 })
      await runObservabilityRollup(at(NOW))
      expect((await operationsOf('opex')).data.items.find(({ operation }) => operation === 'api.tasks')).toMatchObject({ count: 60, errors: 2 })
    })

    it('o Prometheus que perdeu parte da hora não substitui a gravada', async () => {
      const hour = NOW - 2 * HOUR
      addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
      prometheus.request(hour + 10 * MINUTE, { times: 5 })
      await runObservabilityRollup(at(NOW))
      const saved = structuredClone(segmentsOf(hour))
      prometheus.down = [{ from: hour + 58 * MINUTE, to: hour + HOUR }]
      await runObservabilityRollup(at(NOW))
      expect(segmentsOf(hour)).toEqual(saved)
      prometheus.down = []
      prometheus.events = []
      await runObservabilityRollup(at(NOW))
      expect(segmentsOf(hour)).toEqual(saved)
    })
  })

  it('quem lê durante o reprocessamento vê sempre o mesmo total', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    addOpexRelease('b2', sha(2), [NOW - 90 * MINUTE])
    prometheus.request(NOW - 95 * MINUTE, { times: 3 })
    prometheus.request(NOW - 70 * MINUTE, { times: 2 })
    await runObservabilityRollup(at(NOW))
    // O deploy foi corrigido para 10 min antes: a hora já medida mantém os trechos.
    db.telemetryReleases.docs.at(-1)!.starts = [at(NOW - 100 * MINUTE)]
    db.releases.docs.find(({ releaseId }) => releaseId === 'b2')!.starts = [at(NOW - 100 * MINUTE)]
    const totals: number[] = []
    const write = db.hours.bulkWrite
    db.hours.bulkWrite = (async (...args: Parameters<typeof write>) => {
      totals.push((await apiTotal()).count)
      const result = await write(...args)
      totals.push((await apiTotal()).count)
      return result
    }) as typeof write
    try {
      await runObservabilityRollup(at(NOW))
    } finally {
      db.hours.bulkWrite = write
    }
    expect(totals.length).toBeGreaterThan(0)
    expect(new Set(totals)).toEqual(new Set([5]))
    expect(segmentsOf(NOW - 2 * HOUR).map(({ startAt }) => startAt)).toEqual([at(NOW - 2 * HOUR), at(NOW - 90 * MINUTE)])
  })

  it('alvo respondendo sem a métrica esperada é falta de coleta, não falta de uso', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 30 * HOUR, { times: 6 })
    prometheus.absent = ['opex_api_requests_total']
    await runObservabilityRollup(at(NOW))
    const read = () => runObservabilityRead({ query: 'operations', project: 'opex', period: '24h' }, { kind: 'owner' }, NOW)
    const { coverage, gaps } = await read()
    expect(coverage.state).toBe('uncollected')
    expect(gaps.map(({ message }) => message).join()).toContain('sem opex_api_requests_total')
    // A métrica exposta e zerada é que comprova a falta de uso.
    for (const model of [db.hours, db.states]) model.docs.length = 0
    prometheus.absent = []
    clearLiveCache()
    await runObservabilityRollup(at(NOW))
    expect((await read()).coverage.state).toBe('unused')
  })

  it('a métrica sumir numa hora só já impede afirmar que não houve uso', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 40 * HOUR)
    prometheus.absentIn = [{ metric: 'opex_api_requests_total', from: NOW - 8 * HOUR, to: NOW - 7 * HOUR }]
    await runObservabilityRollup(at(NOW))
    const { coverage, gaps } = await runObservabilityRead({ query: 'operations', project: 'opex', period: '24h' }, { kind: 'owner' }, NOW)
    expect(coverage.ratio).toBeGreaterThan(0.9)
    expect(coverage.state).toBe('partial')
    expect(gaps.map(({ message }) => message).join()).toContain('sem opex_api_requests_total')
  })

  it('a hora gravada passa no schema real; recusada, a rotina falha sem avançar', async () => {
    db.projects.docs.splice(0, Infinity, projectDoc('opex'))
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 3 * HOUR, { times: 8 })
    const write = db.hours.bulkWrite
    db.hours.bulkWrite = ((operations: Parameters<typeof write>[0], ...rest: []) => {
      for (const { replaceOne } of operations) if (Number(replaceOne!.replacement.hour) === NOW - 3 * HOUR) delete replaceOne!.replacement._id
      return write(operations, ...rest)
    }) as typeof write
    try {
      await runObservabilityRollup(at(NOW)).catch(() => undefined)
    } finally {
      db.hours.bulkWrite = write
    }
    // O lote anterior vale; o recusado não avança, e a leitura continua buscando estas horas no Prometheus.
    expect(Number(state().consolidatedUntil)).toBeLessThanOrEqual(NOW - 3 * HOUR)
    expect((await apiTotal()).count).toBe(8)
    await runObservabilityRollup(at(NOW))
    expect(state().consolidatedUntil).toEqual(at(NOW - HOUR))
    expect(segmentsOf(NOW - 3 * HOUR)[0]!.rows[0]!.count).toBe(8)
    expect((await apiTotal()).count).toBe(8)
  })

  it('hora sem coleta guarda cobertura zero e um Prometheus recriado não apaga o que já foi gravado', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 90 * MINUTE, { times: 6 })
    prometheus.down = [{ from: NOW - 10 * HOUR, to: NOW - 9 * HOUR }]
    await runObservabilityRollup(at(NOW))
    expect(opexHours().find(({ hour }) => Number(hour) === NOW - 10 * HOUR)).toMatchObject({ coverage: 0, segments: [{ coverage: 0, rows: [] }] })
    prometheus.events = []
    prometheus.down = [{ from: 0, to: NOW - 30 * MINUTE }]
    await runObservabilityRollup(at(NOW))
    expect((await apiTotal()).count).toBe(6)
  })

  it('o que o Prometheus apagou antes da consolidação vira lacuna, não zero uso', async () => {
    addOpexRelease('b1', sha(1), [NOW - 30 * DAY])
    prometheus.oldest = NOW - 12 * DAY
    await runObservabilityRollup(at(NOW - 10 * DAY))
    prometheus.oldest = NOW - 3 * DAY
    await runObservabilityRollup(at(NOW))
    expect(state().gaps).toEqual([{ from: at(NOW - 10 * DAY - HOUR), to: at(NOW - 3 * DAY) }])
    const { gaps, coverage } = await runObservabilityRead({ query: 'operations', project: 'opex', from: at(NOW - 8 * DAY).toISOString(), to: at(NOW - 5 * DAY).toISOString() }, { kind: 'owner' }, NOW)
    expect(coverage.state).toBe('expired')
    expect(gaps.map(({ kind }) => kind)).toContain('expired')
  })

  it('Prometheus fora do ar não derruba a rotina nem apaga o histórico', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    prometheus.request(NOW - 3 * HOUR, { times: 8 })
    await runObservabilityRollup(at(NOW))
    prometheus.failure = new TelemetrySourceError('transport', 'O Prometheus não respondeu')
    expect(await runObservabilityRollup(at(NOW + HOUR))).toContain('falha em Prometheus')
    expect(state()).toMatchObject({ lastError: 'O Prometheus não respondeu', prometheus: { state: 'unavailable' }, consolidatedUntil: at(NOW - HOUR) })
    clearLiveCache()
    const read = await runObservabilityRead({ query: 'overview', project: 'opex' }, { kind: 'owner' }, NOW + HOUR)
    expect(read.data.totals.find(({ layer }) => layer === 'request')?.current.count).toBe(8)
    expect(read.sources).toContainEqual({ id: 'prometheus', state: 'partial', message: 'O Prometheus não respondeu' })
  })

  it('descobre um alvo sem mapa e o tira da lista quando ele some', async () => {
    prometheus.targetList.push({ project: 'novo', environment: 'production', instance: 'novo:80', up: false, lastScrapeAt: null })
    await runObservabilityRollup(at(NOW))
    const projects = await runObservabilityRead({ query: 'projects' }, { kind: 'owner' }, NOW)
    expect(projects.data.map(({ id }) => id)).toEqual(['dndicas', 'engramind', 'fomia', 'grimfight', 'monnalisa', 'opex', 'portfolio', 'zaturno', 'novo'])
    expect(projects.data.at(-1)).toMatchObject({ mapped: false, prometheus: { state: 'unavailable' }, collection: { state: 'missing' } })
    // Cadastrado não é o mesmo que coletado.
    expect(projects.data.find(({ id }) => id === 'zaturno')).toMatchObject({ prometheus: { state: 'missing' }, umami: { state: 'missing' }, instrumentation: { state: 'partial' } })
    expect(projects.data.find(({ id }) => id === 'opex')).toMatchObject({ prometheus: { state: 'ok' }, umami: { state: 'ok' } })
    prometheus.targetList.pop()
    await runObservabilityRollup(at(NOW))
    expect(db.states.docs.some(({ project }) => project === 'novo')).toBe(false)
  })

  it('uma falha do Umami mantém o site já encontrado', async () => {
    await runObservabilityRollup(at(NOW))
    umami.failure = new TelemetrySourceError('denied', 'O Umami recusou o acesso')
    await runObservabilityRollup(at(NOW))
    expect(state().umami).toMatchObject({ state: 'unavailable', message: 'O Umami recusou o acesso' })
    expect(projectDoc('opex').website).toMatchObject({ id: 'site-opex' })
  })

  it('publica só o projeto que mudou, sem dados', async () => {
    addOpexRelease('b1', sha(1), [NOW - 3 * DAY])
    await runObservabilityRollup(at(NOW))
    const opex = calls.publish.mock.calls.filter(([, payload]) => (payload as { project: string }).project === 'opex')
    expect(opex).toEqual([['observability-updated', { project: 'opex', part: 'releases' }], ['observability-updated', { project: 'opex', part: 'hours' }]])
  })
})

describe('operações de outros projetos', () => {
  const operations = async (project: string) => (await runObservabilityRead({ query: 'operations', project }, { kind: 'owner' }, NOW)).data.items

  it('contador sem resultado conta o uso, mas não vira "nenhum erro"', async () => {
    prometheus.add('grimfight', 'grimfight_nginx_http_requests_total', {}, NOW - 5 * HOUR, 1_000)
    await runObservabilityRollup(at(NOW))
    expect(await operations('grimfight')).toMatchObject([{ count: 1_000, ok: 0, errors: 0, attempts: 0, unclassified: 1_000, errorRate: null }])
    const { data } = await runObservabilityRead({ query: 'series', project: 'grimfight', period: '24h' }, { kind: 'owner' }, NOW)
    expect(data.layers[0]!.points.find(({ count }) => count === 1_000)).toMatchObject({ errors: null, errorRate: null })
  })

  it('sem a série de falhas, o resultado é desconhecido', async () => {
    prometheus.add('fomia', 'fomia_operations_total', { operation: 'recipe_cook' }, NOW - 5 * HOUR, 40)
    prometheus.add('fomia', 'fomia_operation_failures_total', { operation: 'recipe_cook' }, NOW - 5 * HOUR, 4)
    prometheus.absent = ['fomia_operation_failures_total']
    await runObservabilityRollup(at(NOW))
    expect(await operations('fomia')).toMatchObject([{ count: 40, attempts: 0, unclassified: 40, errorRate: null }])
  })

  it('tira as falhas do total que já as inclui e não inventa percentil', async () => {
    const time = NOW - 5 * HOUR
    prometheus.add('fomia', 'fomia_operations_total', { operation: 'recipe_cook' }, time, 40)
    prometheus.add('fomia', 'fomia_operation_failures_total', { operation: 'recipe_cook' }, time, 4)
    prometheus.add('fomia', 'fomia_operation_duration_seconds_total', { operation: 'recipe_cook' }, time, 8)
    await runObservabilityRollup(at(NOW))
    const { data } = await runObservabilityRead({ query: 'operations', project: 'fomia' }, { kind: 'owner' }, NOW)
    expect(data.items).toMatchObject([{ operation: 'op.recipe_cook', label: 'Preparar receita', count: 40, ok: 36, errors: 4, errorRate: 0.1, averageMs: 200, p50: null }])
  })
})

describe('versões e entregas', () => {
  it('mostra o que cada troca trouxe e o que o rollback retirou', async () => {
    github.size = 4
    addTask(taskId(1), 'OPE-1')
    addTask(taskId(2), 'OPE-2')
    addDelivery(taskId(1), sha(2))
    addDelivery(taskId(2), sha(3), 'nandobfer/opex', 2)
    addOpexRelease('b1', sha(1), [NOW - 40 * HOUR, NOW - 10 * HOUR])
    addOpexRelease('b2', sha(4), [NOW - 20 * HOUR])
    await runObservabilityRollup(at(NOW))
    const { data } = await runObservabilityRead({ query: 'associations', project: 'opex' }, { kind: 'owner' }, NOW)
    expect(data.changes.map(({ release, state: status, rollback, added, removed }) => [release.id, status, rollback, added.map(({ code }) => code), removed.map(({ code }) => code)])).toEqual([
      ['b1', 'ok', true, [], ['OPE-1', 'OPE-2']],
      ['b2', 'ok', false, ['OPE-1', 'OPE-2'], []],
      ['b1', 'baseline', false, [], []],
    ])
  })

  it('falha do GitHub vira "não conferida" e só é repetida depois da espera', async () => {
    addOpexRelease('b1', sha(1), [NOW - 40 * HOUR])
    addOpexRelease('b2', sha(2), [NOW - 20 * HOUR])
    github.failure = new (GithubError as unknown as new (message: string) => Error)('GitHub indisponível')
    await runObservabilityRollup(at(NOW))
    const read = await runObservabilityRead({ query: 'overview', project: 'opex' }, { kind: 'owner' }, NOW)
    expect(read.data.changes[0]).toMatchObject({ state: 'unchecked', message: 'GitHub indisponível', added: [] })
    expect(read.gaps.map(({ kind }) => kind)).toContain('delivery')
    const tried = github.calls
    await runObservabilityRollup(at(NOW + 10 * MINUTE))
    expect(github.calls).toBe(tried)
    Object.assign(github, { failure: null, size: 2 })
    await runObservabilityRollup(at(NOW + HOUR))
    expect(db.diffs.docs.every(({ state: status }) => status === 'ok')).toBe(true)
  })

  it('projeto com deploy pelo Opex usa os deploys com sucesso', async () => {
    projectDoc('zaturno').environmentId = 'env1'
    const deploy = (commit: string | null, status: string, finishedAt: number) => db.deploys.docs.push({ _id: `x${finishedAt}`, environmentId: 'env1', kind: 'deploy', status, commit, version: '2.0.0', finishedAt: at(finishedAt) })
    deploy(sha(1), 'success', NOW - 9 * HOUR)
    deploy(sha(2), 'error', NOW - 8 * HOUR)
    github.size = 2
    await runObservabilityRollup(at(NOW))
    expect(db.releases.docs.filter(({ project }) => project === 'zaturno').map(({ releaseId, source }) => [releaseId, source])).toEqual([[sha(1).slice(0, 12), 'deploy']])
  })

  it('a primeira medição guarda a versão e não muda depois', async () => {
    addOpexRelease('b1', sha(1), [NOW - 40 * HOUR])
    addOpexRelease('b2', sha(2), [NOW - 20 * HOUR])
    github.size = 2
    addRollup(NOW - 19 * HOUR, { operation: 'tasks.list.read', buildId: 'b2' })
    prometheus.request(NOW - 30 * HOUR)
    prometheus.request(NOW - 5 * HOUR)
    await runObservabilityRollup(at(NOW))
    await runObservabilityRollup(at(NOW + HOUR))
    const first = Object.fromEntries(db.operations.docs.map(({ operation, firstReleaseId }) => [operation, firstReleaseId]))
    expect(first).toEqual({ 'tasks.list.read': 'b2', 'api.tasks': 'b1' })
  })
})
