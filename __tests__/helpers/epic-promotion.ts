import type { PromotionCheck, PromotionChildDto, PullFacts, RepoPromotionDto } from '@/features/epics/promotion/types'
import { memoryModel, type MemoryModel } from './memory-model'

/** Entrega final dos épicos (OPE-291): coleção em memória e dados de exemplo. */

const DEFAULTS = { status: 'open', prNumber: null, prUrl: null, pull: null, comparison: null, otherPulls: [], emptyReads: 0, approval: null, approvalLost: null, mergeRequest: null, merge: null, cleanup: null, children: [], checkedAt: null, error: null, waiting: null, sampled: false, lease: null }

/** Os padrões do schema e o índice único parcial (`one_open_promotion`), que a coleção em memória não teria. */
export function promotionModel(): MemoryModel {
  const model = memoryModel()
  const create = model.create
  model.create = async (doc) => {
    const next = { ...DEFAULTS, ...doc }
    if (next.status === 'open' && model.docs.some((item) => item.status === 'open' && item.integrationId === doc.integrationId)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return create(next)
  }
  return model
}

/** Verificação como o GraphQL do GitHub a devolve. */
export const checkRun = (name: string, conclusion: string | null, fields: Record<string, unknown> = {}) => ({ __typename: 'CheckRun', name, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, detailsUrl: `https://ci.test/${name}`, isRequired: false, ...fields })

export const check = (name: string, state: PromotionCheck['state'], required = false): PromotionCheck => ({ name, state, required, url: null })

export const pullFacts = (fields: Partial<PullFacts> = {}): PullFacts => ({ number: 100, url: 'https://github.com/o/app/pull/100', state: 'open', draft: false, headRef: 'epic/x', headSha: 'aaaa1111', baseRef: 'main', baseSha: 'bbbb2222', mergeable: 'MERGEABLE', mergeState: 'CLEAN', reviewDecision: null, changesRequested: false, checks: [check('Vitest', 'ok')], checksPartial: false, mergeCommitAllowed: true, baseProtected: false, mergedAt: null, mergeSha: null, ...fields })

export const childOf = (code: string, fields: Partial<PromotionChildDto> = {}): PromotionChildDto => ({ taskId: `id-${code}`, code, title: `Tarefa ${code}`, situation: 'included', reason: null, delivered: false, commits: 1, pr: null, ...fields })

/** O que o diálogo de abrir ou reabrir envia: exatamente o que estava na tela. */
export const confirmedOpen = ({ branch, target, comparison, children }: RepoPromotionDto) => ({ branch, target, baseSha: comparison?.baseSha ?? 'semleitura', headSha: comparison?.headSha ?? 'semleitura', children: children.filter((item) => item.situation === 'included').map((item) => item.taskId) })

export const repoDto = (fields: Partial<RepoPromotionDto> = {}): RepoPromotionDto => ({
  projectId: 'p1', projectName: 'App', repo: 'o/app', branch: 'epic/x', target: 'main', stage: 'ready', children: [childOf('OPE-2')],
  comparison: { baseSha: 'bbbb2222', headSha: 'aaaa1111', ahead: 1, behind: 0, byTask: { 'id-OPE-2': 1 }, syncs: 0, extras: [], extraCount: 0, partial: false, missing: [] },
  pull: null, otherPulls: [], impediments: [], acceptances: [], approval: null, approvalLost: null, merge: null, cleanup: null, sharedWith: [], history: [], checkedAt: '2026-12-28T12:00:00.000Z', error: null, ...fields,
})
