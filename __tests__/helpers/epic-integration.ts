import { vi } from 'vitest'
import type { FakeRefs } from './fake-refs'
import type { IEpic, IEpicIntegration } from '@/lib/db/models/Epic'
import type { MemoryModel } from './memory-model'

/** Cenário das branches de integração (OPE-289): projetos, centrais, épicos e tarefas em memória. */

export interface IntegrationMocks {
  refs: FakeRefs
  models: Record<string, MemoryModel>
  pending: Promise<unknown>[]
}

export function integrationScene(mocks: IntegrationMocks, epicModel: unknown) {
  const epics = epicModel as MemoryModel
  let order = 0
  return {
    /** Roda o que ficou para depois da resposta (e o que isso agendar). */
    settle: async () => {
      while (mocks.pending.length) await Promise.all(mocks.pending.splice(0))
    },
    project: async (name: string, repo: string, git: Record<string, string> = {}) => {
      const doc = await mocks.models.project!.create({ name, repo, sigla: name.toUpperCase(), closedColumnKey: 'done', entryColumnKey: 'todo' })
      const id = String((doc as unknown as { _id: string })._id)
      await mocks.models.central!.create({ projectId: id, projectName: name, config: { git } })
      mocks.refs.set(repo, 'main', [`${name}-m1`, `${name}-m2`])
      return id
    },
    task: async (code: string, projectId: string, fields: Record<string, unknown> = {}) => {
      const doc = await mocks.models.task!.create({ code, title: `Tarefa ${code}`, projectId, columnId: 'todo', kind: 'task', epicId: null, epicOrder: ++order, archived: false, taskType: 'feature', description: null, ...fields })
      return String((doc as unknown as { _id: string })._id)
    },
    epic: async (code: string, projectId: string) => {
      const doc = await mocks.models.task!.create({ code, title: 'Branches de épicos', projectId, columnId: `col-${code}`, kind: 'epic', epicId: null, epicOrder: 0, archived: false, taskType: 'feature', description: null })
      const id = String((doc as unknown as { _id: string })._id)
      await epics.create({ taskId: id, color: 'info', icon: 'target', columnKey: `col-${code}`, columnName: code, status: 'active', concludedAt: null })
      return id
    },
    epicDoc: (id: string) => epics.docs.find((doc) => doc.taskId === id)! as unknown as IEpic,
  }
}

/** A trava dos vínculos com o `_id` único do Mongo, que a coleção em memória não garante: sem isto, duas telas a pegariam juntas. */
export function uniqueLock(lockModel: unknown): void {
  const lock = lockModel as MemoryModel
  const create = lock.create
  lock.create = async (doc) => {
    if (lock.docs.some((item) => item._id === doc._id)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 })
    return create(doc)
  }
}

export const mergeOf = (repo: string, number: number, baseRef: string, sha: string) => ({ url: `https://github.com/${repo}/pull/${number}`, number, mergedAt: new Date(), mergeCommitSha: sha, baseRef })

export const integrationOf = (projectId: string, repo: string, branch: string, fields: Partial<IEpicIntegration> = {}): IEpicIntegration => ({ id: `int-${branch}`, projectId, repo, branch, finalBranch: 'main', origin: 'existing', createdFrom: null, state: 'active', by: 'local', at: new Date('2026-11-01T10:00:00Z'), retiredAt: null, ...fields })

export const auditActions = { CRIAR: 'CRIAR', ATUALIZAR: 'ATUALIZAR', MOVER: 'MOVER', EXCLUIR: 'EXCLUIR' }

export const quietLogger = () => {
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
  return { logger, loggerFor: () => logger }
}
