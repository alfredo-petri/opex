import '../../helpers/observability-mocks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { addDelivery, addTask, db, github, HOUR, MINUTE, resetObservability, taskId } from '../../helpers/observability'
import { addRelease, COMMIT, NEXT, OLD, PROJECT, resetProduction, runs, type FakeRun } from '../../helpers/production-telemetry'

/** Prova da versão pelo GitHub Actions (OPE-294): só um job de deploy com sucesso põe uma versão no ar. */

// Cada teste decide quando a leitura que segue a edição acontece.
vi.mock('@/lib/after-response', () => ({ runAfterResponse: () => undefined }))
vi.mock('@/lib/db/models/ProductionTelemetry', async () => (await import('../../helpers/production-telemetry')).productionModels())

import { GithubError } from '@/features/github/client'
import { BatchRefused } from '@/features/epics/telemetry/contract'
import { updateObservabilityProjectSchema } from '@/features/observability/project-schemas'
import { updateObservabilityProject } from '@/features/observability/server/registry-write'
import { requireObservedProject } from '@/features/observability/server/registry'
import { refreshDeploys, ReleaseHistory, syncDeployChoice } from '@/features/observability/server/releases'
import { airReleases, provenRelease, requireOnAir } from '@/features/production-telemetry/server/releases'
import { loadEpicScope } from '@/features/prognostic-agent/server/scope'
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

describe('muitas execuções desde a última leitura', () => {
  const failed = (id: number, at: number): FakeRun => ({ id, sha: 'd'.repeat(40), at, conclusion: 'failure' })
  const caughtUp = async () => {
    const project = await requireObservedProject(PROJECT)
    for (let read = 0; read < 10 && (await refreshDeploys(project, now)); read++);
  }

  it('acha o deploy intermediário que ficou além da primeira página', async () => {
    addRelease(OLD, [NOW - 9 * HOUR])
    runs.push(deploy({ id: 1000, at: NOW - 8 * HOUR }), ...Array.from({ length: 150 }, (_, index) => failed(index + 1, NOW - 7 * HOUR + index * MINUTE)))
    await caughtUp()
    expect(await spans()).toEqual([
      { commit: COMMIT, current: true, spans: [[NOW - 8 * HOUR, NOW]] },
      { commit: OLD, current: false, spans: [[NOW - 9 * HOUR, NOW - 8 * HOUR]] },
    ])
  })

  const stateOf = () => db.states.docs.find(({ project: id }) => id === PROJECT)!

  it('a leitura que não coube avisa, não avança a marca e continua de onde parou', async () => {
    const project = await requireObservedProject(PROJECT)
    runs.push(...Array.from({ length: 60 }, (_, index) => failed(index + 1, NOW - 5 * HOUR + index * MINUTE)), deploy({ id: 1000, at: NOW - 6 * HOUR }))
    expect(await refreshDeploys(project, now)).toMatch(/ainda não foram conferidos/)
    expect(stateOf().deploysReadAt ?? null).toBeNull()
    expect(db.releases.docs).toHaveLength(0)
    expect(await refreshDeploys(project, now)).toBeNull()
    expect(stateOf()).toMatchObject({ deploysReadAt: now, deploysScan: null })
    expect(await spans()).toMatchObject([{ commit: COMMIT, current: true }])
  })

  it('o deploy além do teto de páginas é achado na leitura seguinte, sem repetir as primeiras', async () => {
    const project = await requireObservedProject(PROJECT)
    addRelease(OLD, [NOW - 9 * HOUR])
    runs.push(...Array.from({ length: 5_050 }, (_, index) => failed(index + 1, SINCE - HOUR - index * 1_000)), deploy({ id: 9_000, created: SINCE - 5 * 24 * HOUR }))
    expect(await refreshDeploys(project, now)).toMatch(/ainda não foram conferidos/)
    expect(await spans()).toMatchObject([{ commit: OLD, current: true }])
    const { calls } = github
    expect(await refreshDeploys(project, now)).toBeNull()
    expect(github.calls - calls).toBeLessThan(5)
    expect((await spans())[0]).toMatchObject({ commit: COMMIT, current: true, spans: [[NOW - HOUR, NOW]] })
  })

  it('o que mudou no meio da varredura fica para a próxima, e a marca volta ao começo dela', async () => {
    const project = await requireObservedProject(PROJECT)
    runs.push(...Array.from({ length: 60 }, (_, index) => failed(index + 1, NOW - 5 * HOUR + index * MINUTE)))
    await refreshDeploys(project, now)
    const later = new Date(NOW + 5 * MINUTE)
    vi.setSystemTime(later)
    runs.push(deploy({ id: 1000, at: NOW + 2 * MINUTE }))
    expect(await refreshDeploys(project, later)).toMatch(/conferidos no GitHub até/)
    expect(stateOf().deploysReadAt).toEqual(now)
    expect(await refreshDeploys(project, later)).toBeNull()
    expect(db.releases.docs).toMatchObject([{ commit: COMMIT }])
  })

  it('muitas execuções no mesmo instante não param a leitura', async () => {
    runs.push(...Array.from({ length: 90 }, (_, index) => failed(index + 1, NOW - 5 * HOUR + index * 1_000)), deploy({ id: 1000, at: NOW - HOUR }))
    await caughtUp()
    expect(await spans()).toMatchObject([{ commit: COMMIT, current: true }])
  })

  it('a reexecução de um deploy criado muito antes é encontrada', async () => {
    addRelease(COMMIT, [NOW - 9 * HOUR])
    addRelease(NEXT, [NOW - 5 * HOUR])
    runs.push(deploy({ id: 1000, created: NOW - 20 * 24 * HOUR }), ...Array.from({ length: 120 }, (_, index) => failed(index + 1, NOW - 15 * 24 * HOUR + index * MINUTE)))
    await caughtUp()
    expect((await spans())[0]).toEqual({ commit: COMMIT, current: true, spans: [[NOW - 9 * HOUR, NOW - 5 * HOUR], [NOW - HOUR, NOW]] })
  })
})

