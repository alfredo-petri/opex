import '../../helpers/observability-mocks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db, github, HOUR, MINUTE, resetObservability } from '../../helpers/observability'
import { addRelease, COMMIT, NEXT, OLD, PROJECT, resetProduction, runs, type FakeRun } from '../../helpers/production-telemetry'

/** Prova da versão pelo GitHub Actions (OPE-294): só um job de deploy com sucesso põe uma versão no ar. */

vi.mock('@/lib/db/models/ProductionTelemetry', async () => (await import('../../helpers/production-telemetry')).productionModels())

import { GithubError } from '@/features/github/client'
import { BatchRefused } from '@/features/epics/telemetry/contract'
import { requireObservedProject } from '@/features/observability/server/registry'
import { refreshDeploys, syncDeployChoice } from '@/features/observability/server/releases'
import { airReleases, provenRelease, requireOnAir } from '@/features/production-telemetry/server/releases'
import { store } from '../../helpers/production-telemetry'

const NOW = Date.parse('2026-12-29T18:00:00Z')
const SINCE = NOW - 10 * HOUR
const now = new Date(NOW)
const refused = async (run: () => Promise<unknown>) => {
  try {
    await run()
    return 'ok'
  } catch (error) {
    if (error instanceof BatchRefused) return error.code
    throw error
  }
}
const prove = async (commit: string) => refused(async () => provenRelease(await requireObservedProject(PROJECT), commit, now))
const spans = async () => (await airReleases(PROJECT, NOW)).map(({ commit, spans: all, current }) => ({ commit, current, spans: all.map(({ startAt, endAt }) => [startAt, endAt]) }))
const deploy = (change: Partial<FakeRun> = {}): FakeRun => ({ id: runs.length + 1, sha: COMMIT, at: NOW - HOUR, ...change })

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  resetObservability()
  resetProduction(SINCE)
  store.sources.docs.push({ _id: PROJECT, proofAt: null })
})

describe('prova do deploy', () => {
  it('um deploy com sucesso comprova o commit', async () => {
    runs.push(deploy())
    expect(await prove(COMMIT)).toBe('ok')
    expect(await spans()).toEqual([{ commit: COMMIT, current: true, spans: [[NOW - HOUR, NOW]] }])
  })

  it('a falha de outro job depois do deploy não desfaz a prova', async () => {
    runs.push(deploy({ others: [{ name: 'Promote latest', conclusion: 'failure' }] }))
    expect(await prove(COMMIT)).toBe('ok')
  })

  it.each<[string, Partial<FakeRun>]>([
    ['deploy com falha', { conclusion: 'failure', others: [{ name: 'Build', conclusion: 'success' }] }],
    ['deploy em andamento', { at: null }],
    ['branch com o mesmo nome num fork', { repo: 'outra/dndicas' }],
    ['evento de pull request', { event: 'pull_request_target' }],
    ['outra branch', { branch: 'dev' }],
    ['deploy anterior à ativação', { at: SINCE - HOUR }],
  ])('%s não comprova', async (_, change) => {
    runs.push(deploy(change))
    expect(await prove(COMMIT)).toBe('RELEASE_PENDING')
    expect(db.releases.docs).toHaveLength(0)
  })

  it('GitHub fora do ar deixa o lote esperando, sem erro', async () => {
    github.failure = new GithubError('GitHub indisponível', 'NETWORK' as never)
    expect(await prove(COMMIT)).toBe('RELEASE_PENDING')
  })
})

describe('trocas', () => {
  it('reexecutar um deploy antigo põe a versão no ar de novo', async () => {
    addRelease(COMMIT, [NOW - 5 * HOUR])
    addRelease(NEXT, [NOW - 3 * HOUR])
    runs.push(deploy({ at: NOW - HOUR, retries: [NOW - 5 * HOUR] }))
    const project = await requireObservedProject(PROJECT)
    const known = await provenRelease(project, COMMIT, now)
    expect(await refused(() => requireOnAir(project, known, { from: new Date(NOW - 2 * MINUTE), to: new Date(NOW - MINUTE) }, now))).toBe('ok')
    expect(await spans()).toEqual([
      { commit: COMMIT, current: true, spans: [[NOW - 5 * HOUR, NOW - 3 * HOUR], [NOW - HOUR, NOW]] },
      { commit: NEXT, current: false, spans: [[NOW - 3 * HOUR, NOW - HOUR]] },
    ])
  })

  it('o lote de uma versão que saiu espera um pouco e depois é descartado; o da folga entra', async () => {
    addRelease(OLD, [NOW - 5 * HOUR])
    addRelease(COMMIT, [NOW - 2 * HOUR])
    const project = await requireObservedProject(PROJECT)
    const old = await provenRelease(project, OLD, now)
    const check = (minutes: number) => refused(() => requireOnAir(project, old, { from: new Date(NOW - (minutes + 1) * MINUTE), to: new Date(NOW - minutes * MINUTE) }, now))
    expect(await check(110)).toBe('ok')
    expect(await check(5)).toBe('RELEASE_PENDING')
    expect(await check(60)).toBe('RELEASE_ENDED')
  })

  it('um deploy descoberto com atraso encurta o período da versão anterior', async () => {
    addRelease(OLD, [NOW - 5 * HOUR])
    expect(await spans()).toMatchObject([{ commit: OLD, current: true, spans: [[NOW - 5 * HOUR, NOW]] }])
    runs.push(deploy({ at: NOW - 2 * HOUR }))
    expect(await refreshDeploys(await requireObservedProject(PROJECT), now)).toBeNull()
    expect(await spans()).toEqual([
      { commit: COMMIT, current: true, spans: [[NOW - 2 * HOUR, NOW]] },
      { commit: OLD, current: false, spans: [[NOW - 5 * HOUR, NOW - 2 * HOUR]] },
    ])
  })
})

describe('conferência antes da leitura', () => {
  it('com o GitHub fora do ar, diz até quando os deploys foram conferidos', async () => {
    const project = await requireObservedProject(PROJECT)
    await refreshDeploys(project, new Date(NOW - HOUR))
    github.failure = new GithubError('GitHub indisponível', 'NETWORK' as never)
    expect(await refreshDeploys(project, now)).toMatch(/conferidos no GitHub até .*14:00/)
  })

  it('não repete a leitura feita há menos de um minuto', async () => {
    const project = await requireObservedProject(PROJECT)
    await refreshDeploys(project, now)
    const { calls } = github
    await refreshDeploys(project, now)
    expect(github.calls).toBe(calls)
  })

  it('avisa quando o job escolhido não existe mais', async () => {
    db.projects.docs.find(({ _id }) => _id === PROJECT)!.deploy = { workflow: 'ci-cd.yml', job: 'Publicar', branch: 'main', since: new Date(SINCE), baselineAt: new Date(SINCE) }
    runs.push(deploy())
    expect(await refreshDeploys(await requireObservedProject(PROJECT), now)).toContain('"Publicar"')
  })
})

it('ao ativar, a versão que já estava no ar vale desde a ativação', async () => {
  db.projects.docs.find(({ _id }) => _id === PROJECT)!.deploy = { workflow: 'ci-cd.yml', job: 'Deploy production', branch: 'main', since: now, baselineAt: null }
  runs.push(deploy({ sha: COMMIT, at: NOW - 3 * HOUR }), deploy({ id: 2, sha: OLD, at: NOW - 6 * HOUR }))
  await syncDeployChoice(PROJECT, new Date(NOW + MINUTE))
  expect(db.releases.docs).toMatchObject([{ commit: COMMIT, starts: [now] }])
})
