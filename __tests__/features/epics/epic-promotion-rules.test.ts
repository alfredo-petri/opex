import { describe, expect, it } from 'vitest'
import { developmentState } from '@/features/epics/development-state'
import { hasPromotionBlock, promotionBlock, promotionTitle, withPromotionBlock } from '@/features/epics/promotion/body'
import { attributeCommits } from '@/features/epics/promotion/commits'
import { acceptancesOf, approvalLoss, checkStateOf, evaluatePromotion, impedimentsOf } from '@/features/epics/promotion/rules'
import type { PullFacts } from '@/features/epics/promotion/types'
import { check, childOf, pullFacts } from '../../helpers/epic-promotion'

/** Regras puras da entrega final (OPE-291). */

const ids = (pull: Partial<PullFacts>, emptyReads = 0) => impedimentsOf({ pull: pullFacts(pull), children: [childOf('OPE-2')], emptyReads }).map((item) => item.id)
const facts = (fields: Partial<Parameters<typeof evaluatePromotion>[0] & object> = {}) => ({ status: 'open' as const, comparison: { ahead: 1 }, pull: null, emptyReads: 0, approval: null, merge: null, ...fields })

describe('verificações', () => {
  it('cancelada ou sem conclusão conhecida nunca vale como aprovada', () => {
    expect(checkStateOf('COMPLETED', 'CANCELLED')).toBe('inconclusive')
    expect(checkStateOf('COMPLETED', null)).toBe('inconclusive')
    expect(checkStateOf('COMPLETED', 'STALE')).toBe('inconclusive')
    expect(checkStateOf('QUEUED', null)).toBe('running')
    expect(checkStateOf('COMPLETED', 'SKIPPED')).toBe('ok')
  })

  it('sem obrigatórias declaradas, todas bloqueiam; com obrigatórias, as demais viram aviso', () => {
    expect(ids({ checks: [check('Vitest', 'ok'), check('Lint', 'failed')] })).toEqual(['failed_checks'])
    const mixed = { checks: [check('Vitest', 'ok', true), check('Lint', 'failed')] }
    expect(ids(mixed)).toEqual([])
    expect(acceptancesOf(pullFacts(mixed))).toEqual([expect.objectContaining({ id: 'optional_checks', message: expect.stringContaining('Lint') })])
  })

  it('nenhuma verificação só vale depois da segunda leitura, e com aceite', () => {
    expect(ids({ checks: [] }, 1)).toEqual(['no_checks_yet'])
    expect(ids({ checks: [] }, 2)).toEqual([])
    expect(acceptancesOf(pullFacts({ checks: [] })).map((item) => item.id)).toEqual(['no_checks'])
  })
})

describe('impedimentos', () => {
  it.each<[string, Partial<PullFacts>]>([
    ['conflict', { mergeable: 'CONFLICTING', mergeState: 'DIRTY' }],
    ['behind', { mergeState: 'BEHIND' }],
    ['draft', { draft: true }],
    ['changes', { changesRequested: true }],
    ['review', { reviewDecision: 'REVIEW_REQUIRED' }],
    ['method', { mergeCommitAllowed: false }],
    ['running_checks', { checks: [check('Vitest', 'running')] }],
    ['inconclusive_checks', { checks: [check('Vitest', 'inconclusive')] }],
    ['inconclusive_checks', { checksPartial: true }],
    ['computing', { mergeable: 'UNKNOWN' }],
    ['protection', { mergeState: 'BLOCKED' }],
  ])('%s', (id, pull) => expect(ids(pull)).toEqual([id]))
})

describe('aprovação', () => {
  const approved = { prNumber: 1, headSha: 'a', target: 'main', children: ['x', 'y'] }
  it.each([
    ['pull', { prNumber: 2 }],
    ['commit', { headSha: 'b' }],
    ['target', { target: 'dev' }],
    ['children', { children: ['x'] }],
  ])('cai quando muda: %s', (reason, change) => expect(approvalLoss(approved, { ...approved, ...change })).toBe(reason))
  it('a ordem das tarefas não importa', () => expect(approvalLoss(approved, { ...approved, children: ['y', 'x'] })).toBeNull())
})

describe('etapa', () => {
  const child = childOf('OPE-2')
  const stage = (value: Parameters<typeof evaluatePromotion>[0], children = [child]) => evaluatePromotion(value, children).stage

  it('acompanha a entrega do desenvolvimento à comprovação', () => {
    expect(stage(null, [childOf('OPE-2', { situation: 'pending' })])).toBe('developing')
    expect(stage(null)).toBe('ready')
    expect(stage(facts({ pull: pullFacts({ state: 'closed' }) }))).toBe('closed')
    expect(stage(facts({ pull: pullFacts() }))).toBe('approve')
    expect(stage(facts({ pull: pullFacts({ checks: [check('Vitest', 'running')] }) }))).toBe('approve')
    expect(stage(facts({ pull: pullFacts({ checks: [check('Vitest', 'running')] }), approval: {} }))).toBe('waiting')
    expect(stage(facts({ pull: pullFacts({ mergeState: 'DIRTY' }), approval: {} }))).toBe('blocked')
    expect(stage(facts({ pull: pullFacts(), approval: {} }))).toBe('merge')
    expect(stage(facts({ pull: pullFacts({ state: 'merged' }), merge: {} }))).toBe('merged')
    expect(stage(facts({ pull: pullFacts(), approval: {}, merge: {} }))).toBe('merged')
    expect(stage(facts({ pull: pullFacts({ baseProtected: true }) }))).toBe('approve')
    expect(stage(facts({ pull: pullFacts({ baseProtected: true }), approval: {} }))).toBe('github')
    expect(stage(facts({ pull: pullFacts({ baseProtected: true, checks: [check('Vitest', 'running')] }), approval: {} }))).toBe('waiting')
    expect(stage(facts({ merge: {} }), [childOf('OPE-2', { delivered: true })])).toBe('delivered')
  })
})