describe('troca da fonte de deploy', () => {
  const owner = { id: 'dono', name: 'Dono', via: 'screen' as const }
  const CHANGED = NOW - 2 * HOUR
  const edit = async (change: object) => {
    await updateObservabilityProject(PROJECT, updateObservabilityProjectSchema.parse({ version: db.projects.docs.find(({ _id }) => _id === PROJECT)!.version, ...change }), owner, new Date(CHANGED))
  }
  const window = (at: number) => ({ from: new Date(at), to: new Date(at + MINUTE) })
  const receives = (commit: string, at: number) =>
    refused(async () => {
      const project = await requireObservedProject(PROJECT)
      await requireOnAir(project, await provenRelease(project, commit, now), window(at), now)
    })

  it('sem fonte, a última versão vale até a retirada e nada depois', async () => {
    addRelease(COMMIT, [NOW - 5 * HOUR])
    await edit({ deploy: null })
    expect(await receives(COMMIT, CHANGED - HOUR)).toBe('ok')
    expect(await receives(COMMIT, CHANGED + MINUTE)).toBe('RELEASE_ENDED')
    expect(await spans()).toEqual([{ commit: COMMIT, current: false, spans: [[NOW - 5 * HOUR, CHANGED]] }])
  })

  it('a leitura que termina depois da retirada não reabre a vigência da fonte', async () => {
    addRelease(COMMIT, [NOW - 5 * HOUR])
    runs.push(deploy({ sha: NEXT, at: CHANGED + 10 * MINUTE }))
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    const reply = github.actions!
    const asked = new Promise<void>((resolve) => {
      github.actions = async (path) => {
        if (path.includes('/jobs')) {
          resolve()
          await held
        }
        return reply(path)
      }
    })
    const reading = syncDeployChoice(PROJECT, now)
    await asked
    await edit({ deploy: null })
    release()
    await reading
    expect(db.releases.docs.map(({ commit }) => commit)).toEqual([COMMIT])
    expect(await receives(NEXT, CHANGED + 20 * MINUTE)).toBe('RELEASE_PENDING')
    expect(await spans()).toEqual([{ commit: COMMIT, current: false, spans: [[NOW - 5 * HOUR, CHANGED]] }])
  })

  it('a gravação que passou junto com a retirada não vale em nenhuma leitura', async () => {
    const [task, late] = [taskId(1), CHANGED + 10 * MINUTE]
    addTask(task, 'DND-1', { epicId: 'epico' })
    addDelivery(task, NEXT, 'nandobfer/dndicas')
    db.diffs.docs.push({ _id: `${PROJECT}|${COMMIT}..${NEXT}`, project: PROJECT, state: 'ok', added: [NEXT.slice(0, 12)], removed: [], truncated: false })
    // Esta já estava comprovada no ar antes do corte.
    const known = taskId(2)
    addTask(known, 'DND-2', { epicId: 'epico' })
    addDelivery(known, COMMIT, 'nandobfer/dndicas', 2)
    db.diffs.docs.push({ _id: `${PROJECT}|..${COMMIT}`, project: PROJECT, state: 'ok', added: [COMMIT.slice(0, 12)], removed: [], truncated: false })
    const deliveryOf = async (id: string) => (await loadEpicScope('epico', null, NOW)).deliveries.find((item) => item.taskId === id)
    addRelease(COMMIT, [NOW - 5 * HOUR])
    runs.push(deploy({ sha: NEXT, at: late }))
    // A retirada acontece depois da leitura dos cortes e antes da gravação.
    const write = db.releases.bulkWrite
    const racing = vi.spyOn(db.releases, 'bulkWrite').mockImplementationOnce(async (...args) => {
      await edit({ deploy: null })
      return write.apply(db.releases, args)
    })
    await syncDeployChoice(PROJECT, now)
    racing.mockRestore()
    expect(db.releases.docs.find(({ commit }) => commit === NEXT)).toMatchObject({ starts: [new Date(late)] })

    expect(await spans()).toEqual([{ commit: COMMIT, current: false, spans: [[NOW - 5 * HOUR, CHANGED]] }])
    const history = await ReleaseHistory.load(await requireObservedProject(PROJECT), 'production', NOW)
    expect(history.list.map(({ commit }) => commit)).toEqual([COMMIT])
    expect(history.spans).toMatchObject([{ commit: COMMIT, startAt: NOW - 5 * HOUR, endAt: CHANGED, cut: true }])
    expect(history.current).toBeNull()
    expect(history.at(CHANGED + MINUTE)).toBeNull()
    expect([history.hasUnproven(NOW - 4 * HOUR, CHANGED), history.hasUnproven(NOW - HOUR, NOW)]).toEqual([false, true])
    expect(await ReleaseHistory.current(PROJECT, 'production', NOW)).toBeNull()
    // Num acesso que termina antes do corte, ela era a atual.
    expect(await ReleaseHistory.current(PROJECT, 'production', NOW, { from: NOW - 4 * HOUR, to: CHANGED - MINUTE })).toMatchObject({ commit: COMMIT })
    expect(await deliveryOf(task)).toMatchObject({ releases: [], exposure: [], project: null })
    expect(await deliveryOf(known)).toMatchObject({ exposure: [{ from: new Date(NOW - 5 * HOUR).toISOString(), to: new Date(CHANGED).toISOString() }] })

    // Com a fonte ainda valendo, a mesma gravação associa a entrega.
    Object.assign(db.projects.docs.find(({ _id }) => _id === PROJECT)!, { proofCuts: [] })
    expect(await deliveryOf(task)).toMatchObject({ publishedAt: new Date(late).toISOString(), project: { id: PROJECT } })
  })

  it('a mesma versão comprovada de novo depois da lacuna volta a contar, sem virar troca', async () => {
    const task = taskId(1)
    addTask(task, 'DND-1', { epicId: 'epico' })
    addDelivery(task, COMMIT, 'nandobfer/dndicas')
    db.diffs.docs.push({ _id: `${PROJECT}|..${COMMIT}`, project: PROJECT, state: 'ok', added: [COMMIT.slice(0, 12)], removed: [], truncated: false })
    addRelease(COMMIT, [NOW - 5 * HOUR])
    await edit({ deploy: null })
    db.releases.docs[0]!.starts = [new Date(NOW - 5 * HOUR), new Date(NOW - HOUR)]
    const history = await ReleaseHistory.load(await requireObservedProject(PROJECT), 'production', NOW)
    expect(history.current).toMatchObject({ commit: COMMIT })
    expect(history.changes(0, NOW)).toMatchObject([{ state: 'baseline' }])
    expect((await loadEpicScope('epico', null, NOW)).deliveries[0]!.exposure).toEqual([
      { from: new Date(NOW - 5 * HOUR).toISOString(), to: new Date(CHANGED).toISOString() },
      { from: new Date(NOW - HOUR).toISOString(), to: new Date(NOW).toISOString() },
    ])
  })

  it.each(['falha', 'sucesso'] as const)('a leitura que termina depois, com %s, não desfaz o avanço de outra da mesma fonte', async (outcome) => {
    const project = await requireObservedProject(PROJECT)
    runs.push(...Array.from({ length: 100 }, (_, index) => deploy({ id: index + 1, at: NOW - 5 * HOUR + index * MINUTE, conclusion: 'failure' })))
    const state = () => db.states.docs.find(({ project: id }) => id === PROJECT)!
    const reply = github.actions!
    let pending = true
    let advanced: unknown
    github.actions = async (path) => {
      if (pending && path.includes('/jobs')) {
        pending = false
        await syncDeployChoice(PROJECT, now)
        await syncDeployChoice(PROJECT, now)
        advanced = structuredClone(state().deploysScan)
        if (outcome === 'falha') throw new GithubError('GitHub indisponível', 'NETWORK' as never)
      }
      return reply(path)
    }
    expect(await refreshDeploys(project, now)).toMatch(/ainda não foram conferidos/)
    expect(advanced).toMatchObject({ startedAt: now })
    expect(state().deploysScan).toEqual(advanced)
    expect(state().deploys).toMatchObject({ state: outcome === 'falha' ? 'unavailable' : 'partial' })
    expect(await refreshDeploys(await requireObservedProject(PROJECT), now)).toBeNull()
  })

  it.each(['antes', 'durante'] as const)('a leitura antiga que termina %s da parcial da fonte nova não empresta a marca dela', async (when) => {
    const old = await requireObservedProject(PROJECT)
    await edit({ deploy: { workflow: 'ci-cd.yml', job: 'Deploy production', branch: 'release' } })
    const current = await requireObservedProject(PROJECT)
    runs.push(...Array.from({ length: 60 }, (_, index) => ({ ...deploy({ id: index + 1, at: CHANGED + (index + 1) * MINUTE, conclusion: 'failure' }), branch: 'release' })))
    if (when === 'antes') await refreshDeploys(old, now)
    else {
      const reply = github.actions!
      let pending = true
      github.actions = async (path) => {
        if (pending && path.includes('/jobs')) {
          pending = false
          await refreshDeploys(old, now)
        }
        return reply(path)
      }
    }
    expect(await refreshDeploys(current, now)).toMatch(/ainda não foram conferidos/)

    const state = db.states.docs.find(({ project: id }) => id === PROJECT)!
    expect(state).toMatchObject({ deploysReadAt: null, deploysScan: { startedAt: now } })
    // A falha do GitHub também não traz de volta a marca de outra fonte.
    github.failure = new GithubError('GitHub indisponível', 'NETWORK' as never)
    expect(await refreshDeploys(await requireObservedProject(PROJECT), now)).toMatch(/ainda não foram conferidos/)
    expect(state.deploysReadAt).toBeNull()
  })

  it('com varredura pendente, a marca recente não cala o aviso', async () => {
    const project = await requireObservedProject(PROJECT)
    await refreshDeploys(project, now)
    const state = db.states.docs.find(({ project: id }) => id === PROJECT)!
    Object.assign(state, { deploysScan: { startedAt: now, before: new Date(NOW - HOUR), seen: [] } })
    runs.push(...Array.from({ length: 60 }, (_, index) => deploy({ id: index + 1, created: NOW - 2 * HOUR - index * MINUTE, at: NOW - MINUTE, conclusion: 'failure' })))
    expect(await refreshDeploys(await requireObservedProject(PROJECT), now)).toMatch(/conferidos no GitHub até/)
  })

  it('a situação gravada pela fonte anterior não faz a nova pular deploys', async () => {
    const before = await requireObservedProject(PROJECT)
    await edit({ deploy: { workflow: 'ci-cd.yml', job: 'Deploy production', branch: 'release' } })
    await syncDeployChoice(PROJECT, new Date(CHANGED + MINUTE))
    await refreshDeploys(before, now)
    runs.push(deploy({ at: CHANGED + 5 * MINUTE, branch: 'release' }))
    expect(await refreshDeploys(await requireObservedProject(PROJECT), now)).toBeNull()
    expect(await spans()).toMatchObject([{ commit: COMMIT, current: true }])
  })

  it('a fonte nova comprova a versão que estava no ar na troca', async () => {
    addRelease(OLD, [NOW - 5 * HOUR])
    await edit({ deploy: { workflow: 'ci-cd.yml', job: 'Deploy production', branch: 'release' } })
    runs.push(deploy({ at: CHANGED - HOUR, branch: 'release' }))
    await syncDeployChoice(PROJECT, now)
    expect(await receives(COMMIT, CHANGED + HOUR)).toBe('ok')
    expect(await receives(OLD, CHANGED + HOUR)).toBe('RELEASE_ENDED')
  })

  it('ao retirar o ambiente, o GitHub Actions que ficou confirma a versão e o período não se parte', async () => {
    db.projects.docs.find(({ _id }) => _id === PROJECT)!.environmentId = 'env1'
    addRelease(COMMIT, [NOW - 5 * HOUR])
    runs.push(deploy({ at: NOW - 5 * HOUR }))
    await edit({ environmentId: null })
    expect(await receives(COMMIT, CHANGED + HOUR)).toBe('ok')
    expect(await spans()).toEqual([{ commit: COMMIT, current: true, spans: [[NOW - 5 * HOUR, NOW]] }])
  })

  it('ao retirar o workflow, o ambiente que ficou confirma a versão dele', async () => {
    db.projects.docs.find(({ _id }) => _id === PROJECT)!.environmentId = 'env1'
    db.deploys.docs.push({ _id: 'x1', environmentId: 'env1', kind: 'deploy', status: 'success', commit: COMMIT, version: null, finishedAt: new Date(NOW - 5 * HOUR) })
    addRelease(COMMIT, [NOW - 5 * HOUR])
    await edit({ deploy: null })
    await refreshDeploys(await requireObservedProject(PROJECT), now)
    expect(await receives(COMMIT, CHANGED + HOUR)).toBe('ok')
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
