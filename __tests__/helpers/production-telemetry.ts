import valid from '../fixtures/production-telemetry/v1/valid.json'
import { memoryModel, type Doc, type MemoryModel } from './memory-model'
import { db, github, MINUTE } from './observability'

/** Telemetria de produção (OPE-294): coleções em memória com os índices únicos, deploys do GitHub Actions e lotes de exemplo. */

function withUnique(model: MemoryModel, fields: readonly string[]): MemoryModel {
  const create = model.create
  model.create = async (doc: Doc) => {
    if (model.docs.some((item) => fields.every((field) => (item[field] instanceof Date ? Number(item[field]) === Number(doc[field]) : item[field] === doc[field])))) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return create(doc)
  }
  return model
}

function hourModel() {
  const model = withUnique(memoryModel(), ['project', 'releaseId', 'hour'])
  /** Só a consulta dos totais por versão. */
  const aggregate = async ([{ $match }]: [{ $match: { project: string } }]) => {
    const found = new Map<unknown, { _id: unknown; accepted: number; lastReceivedAt: Date | null }>()
    for (const { releaseId, batches } of model.docs.filter(({ project }) => project === $match.project)) {
      const item = found.get(releaseId) ?? { _id: releaseId, accepted: 0, lastReceivedAt: null }
      for (const { at } of batches as { at: Date }[]) {
        item.accepted += 1
        if (!item.lastReceivedAt || at > item.lastReceivedAt) item.lastReceivedAt = at
      }
      found.set(releaseId, item)
    }
    return [...found.values()]
  }
  return Object.assign(model, { aggregate })
}

export const store = {
  sources: withUnique(memoryModel(), ['_id']),
  releases: memoryModel(),
  hours: hourModel(),
  batches: withUnique(memoryModel(), ['project', 'batch']),
}

export const productionModels = () => ({ ProductionTelemetrySource: store.sources, ProductionTelemetryRelease: store.releases, ProductionTelemetryHour: store.hours, ProductionTelemetryBatch: store.batches })

export const PROJECT = 'dndicas'
export const REPO = 'nandobfer/dndicas'
export const COMMIT = valid.release.commit
export const OLD = 'a'.repeat(40)
export const NEXT = 'b'.repeat(40)

export interface FakeRun {
  id: number
  sha: string
  /** Fim do job de deploy; `null` = ainda rodando. */
  at: number | null
  conclusion?: string
  event?: string
  branch?: string
  repo?: string
  /** Outros jobs da mesma execução. */
  others?: { name: string; conclusion: string }[]
  /** Tentativas anteriores com sucesso. */
  retries?: number[]
}
export const runs: FakeRun[] = []

const time = (at: number) => new Date(at).toISOString()
function actions(path: string): unknown {
  const jobs = /\/actions\/runs\/(\d+)\/jobs/.exec(path)
  if (jobs) {
    const run = runs.find(({ id }) => id === Number(jobs[1]))!
    const deploy = (at: number | null, conclusion: string | null) => ({ name: 'Deploy production', conclusion, completed_at: at && time(at) })
    return { jobs: [deploy(run.at, run.at ? (run.conclusion ?? 'success') : null), ...(run.retries ?? []).map((at) => deploy(at, 'success')), ...(run.others ?? []).map((job) => ({ ...job, completed_at: run.at && time(run.at + MINUTE) }))] }
  }
  const head = /head_sha=(\w+)/.exec(path)?.[1]
  return { workflow_runs: runs.filter(({ sha }) => !head || sha === head).map(({ id, sha, at, event = 'push', branch = 'main', repo = REPO }) => ({ id, head_sha: sha, head_branch: branch, event, head_repository: { full_name: repo }, updated_at: time((at ?? Date.now()) + 2 * MINUTE) })) }
}

/** Projeto com o deploy lido do GitHub Actions desde `since`. */
export function resetProduction(since: number): void {
  for (const model of Object.values(store)) model.docs.length = 0
  runs.length = 0
  github.actions = actions
  Object.assign(db.projects.docs.find(({ _id }) => _id === PROJECT)!, { repository: REPO, environmentId: null, archivedAt: null, deploy: { workflow: 'ci-cd.yml', job: 'Deploy production', branch: 'main', since: new Date(since), baselineAt: new Date(since) } })
}

/** Versão já conhecida, no ar desde cada instante. */
export function addRelease(commit: string, starts: number[], project = PROJECT): void {
  db.releases.docs.push({ _id: `${project}|production|${commit.slice(0, 12)}`, project, environment: 'production', releaseId: commit.slice(0, 12), version: null, commit, starts: starts.map((at) => new Date(at)), source: 'github', expiresAt: new Date(8.64e15) })
}

// Lotes montados errados de propósito: o tipo do contrato não os aceitaria.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = Record<string, any>
let serial = 0
/** Lote novo do exemplo compartilhado, com a janela de um minuto a partir de `from`. */
export function batchAt(from: number, change?: (copy: Json) => void): Json {
  const copy = structuredClone(valid) as Json
  serial += 1
  copy.batch = `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`
  copy.sequence = serial
  copy.window = { from: time(from), to: time(from + MINUTE) }
  change?.(copy)
  return copy
}

/** Medição de tempo da etapa de luz, com todas as amostras na segunda faixa. */
export const duration = (engine: string, count: number, change: Json = {}): Json => ({
  operation: 'campaigns.table.compose.light',
  metric: 'duration',
  kind: 'distribution',
  unit: 'ms',
  dimensions: { engine, gesture: 'pan', complexity: 'high' },
  count,
  sum: count * 7,
  min: 5,
  max: 8,
  limits: [4, 8, 16],
  buckets: [0, count, 0, 0],
  ...change,
})
