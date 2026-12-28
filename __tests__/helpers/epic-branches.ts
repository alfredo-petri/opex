import { createHash } from 'node:crypto'
import type { MemoryModel } from './memory-model'

/** Cenário da sincronização e do ambiente de teste do épico (OPE-290). */

/** Commit com cara de SHA: os comandos do servidor recusam outro formato. */
export const sha = (name: string) => createHash('sha1').update(name).digest('hex')

/** Padrões do schema e índices únicos (`openKey` e `port`), que a coleção em memória não aplica. */
export function withBranchDefaults(syncModel: unknown, environmentModel: unknown): void {
  const [syncs, environments] = [syncModel, environmentModel] as MemoryModel[]
  const [createSync, createEnvironment] = [syncs!.create, environments!.create]
  syncs!.create = async (doc) => {
    if (syncs!.docs.some((item) => item.openKey && item.openKey === doc.openKey)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return createSync({ pull: null, conflicts: null, resultSha: null, message: null, holder: null, endedAt: null, ...doc })
  }
  const updateEnvironment = environments!.updateOne
  environments!.updateOne = async (filter, update, options) => {
    const port = (update.$set as { port?: number | null } | undefined)?.port
    if (typeof port === 'number' && environments!.docs.some((item) => item.port === port && String(item._id) !== String(filter._id))) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return updateEnvironment(filter, update, options)
  }
  environments!.create = async (doc) =>
    createEnvironment({
      status: 'idle', attempt: null, target: null, published: null, offline: false, method: 'local', port: null, previewHost: null, composeProject: null, composeFile: '', worktreePath: null, candidatePath: null, retiredPaths: [], destination: null,
      directory: null, helperBranch: null, variables: [], variablesRevision: null, databaseKeys: [], noDatabase: false, noProduction: false, latestSha: null, latestAt: null, warnings: [], message: null,
      holder: null, leaseUntil: null, buildSent: false, removeVolumes: false, ...doc,
    })
}

/** `operação:resultado → vezes` das operações com o prefixo. */
export function operationsOf({ rollups }: { rollups: unknown }, prefix: string): Record<string, number> {
  const result: Record<string, number> = {}
  for (const item of rollups as { name?: string; operation?: string; outcome: string; count: number }[]) {
    const name = String(item.name ?? item.operation)
    if (!name.startsWith(prefix)) continue
    const key = `${name.slice(prefix.length)}:${item.outcome}`
    result[key] = (result[key] ?? 0) + item.count
  }
  return result
}
