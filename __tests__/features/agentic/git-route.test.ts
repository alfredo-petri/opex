import { describe, expect, it } from 'vitest'
import { applyRoute, protectedRefs, prRouteProblem, routeMismatch, routeText, toRouteDto, workbenchRepo, type GitRoute } from '@/features/agentic/git-route'
import { cleanupPrompt, deletePrBranchPrompt, implementPrompt, mergePrPrompt, planPrompt, prPrompt, routePlanningNote, type WorkbenchContext } from '@/features/agentic/prompts'
import { defaultCentralConfig } from '@/features/agentic/schemas'

/** Rota do código das mesas (OPE-289): base e destino efetivos, travas e o que os agentes recebem. */

const config = defaultCentralConfig('/repo')
const isolated: GitRoute = { mode: 'isolated', epicId: 'e1', integrationId: 'i1', repo: 'o/app', base: 'epic/x', target: 'epic/x', finalTarget: 'main', baseSha: null, at: '2026-12-01T00:00:00Z' }
const inherited: GitRoute = { ...isolated, mode: 'inherited', integrationId: null, base: 'main', target: 'main' }
const ctx = (route: GitRoute | null): WorkbenchContext => ({ code: 'OPE-2', title: 'Tela', projectName: 'App', repo: 'o/app', sessionDirectory: '/repo', worktreePath: '/repo/worktrees/ope-2', branch: 'feat/ope-2', composeProject: 'app-ope-2', route })
const routed = applyRoute(config, isolated)
const pr = { number: 7, url: 'https://github.com/o/app/pull/7' }

describe('configuração efetiva', () => {
  it('troca base e destino só em memória e mantém o resto', () => {
    expect(routed.git).toEqual({ ...config.git, baseBranch: 'epic/x', prTargetBranch: 'epic/x' })
    expect(config.git.baseBranch).toBe('main')
  })

  it('sem rota, ou com uma igual à da central, devolve a própria configuração', () => {
    expect(applyRoute(config, null)).toBe(config)
    expect(applyRoute(config, inherited)).toBe(config)
  })

  it('a rota congelada vence a central que mudou depois', () => {
    expect(applyRoute({ ...config, git: { ...config.git, baseBranch: 'develop', prTargetBranch: 'develop' } }, inherited).git).toMatchObject({ baseBranch: 'main', prTargetBranch: 'main' })
  })
})

describe('travas', () => {
  it('a branch do épico e o destino final nunca são apagados', () => {
    expect(protectedRefs(routed.git, isolated)).toEqual(['main', 'epic/x'])
    expect(protectedRefs(config.git, { ...isolated, finalTarget: 'develop' }, 'trunk')).toEqual(['main', 'epic/x', 'develop', 'trunk'])
  })

  it('PR com outro destino é recusado; sem rota ou sem resposta do GitHub, não há o que conferir', () => {
    expect(routeMismatch(isolated, 'main')).toContain('O PR aponta para main, mas o destino desta mesa é epic/x')
    expect([routeMismatch(isolated, 'epic/x'), routeMismatch(null, 'main'), routeMismatch(isolated, null)]).toEqual([null, null, null])
  })

  it('o PR da mesa é o do repositório, da branch e do destino gravados', () => {
    const doc = { gitRoute: isolated, branch: 'feat/ope-2' }
    const pull = { base: { ref: 'epic/x' }, head: { ref: 'feat/ope-2' } }
    expect(prRouteProblem(doc, pr.url, pull)).toBeNull()
    expect(prRouteProblem(doc, 'https://github.com/o/outro/pull/7', pull)).toContain('o repositório desta mesa é o/app')
    expect(prRouteProblem(doc, pr.url, { ...pull, head: { ref: 'outra' } })).toContain('sai da branch outra')
    expect(prRouteProblem(doc, pr.url, { ...pull, base: { ref: 'main' } })).toContain('aponta para main')
    expect(prRouteProblem({ gitRoute: null }, 'https://github.com/o/outro/pull/7', pull)).toBeNull()
  })

  it('o repositório gravado vence o vínculo atual do projeto', () => {
    const linked = { repo: 'o/novo', repoUrl: 'https://github.com/o/novo' }
    expect(workbenchRepo(isolated, linked)).toEqual({ repo: 'o/app', repoUrl: 'https://github.com/o/app' })
    expect(workbenchRepo(null, linked)).toBe(linked)
  })

  it('a tela recebe só o necessário', () => {
    expect(toRouteDto(isolated)).toEqual({ mode: 'isolated', base: 'epic/x', target: 'epic/x', finalTarget: 'main' })
    expect([routeText(isolated), routeText(inherited)]).toEqual(['epic/x → PR para epic/x → final: main', 'main → PR para main'])
  })
})

describe('instruções dos agentes', () => {
  it('o plano lê o código da branch do épico, que pode não estar no checkout', () => {
    const text = planPrompt(routed, ctx(isolated), 'Tarefa')
    expect(text).toContain('origin/epic/x')
    expect(text).toContain('Não planeje sobre outra branch')
    expect(routePlanningNote(inherited)).toBe('')
  })

  it('implementação e PR usam a branch do épico, sem substituta', () => {
    const text = implementPrompt(routed, ctx(isolated), 1)
    expect(text).toContain('git worktree add -b feat/ope-2 /repo/worktrees/ope-2 origin/epic/x')
    expect(text).toContain('NÃO use outra branch no lugar')
    expect(prPrompt(routed, ctx(isolated), { code: 'OPE-2', title: 'Tela' }, null)).toContain('epic/x')
  })

  it('não gera comando de merge isolado e a limpeza preserva as branches', () => {
    expect(() => mergePrPrompt(routed, ctx(isolated), pr)).toThrow(/Merge manual necessário.*epic\/x/)
    expect(mergePrPrompt(routed, ctx(inherited), pr)).toContain('gh pr merge')
    expect(deletePrBranchPrompt(routed, ctx(isolated), { ...pr, branch: 'feat/ope-2' })).toContain('a branch `main`')
    const cleaning = { ...routed, cleanup: { teardownEnvironment: false, removeWorktree: true, deleteBranch: true } }
    expect(cleanupPrompt(cleaning, ctx(isolated), false)).toContain('nem apague a branch do épico')
    expect(cleanupPrompt(cleaning, { ...ctx(isolated), branch: 'epic/x' }, false)).not.toContain('git branch -D')
  })

  it('no modo herdado, os textos do plano e da implementação não mudam', () => {
    expect(planPrompt(config, ctx(inherited), 'Tarefa')).toBe(planPrompt(config, ctx(null), 'Tarefa'))
    expect(implementPrompt(config, ctx(inherited), 1)).toBe(implementPrompt(config, ctx(null), 1))
  })
})
