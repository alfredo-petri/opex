import { describe, expect, it } from 'vitest'
import { applyRoute, protectedRefs, routeMismatch, routeText, type GitRoute } from '@/features/agentic/git-route'
import { defaultCentralConfig } from '@/features/agentic/schemas'
import type { DeliveryFacts, DeliveryPrFact } from '@/features/epics/delivery-proof'
import { proofOf } from '@/features/epics/delivery-proof'
import { activeIntegration, awaitingFinal, branchNameIssue, currentIntegration, dependencyEnforced, integrationConflict, integrationProofOf, integrationRecordOf, routeOf } from '@/features/epics/integration/rules'
import type { IEpicIntegration } from '@/lib/db/models/Epic'

/** Regras puras da branch de integração (OPE-289): nomes, rota e as duas provas de entrega. */

const AT = new Date('2026-12-10T10:00:00Z')
const git = { baseBranch: 'develop', prTargetBranch: 'main' }
const integration = (fields: Partial<IEpicIntegration> = {}): IEpicIntegration => ({ id: 'i1', projectId: 'p1', repo: 'o/app', branch: 'epic/x', finalBranch: 'main', origin: 'existing', createdFrom: null, state: 'active', by: 'local', at: AT, retiredAt: null, ...fields })
const pr = (fields: Partial<DeliveryPrFact> = {}): DeliveryPrFact => ({ repo: 'o/app', number: 7, url: 'https://github.com/o/app/pull/7', title: '', state: 'merged', baseRef: 'epic/x', mergeSha: 's7', mergedAt: '2026-12-11T10:00:00Z', via: 'workbench', ...fields })
const facts = (prs: DeliveryPrFact[], contained: { repo?: string; integrationId: string | null; branch: string; sha: string }[] = []): DeliveryFacts => ({ prs, evidence: { contained: contained.map((fact) => ({ repo: 'o/app', ...fact })) }, defaultBranch: 'main', checkedAt: AT, error: null })
const isolated: GitRoute = routeOf({ epicId: 'e1', repo: 'o/app', git, integration: integration(), at: AT })

describe('nome da branch', () => {
  it.each(['epic/ope-271-branches', 'release/1.2', 'a_b'])('aceita %s', (name) => expect(branchNameIssue(name)).toBeNull())
  // O nome entra em comandos de shell: nada que o shell ou o Git interprete passa.
  it.each(['', 'a b', '$(rm -rf x)', 'a;b', '-x', 'a..b', 'a/', '/a', 'a//b', '.a', 'a/.b', 'a.lock', 'a.', 'HEAD', 'refs/heads/a', 'épico', 'x'.repeat(121)])('recusa "%s"', (name) => expect(branchNameIssue(name)).toBeTruthy())
})

describe('rota', () => {
  it('sem integração, base e destino da central; com ela, a mesma branch nos dois e o destino final guardado', () => {
    expect(routeOf({ epicId: 'e1', repo: 'o/app', git, integration: null, at: AT })).toMatchObject({ mode: 'inherited', integrationId: null, base: 'develop', target: 'main', finalTarget: 'main' })
    expect(isolated).toMatchObject({ mode: 'isolated', integrationId: 'i1', base: 'epic/x', target: 'epic/x', finalTarget: 'main' })
    expect(routeText(isolated)).toBe('epic/x → PR para epic/x → final: main')
  })

  it('troca a base e o destino só em memória; sem rota, a configuração é a própria da central', () => {
    const config = defaultCentralConfig('/app')
    expect(applyRoute(config, null)).toBe(config)
    expect(applyRoute(config, isolated).git).toMatchObject({ baseBranch: 'epic/x', prTargetBranch: 'epic/x' })
    expect(config.git.baseBranch).not.toBe('epic/x')
  })

  it('PR com outro destino é recusado; sem rota ou sem destino conhecido, nada a conferir', () => {
    expect(routeMismatch(isolated, 'main')).toContain('O PR aponta para main')
    expect(routeMismatch(isolated, 'epic/x')).toBeNull()
    expect(routeMismatch(null, 'main')).toBeNull()
    expect(routeMismatch(isolated, null)).toBeNull()
  })

  it('a limpeza protege a integração, a base, o destino final e a branch padrão', () => {
    expect(protectedRefs(git, isolated, 'trunk')).toEqual(expect.arrayContaining(['main', 'develop', 'epic/x', 'trunk']))
  })

  it('a central ou o projeto que mudou invalida a integração', () => {
    expect(integrationConflict(integration(), 'O/App', git)).toBeNull()
    expect(integrationConflict(integration(), 'o/outro', git)).toContain('mudou de o/app para o/outro')
    expect(integrationConflict(integration({ branch: 'develop' }), 'o/app', git)).toContain('base ou destino')
  })

  it('a configuração em criação vale mais que a ativa, e a aposentada não vale', () => {
    const list = [integration({ id: 'old', state: 'retired' }), integration({ id: 'on' }), integration({ id: 'new', state: 'creating' })]
    expect(currentIntegration(list, 'p1')!.id).toBe('new')
    expect(activeIntegration(list, 'p1')!.id).toBe('on')
    expect(currentIntegration(list, 'p2')).toBeNull()
    expect(currentIntegration(undefined, 'p1')).toBeNull()
  })
})

