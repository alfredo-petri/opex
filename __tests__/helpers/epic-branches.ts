import { createHash } from 'node:crypto'
import type { MemoryModel } from './memory-model'

/** Cenário da sincronização e do ambiente de teste do épico (OPE-290). */

/** Commit com cara de SHA: os comandos do servidor recusam outro formato. */
export const sha = (name: string) => createHash('sha1').update(name).digest('hex')

/** Padrões do schema e índice único de `openKey`, que a coleção em memória não aplica. */
export function withBranchDefaults(syncModel: unknown, environmentModel: unknown): void {
  const [syncs, environments] = [syncModel, environmentModel] as MemoryModel[]
  const [createSync, createEnvironment] = [syncs!.create, environments!.create]
  syncs!.create = async (doc) => {
    if (syncs!.docs.some((item) => item.openKey && item.openKey === doc.openKey)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return createSync({ pull: null, conflicts: null, resultSha: null, message: null, endedAt: null, ...doc })
  }
  environments!.create = async (doc) =>
    createEnvironment({
      status: 'idle', attempt: null, target: null, published: null, offline: false, method: 'local', port: null, previewHost: null, composeProject: null, composeFile: '', worktreePath: null,
      directory: null, helperBranch: null, variables: [], variablesRevision: null, databaseKeys: [], noDatabase: false, noProduction: false, latestSha: null, latestAt: null, warnings: [], message: null,
      holder: null, leaseUntil: null, buildSent: false, removeVolumes: false, ...doc,
    })
}