describe('commits por tarefa', () => {
  const owners = [{ taskId: 'a', code: 'OPE-2', mergeShas: ['m1'] }, { taskId: 'b', code: 'OPE-3', mergeShas: ['s1'] }]

  it('separa o que veio de cada tarefa, as sincronizações e as diferenças extras', () => {
    const result = attributeCommits([
      { sha: 'c1', message: 'primeiro', parents: ['base'] },
      { sha: 'c2', message: 'segundo', parents: ['c1'] },
      { sha: 'm1', message: 'Merge pull request #7', parents: ['base', 'c2'] },
      { sha: 's1', message: 'feat: squash (#8)', parents: ['m1'] },
      { sha: 'sync', message: "Merge branch 'main'", parents: ['s1', 'fora'] },
      { sha: 'x1', message: 'ajuste à mão\n\ndetalhe', parents: ['sync'] },
    ], owners)
    expect(result).toEqual({ byTask: { a: 3, b: 1 }, syncs: 1, extras: [{ sha: 'x1', subject: 'ajuste à mão' }], extraCount: 1 })
  })

  it('reconhece pelo código exato: OPE-2 não leva o commit da OPE-29', () => {
    expect(attributeCommits([{ sha: 'z', message: 'feat(OPE-29): outra', parents: [] }], owners)).toMatchObject({ byTask: {}, extraCount: 1 })
  })
})

describe('texto do PR', () => {
  const root = { code: 'OPE-1', title: 'Branches (OPE-2) closes #12 @fulano' }
  const block = promotionBlock({ epicId: 'e1', root, branch: 'epic/x', target: 'main', children: [childOf('OPE-2', { title: 'Corrige, fixes #44' }), childOf('OPE-3', { situation: 'excluded', reason: 'Cancelada' })], comparison: { extras: [{ sha: 'abcdef123', subject: 'closes #9' }], extraCount: 3, partial: true } })

  it('o título leva só o código da raiz, para não contar como entrega de uma filha', () => {
    expect(promotionTitle(root)).toMatch(/^OPE-1: entrega final/)
    expect(promotionTitle(root)).not.toMatch(/OPE-2|#12|@/)
  })

  it('o corpo lista raiz, filhas, exclusões e extras sem fechar issues nem citar pessoas', () => {
    expect(block).toContain('OPE-3 · Tarefa OPE-3: Cancelada')
    expect(block).toContain('`abcdef1`')
    expect(block).toContain('e mais 2')
    expect(block).not.toMatch(/#\d|@fulano/)
  })

  it('troca só o próprio bloco e preserva o que a pessoa escreveu', () => {
    const first = withPromotionBlock('Meu texto', 'e1', block)
    const second = withPromotionBlock(`${first}\n\nMais texto`, 'e1', block.replace('OPE-3', 'OPE-4'))
    expect(second).toMatch(/^Meu texto/)
    expect(second).toMatch(/Mais texto$/)
    expect(second.match(/<!-- opex:entrega-final:e1 -->/g)).toHaveLength(1)
    expect(hasPromotionBlock(second, 'e1')).toBe(true)
    expect(hasPromotionBlock(second, 'e2')).toBe(false)
  })
})

describe('estado do épico', () => {
  const child = (fields = {}) => ({ delivered: false, integrated: true as boolean | null, active: false, started: true, fromAnalysis: false, ...fields })
  const state = (children: ReturnType<typeof child>[], status: 'active' | 'concluded' | 'archived' = 'active') => developmentState({ status, cycle: 1, children })

  it('Desenvolvido: tudo na branch do épico e algo ainda fora do destino final', () => {
    expect(state([child(), child({ delivered: true })])).toBe('developed')
    expect(state([child(), child({ integrated: false })])).toBe('developing')
    expect(state([child({ active: true })])).toBe('developing')
    expect(state([child({ delivered: true })])).toBe('delivered')
  })

  it('concluir o épico não transforma código parado na branch em Entregue', () => {
    expect(state([child()], 'concluded')).toBe('developed')
    expect(state([child()], 'archived')).toBe('archived')
  })

  it('épico que herda da central continua como antes', () => {
    expect(state([child({ integrated: null })], 'concluded')).toBe('delivered')
    expect(state([child({ integrated: null })])).toBe('developing')
  })
})