describe('as duas provas', () => {
  it('merge na integração serve às filhas do épico, e não ao destino final', () => {
    const delivery = facts([pr()])
    const integrated = integrationProofOf(delivery, integration())
    expect(integrated).toMatchObject({ delivered: true, pr: { number: 7 } })
    expect(proofOf(delivery, 'main').delivered).toBe(false)
    expect(awaitingFinal(proofOf(delivery, 'main'), integrated, integrationRecordOf(delivery, integration()), 'main')).toMatchObject({ delivered: false, reason: 'integrated_only', message: expect.stringContaining('main') })
  })

  it('o commit que chega ao destino final depois completa a entrega', () => {
    expect(proofOf(facts([pr()], [{ integrationId: null, branch: 'main', sha: 's7' }]), 'main')).toMatchObject({ delivered: true, pr: { number: 7 } })
    expect(proofOf(facts([pr()], [{ repo: 'o/outro', integrationId: null, branch: 'main', sha: 's7' }]), 'main', 'o/app').delivered).toBe(false)
    expect(proofOf(facts([pr({ repo: 'o/outro', baseRef: 'main' })]), 'main', 'o/app').delivered).toBe(false)
    // Evidência de outro destino ou de outro commit não conta.
    expect(proofOf(facts([pr()], [{ integrationId: null, branch: 'develop', sha: 's7' }]), 'main').delivered).toBe(false)
    expect(proofOf(facts([pr()], [{ integrationId: null, branch: 'main', sha: 'outro' }]), 'main').delivered).toBe(false)
  })

  it('entrega em main antes da integração só libera quando o commit está na branch do épico', () => {
    const early = pr({ baseRef: 'main', mergedAt: '2026-12-01T10:00:00Z' })
    expect(integrationProofOf(facts([early]), integration())).toMatchObject({ delivered: false, reason: 'not_in_integration', message: expect.stringContaining('Entregue em main') })
    expect(integrationProofOf(facts([early], [{ integrationId: 'i1', branch: 'epic/x', sha: 's7' }]), integration()).delivered).toBe(true)
    expect(integrationProofOf(facts([pr({ repo: 'o/outro' })]), integration()).delivered).toBe(false)
    expect(integrationProofOf(facts([early], [{ repo: 'o/outro', integrationId: 'i1', branch: 'epic/x', sha: 's7' }]), integration()).delivered).toBe(false)
  })

  it('a branch reutilizada não herda os merges anteriores à configuração, nem os de outra integração', () => {
    expect(integrationProofOf(facts([pr({ mergedAt: '2026-12-01T10:00:00Z' })]), integration()).delivered).toBe(false)
    expect(integrationProofOf(facts([pr({ baseRef: 'main' })], [{ integrationId: 'antiga', branch: 'epic/x', sha: 's7' }]), integration()).delivered).toBe(false)
  })

  it('na tarefa avulsa só trava a entrega que está apenas na branch de um épico; na filha, todas', () => {
    expect(dependencyEnforced(null, 'integrated_only')).toBe(true)
    expect(dependencyEnforced(null, 'no_pr')).toBe(false)
    expect(dependencyEnforced(null, null)).toBe(false)
    expect(dependencyEnforced('e1', 'no_pr')).toBe(true)
  })

  it('PR aberto ou nenhum PR mantém o motivo de sempre', () => {
    expect(integrationProofOf(facts([pr({ state: 'open', mergedAt: null, mergeSha: null })]), integration())).toMatchObject({ delivered: false, reason: 'open_pr' })
    expect(integrationProofOf(facts([]), integration())).toMatchObject({ delivered: false, reason: 'no_pr' })
    expect(integrationProofOf(null, integration())).toMatchObject({ delivered: false, reason: 'no_data' })
  })
})
