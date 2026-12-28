import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FakeGithub } from '../../helpers/fake-github'
import type { FakeRefs } from '../../helpers/fake-refs'
import type { MemoryModel } from '../../helpers/memory-model'

/** Ferramentas de épicos e dependências dos agentes sobre os serviços reais, com o GitHub simulado. */

const mocks = vi.hoisted(() => ({
  github: null as unknown as FakeGithub,
  refs: null as unknown as FakeRefs,
  models: {} as Record<string, MemoryModel>,
  pending: [] as Promise<unknown>[],
  audit: vi.fn(),
  publish: vi.fn(),
  queue: vi.fn(),
}))

vi.unmock('@/features/epics/server/gate')
vi.unmock('@/features/epics/server/deliveries')
vi.mock('@/lib/db/models/Opex', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  const actions = memoryModel()
  return {
    OpexSession: (mocks.models.session = memoryModel()), OpexMessage: memoryModel(),
    OpexPendingAction: { ...actions, findByIdAndUpdate: (id: string, update: Record<string, unknown>) => actions.findOneAndUpdate({ _id: id }, update) },
  }
})
vi.mock('@/features/opex-agent/server/sessions', () => ({ opexDb: vi.fn(), loadSession: vi.fn(), publishSessionUpdated: vi.fn() }))
vi.mock('@/features/opex-agent/server/runner', () => ({ queueFollowUp: vi.fn() }))
vi.mock('@/features/maddox-agent/server/settings', () => ({
  loadMaddoxSettings: async () => ({ settings: { enabled: true, disabledTools: [] } }),
  maddoxToolMetas: async () => [{ name: 'configure_epic_branch', group: 'epics', risk: 'destructive' }],
}))
vi.unmock('@/features/epics/server/model-overrides')
vi.mock('ai', () => ({ dynamicTool: (def: unknown) => def }))
vi.mock('@/features/agentic/server/centrals', () => ({ listCentrals: async () => [] }))
vi.mock('@/lib/db', () => ({ dbConnect: vi.fn(), recordAudit: mocks.audit, AcaoAuditoria: { CRIAR: 'CRIAR', ATUALIZAR: 'ATUALIZAR', MOVER: 'MOVER', EXCLUIR: 'EXCLUIR' } }))
vi.mock('@/lib/logger', () => {
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() }
  return { logger, loggerFor: () => logger }
})
vi.mock('@/lib/pusher/channels', () => ({ appChannel: () => 'private-app', publishAppEvent: mocks.publish, publishToChannels: vi.fn() }))
vi.mock('@/lib/after-response', () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task()) }))
vi.mock('@/features/observability/server/registry', () => ({ observedProjectOf: async () => null }))
vi.mock('@/lib/integrations/runtime', () => ({ getIntegrationConfig: async () => ({}) }))
vi.mock('@/lib/integrations/server', () => ({ integrationDebug: vi.fn() }))
vi.mock('@/features/agentic/server/queue', () => ({ notifyTasksColumnChanged: mocks.queue, listCentralQueue: async () => [] }))
vi.mock('@/features/agentic/server/settings', async () => {
  const { DEFAULT_AGENTIC_SETTINGS } = await import('@/features/agentic/schemas')
  return { loadAgenticSettings: async () => ({ settings: { ...DEFAULT_AGENTIC_SETTINGS, columns: { queue: 'todo', onStart: 'doing', onPr: null, onDone: 'done' } } }), assertAgentConfigs: vi.fn(async () => undefined) }
})
vi.mock('@/features/ai/server/settings', async (original) => ({ ...(await original<object>()), loadTaskRefinementSettings: async () => ({ settings: { agent: 'plan', model: 'refiner/model', variant: null } }) }))
vi.mock('@/features/opex-agent/server/watch-events', () => ({ watchTaskMoved: async () => {}, watchTaskArchived: async () => {}, watchTargetDeleted: async () => {} }))
vi.mock('@/features/github/server/events', () => ({ publishGithubUpdated: vi.fn() }))
vi.mock('@/features/github/server/mappings', () => ({ getMapping: async () => ({ typeLabels: {}, priorityLabels: {} }) }))
vi.mock('@/features/github/logic', async (original) => ({ ...(await original<object>()), reverseLabels: () => [], issueTaskType: () => null, mapTaskType: () => ({ value: null }), mapPriority: () => ({ value: 'medium' }) }))
vi.mock('@/features/github/client', async () => {
  mocks.refs = (await import('../../helpers/fake-refs')).fakeRefs()
  mocks.github = mocks.refs.github
  return mocks.refs.clientMock()
})
vi.mock('@/lib/db/models/DevTask', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.task = memoryModel()
  return { DevTask: mocks.models.task, TaskComment: memoryModel() }
})
vi.mock('@/lib/db/models/Project', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.project = memoryModel()
  return { Project: mocks.models.project }
})
vi.mock('@/lib/db/models/TaskBoard', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.column = memoryModel()
  mocks.models.layout = memoryModel()
  return { TaskBoardColumn: mocks.models.column, TaskBoardLayout: mocks.models.layout }
})
vi.mock('@/lib/db/models/Github', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.link = memoryModel()
  return { GithubIssueLink: mocks.models.link, GithubMapping: memoryModel() }
})
vi.mock('@/lib/db/models/Agentic', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  mocks.models.central = memoryModel()
  mocks.models.workbench = memoryModel()
  return { AgenticCentral: mocks.models.central, AgenticWorkbench: mocks.models.workbench, AgenticEvent: memoryModel() }
})
vi.mock('@/lib/db/models/TaskAttachment', async () => ({ TaskAttachment: (await import('../../helpers/memory-model')).memoryModel() }))
vi.mock('@/lib/db/models/TimeLog', async () => ({ TimeLog: (await import('../../helpers/memory-model')).memoryModel() }))
vi.mock('@/lib/db/models/AuditLog', async () => ({ AuditLog: (await import('../../helpers/memory-model')).memoryModel() }))
vi.mock('@/lib/db/models/Plugin', async () => ({ Plugin: (await import('../../helpers/memory-model')).memoryModel() }))
vi.mock('@/lib/db/models/Orcamento', async () => {
  const { memoryModel } = await import('../../helpers/memory-model')
  return { OrcamentoClient: memoryModel(), OrcamentoDraft: memoryModel() }
})

import { Epic, EpicLock, EpicOperation, TaskDelivery, TaskDependency, TaskRelationSync } from '@/lib/db/models/Epic'
import { needsConfirmation } from '@/features/opex-agent/server/tools/registry'
import { epicTools } from '@/features/opex-agent/server/tools/epics'
import { issueTools } from '@/features/opex-agent/server/tools/issues'
import { taskTools } from '@/features/opex-agent/server/tools/tasks'

const epicModels = [Epic, EpicLock, EpicOperation, TaskDelivery, TaskDependency, TaskRelationSync] as unknown as MemoryModel[]
const REPO = 'o/app'
let projectId = ''

const settle = async () => {
  while (mocks.pending.length) await Promise.all(mocks.pending.splice(0))
}
const tasks = () => mocks.models.task!.docs
const byCode = (code: string) => tasks().find((doc) => doc.code === code)!

const seedTask = async (code: string, fields: Record<string, unknown> = {}, issue: { number?: number; title?: string; body?: string; state?: 'OPEN' | 'CLOSED' } | null = {}) => {
  const number = issue?.number ?? Number(code.split('-')[1])
  const doc = await mocks.models.task!.create({ code, title: `Tarefa ${code}`, projectId, columnId: 'backlog', order: number, kind: 'task', epicId: null, epicOrder: 0, archived: false, priority: 'medium', taskType: 'feature', description: null, comments: [], ...fields })
  const id = String((doc as unknown as { _id: string })._id)
  if (issue) {
    mocks.github.addIssue(REPO, number, { title: String(fields.title ?? `Tarefa ${code}`), body: String(fields.description ?? ''), state: issue.state ?? 'OPEN' })
    await mocks.models.link!.create({ repo: REPO, number, url: `https://github.com/${REPO}/issues/${number}`, taskId: id, taskCode: code, issueState: issue.state === 'CLOSED' ? 'closed' : 'open', issueStateReason: null })
  }
  return id
}

type Result = Record<string, unknown>
const run = async (name: string, input: unknown): Promise<Result> => {
  const tool = [...epicTools, ...issueTools, ...taskTools].find((item) => item.name === name)!
  const result = (await tool.execute(tool.input.parse(input) as never, { sessionId: 's1', actorId: 'local' })) as Result
  await settle()
  return result
}

/** Épico APP-1 com APP-2 e APP-3 (que depende da APP-2). */
const seedEpic = async () => {
  for (const code of ['APP-2', 'APP-3']) await seedTask(code)
  const created = await run('create_epic', { title: 'Épico · Campanhas', projectId, children: [{ ref: 'APP-2' }, { ref: 'APP-3', dependsOn: ['APP-2'] }] })
  return String(created.epic)
}

beforeEach(async () => {
  vi.clearAllMocks()
  mocks.pending.length = 0
  for (const item of [...Object.values(mocks.models), ...epicModels]) item.docs.length = 0
  mocks.refs.reset()
  const project = await mocks.models.project!.create({ name: 'app', repo: REPO, sigla: 'APP', closedColumnKey: 'done', entryColumnKey: 'todo', enabled: true, taskSeq: 100 })
  projectId = String((project as unknown as { _id: string })._id)
  await mocks.models.central!.create({ projectId, config: { enabled: true, columns: { inheritQueue: true, inheritMovement: true, queue: null, onStart: null, onPr: null, onDone: null } } })
  for (const key of ['backlog', 'todo', 'doing', 'done']) await mocks.models.column!.create({ key, name: key, color: '#808080', icon: 'inbox', description: null, wipLimit: null })
})

describe('criação e leitura', () => {
  it('cria com entregas novas e existentes, ligadas por key e por código, na ordem dada', async () => {
    await seedTask('APP-2')
    const created = await run('create_epic', {
      title: 'Épico · Campanhas',
      projectId,
      children: [{ key: 'tela', title: 'Tela', dependsOn: ['api', 'APP-2'] }, { key: 'api', title: 'API' }, { ref: 'o/app#2' }],
    })
    expect(created).toMatchObject({ status: 'done' })
    const epic = await run('get_epic', { epic: created.epic })
    const children = epic.children as { title: string; blocked: boolean; blockedBy?: { label: string }[] }[]
    expect(epic).toMatchObject({ columnName: 'Campanhas', progress: { total: 3, concluded: 0 } })
    expect(children.map((child) => [child.title, child.blocked])).toEqual([['Tela', true], ['API', false], ['Tarefa APP-2', false]])
    expect(children[0]!.blockedBy).toHaveLength(2)
    expect((await run('list_epics', {})).epics).toMatchObject([{ code: created.epic }])
  })

  it('disponíveis: sem a central do projeto, diz o que falta em vez de omitir a tarefa', async () => {
    mocks.models.central!.docs.length = 0
    const epic = await seedEpic()
    expect(await run('list_epic_available_tasks', { epic })).toEqual({ tasks: [], withoutCentral: [{ code: 'APP-2', reason: 'O projeto não tem central de desenvolvimento' }] })
  })

  it('disponíveis: só as filhas sem pré-requisito pendente, com o merge comprovado liberando a próxima', async () => {
    const epic = await seedEpic()
    const available = async () => ((await run('list_epic_available_tasks', { epic })).tasks as { code: string }[]).map((task) => task.code)
    expect(await available()).toEqual(['APP-2'])
    expect(((await run('list_epic_available_tasks', {})).tasks as { code: string }[]).map((task) => task.code)).toEqual(['APP-2'])
    // Concluir a tarefa sem PR mergeado não libera.
    byCode('APP-2').columnId = 'done'
    expect(await available()).toEqual([])
    mocks.github.addPr(REPO, { number: 50, closes: [2] })
    await run('sync_epic', { epic })
    expect(await available()).toEqual(['APP-3'])
  })

  it('operação que parou no meio continua com a operationKey', async () => {
    mocks.github.failWhen((path) => path === `/repos/${REPO}/issues`)
    const failed = await run('create_epic', { title: 'Campanhas', projectId, children: [{ title: 'Primeira' }] })
    expect(failed).toMatchObject({ status: 'failed', next: expect.stringContaining('resume_epic_operation') })
    mocks.github.failWhen(null)
    expect(await run('resume_epic_operation', { operationKey: failed.operationKey })).toMatchObject({ status: 'done' })
    expect(tasks()).toHaveLength(2)
  })
})

describe('branch de integração', () => {
  it('get_epic traz a rota herdada e o projectId que as ferramentas pedem', async () => {
    const epic = await seedEpic()
    expect((await run('get_epic', { epic })).branches).toMatchObject([{ projectId, repo: REPO, mode: 'Herdar da central', suggestion: expect.stringMatching(/^epic\//) }])
  })

  it('get_epic_promotion só lê: nenhuma ferramenta abre, aprova ou faz o merge final', async () => {
    const epic = await seedEpic()
    expect(await run('get_epic_promotion', { epic })).toMatchObject({ readyToConclude: false, repos: [] })
    expect(epicTools.filter((tool) => tool.name.includes('promotion')).map(({ name, risk }) => [name, risk])).toEqual([['get_epic_promotion', 'read']])
  })

  it('configurar pede confirmação e recusa projeto de fora do épico', async () => {
    const epic = await seedEpic()
    expect(epicTools.find((tool) => tool.name === 'configure_epic_branch')!.risk).toBe('destructive')
    await expect(run('configure_epic_branch', { epic, projectId: 'f'.repeat(24), mode: 'inherit', preview: 'x' })).rejects.toThrow('não faz parte do épico')
  })

  const tool = () => epicTools.find((item) => item.name === 'configure_epic_branch')!
  const saved = () => (Epic as unknown as MemoryModel).docs[0]!.integrations as { state: string; branch: string }[] | undefined

  it('Maddox: o MCP só configura a branch protegida após a decisão única no card da prévia', async () => {
    const { callMaddoxTool } = await import('@/features/maddox-agent/server/mcp-server')
    const { OPENCODE_SESSION_META } = await import('@/features/maddox-agent/mcp-protocol')
    const { beginTurn, liveMessageOf, endTurn } = await import('@/features/opex-agent/server/hub')
    const { decideAction } = await import('@/features/opex-agent/server/confirmations')
    const session = await mocks.models.session!.create({ agent: 'maddox', opencodeSessionId: 'ses_m', clientId: null, userId: 'local' })
    const id = String(session._id)
    const controller = new AbortController()
    const messageId = 'a'.repeat(24)
    beginTurn(id, messageId, controller)
    try {
      mocks.refs.set(REPO, 'main', ['app-m1'])
      mocks.refs.set(REPO, 'epic/x', ['app-m1', 'x1'])
      mocks.refs.protect(REPO, 'epic/x')
      const choice = { epic: await seedEpic(), projectId, mode: 'existing', branch: 'epic/x' }
      const { token } = await run('preview_epic_branch', choice)
      const result = await callMaddoxTool('owner', 'configure_epic_branch', { ...choice, preview: token, confirmed: true }, { [OPENCODE_SESSION_META]: 'ses_m' })
      expect(result.content[0]).toMatchObject({ type: 'text', text: expect.stringContaining('confirmation_required') })
      expect(saved() ?? []).toEqual([])
      const card = liveMessageOf(id)!.parts.find((part) => part.type === 'tool')
      expect(card?.confirmation?.summary).toContain('protegida')
      const decide = () => decideAction(card!.confirmation!.actionId, 'confirm', 'local', { kind: 'owner', agent: 'maddox' })
      expect(await decide()).toMatchObject({ status: 'confirmed' })
      expect(saved()).toMatchObject([{ state: 'active', branch: 'epic/x' }])
      await expect(decide()).rejects.toMatchObject({ code: 'OPEX_ACTION_DECIDED' })
    } finally {
      endTurn(id, controller, { type: 'turn-end', messageId, status: 'complete', error: null })
    }
  })

  it('o card traz repositório, rota e avisos do servidor, e só a confirmação do dono os aceita', async () => {
    mocks.refs.set(REPO, 'main', ['app-m1'])
    mocks.refs.set(REPO, 'epic/x', ['app-m1', 'x1'])
    mocks.refs.protect(REPO, 'epic/x')
    const choice = { epic: await seedEpic(), projectId, mode: 'existing', branch: 'epic/x' }
    const { token } = await run('preview_epic_branch', choice)
    const input = tool().input.parse({ ...choice, preview: token }) as never
    const summary = await tool().describeConfirmation!(input)
    for (const text of [`em ${REPO}`, 'Hoje:', 'epic/x → PR para epic/x → final: main', 'Ao confirmar, você aceita:', 'protegida']) expect(summary).toContain(text)
    // Confirmação desligada na ferramenta: ninguém leu o aviso.
    await expect(run('configure_epic_branch', input)).rejects.toThrow('Só o dono aceita')
    expect(saved() ?? []).toEqual([])
    await tool().execute(input, { sessionId: 's1', actorId: 'local', confirmed: true } as never)
    expect(saved()).toMatchObject([{ state: 'active', branch: 'epic/x' }])
  })

  it('o que muda entre o card e a confirmação cancela a gravação', async () => {
    mocks.refs.set(REPO, 'main', ['app-m1'])
    const choice = { epic: await seedEpic(), projectId, mode: 'create', branch: 'epic/x' }
    const { token } = await run('preview_epic_branch', choice)
    const input = tool().input.parse({ ...choice, preview: token }) as never
    await tool().describeConfirmation!(input)
    mocks.refs.set(REPO, 'develop', ['app-m1'])
    mocks.models.central!.docs[0]!.config = { git: { baseBranch: 'develop', prTargetBranch: 'develop' } }
    await expect(tool().execute(input, { sessionId: 's1', actorId: 'local', confirmed: true } as never)).rejects.toThrow('preview_epic_branch')
    expect(saved() ?? []).toEqual([])
    expect(mocks.refs.has(REPO, 'epic/x')).toBe(false)
  })

  it('sem o token da prévia, ou com um que não vale mais, nada é gravado', async () => {
    const epic = await seedEpic()
    mocks.refs.set(REPO, 'main', ['app-m1'])
    await expect(run('configure_epic_branch', { epic, projectId, mode: 'inherit' })).rejects.toThrow()
    await expect(run('configure_epic_branch', { epic, projectId, mode: 'inherit', preview: 'inventado' })).rejects.toThrow('preview_epic_branch')
  })

  it('o modelo não tem como aceitar avisos nem pular a prévia pela entrada', () => {
    const shape = epicTools.find((tool) => tool.name === 'configure_epic_branch')!.input as unknown as { shape: Record<string, unknown> }
    expect(Object.keys(shape.shape).sort()).toEqual(['branch', 'epic', 'mode', 'preview', 'projectId'])
  })
})

describe('vínculos e dependências', () => {
  it('vincular recusa a tarefa de outro épico; transferir leva', async () => {
    const first = await seedEpic()
    const second = String((await run('create_epic', { title: 'Outro', projectId })).epic)
    await expect(run('link_epic_tasks', { epic: second, tasks: ['APP-2'] })).rejects.toMatchObject({ code: 'EPIC_CHILD_OTHER_EPIC' })
    expect(await run('transfer_epic_tasks', { epic: second, tasks: ['APP-2'] })).toMatchObject({ transferred: ['APP-2'], progress: { total: 1 } })
    expect(await run('unlink_epic_tasks', { epic: first, tasks: ['APP-3', 'APP-2'] })).toMatchObject({ unlinked: ['APP-3'], notInEpic: ['APP-2'] })
  })

  it('update_task vincula a avulsa, mas não troca nem tira do épico', async () => {
    const epic = await seedEpic()
    await seedTask('APP-4')
    await run('update_task', { task: 'APP-4', epic, blockedBy: ['APP-3'] })
    expect(byCode('APP-4').epicId).toBe(byCode('APP-2').epicId)
    expect(await run('get_task', { task: 'APP-4' })).toMatchObject({ dependencies: { enforced: true, blocked: true, blockedBy: [{ label: 'APP-3', satisfied: false }] } })
    await expect(run('update_task', { task: 'APP-4', epic: null })).rejects.toThrow('unlink_epic_tasks')
  })

  it('grava a lista completa e recusa ciclo', async () => {
    await seedEpic()
    await expect(run('set_task_dependencies', { task: 'APP-2', blockedBy: ['APP-3'] })).rejects.toMatchObject({ code: 'DEPENDENCY_INVALID' })
    expect(await run('set_task_dependencies', { task: 'APP-3', blockedBy: [] })).toMatchObject({ blocked: false, blockers: [] })
    expect(mocks.github.blockersOf(`${REPO}#3`)).toEqual([])
  })

  it('ferramentas de issues gravam no Opex quando a issue tem tarefa', async () => {
    const epic = await seedEpic()
    await seedTask('APP-4')
    expect(await run('add_issue_dependency', { repo: REPO, number: 4, blockedBy: 2 })).toMatchObject({ savedInOpex: true, githubSync: 'synced' })
    expect(mocks.github.blockersOf(`${REPO}#4`)).toEqual([`${REPO}#2`])
    const root = Number(String(mocks.github.parentOf(`${REPO}#2`)).split('#')[1])
    expect(await run('add_sub_issue', { repo: REPO, parent: root, subIssue: 4 })).toMatchObject({ savedInOpex: true })
    expect(await run('get_epic', { epic })).toMatchObject({ progress: { total: 3 }, divergences: [] })
    // O ciclo que o GitHub aceitaria é recusado pelas regras do Opex.
    await expect(run('add_issue_dependency', { repo: REPO, number: 2, blockedBy: 4 })).rejects.toMatchObject({ code: 'DEPENDENCY_INVALID' })
    await run('remove_issue_dependency', { repo: REPO, number: 4, blockedBy: 2 })
    await run('remove_sub_issue', { repo: REPO, parent: root, subIssue: 4 })
    expect([mocks.github.blockersOf(`${REPO}#4`), mocks.github.parentOf(`${REPO}#4`), byCode('APP-4').epicId]).toEqual([[], null, null])
  })
})

describe('modelos por etapa (OPE-292)', () => {
  it('define, consulta e volta a herdar com model null', async () => {
    const epic = await seedEpic()
    const planning = (result: Result) => (result.roles as { role: string }[]).find((item) => item.role === 'planning')
    expect(await run('set_epic_model', { epic, role: 'planning', model: 'openai/gpt-5', variant: 'high' })).toMatchObject({ role: 'planning', definedInEpic: true, model: 'openai/gpt-5', variant: 'high' })
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ depois: expect.objectContaining({ modelo: 'openai/gpt-5 (high)', origem: 'agente' }) }))
    expect(planning(await run('get_epic_models', { epic }))).toMatchObject({ definedInEpic: true })
    expect(await run('set_epic_model', { epic, role: 'planning', model: null, variant: null })).toMatchObject({ role: 'planning', definedInEpic: false })
    expect(planning(await run('get_epic_models', { epic }))).toMatchObject({ definedInEpic: false, inherited: { source: 'global' } })
  })

  it('o Guia da entrega não é etapa do épico', async () => {
    const epic = await seedEpic()
    await expect(run('set_epic_model', { epic, role: 'guide', model: 'openai/gpt-5', variant: null })).rejects.toThrow()
  })
})

describe('conversão', () => {
  const seedRoot = async () => {
    await seedTask('APP-10', { title: 'Épico · Preparação', description: ['| Etapa | Opex | Depende de |', '|---|---|---|', '| P01 | [APP-11](https://github.com/o/app/issues/11) | — |', '| P02 | [APP-12](https://github.com/o/app/issues/12) | P01 |'].join('\n') })
    for (const code of ['APP-11', 'APP-12', 'APP-13']) await seedTask(code)
  }

  it('a prévia só lê e a conversão usa as sugestões', async () => {
    await seedRoot()
    const preview = await run('preview_epic_conversion', { task: 'APP-10' })
    expect(preview).toMatchObject({ problems: [], willBeBlocked: [{ task: 'APP-12' }] })
    expect(byCode('APP-10').kind).toBe('task')
    expect(await run('convert_to_epic', { task: 'APP-10' })).toMatchObject({ status: 'done', epic: 'APP-10' })
    expect(await run('list_epic_available_tasks', { epic: 'APP-10' })).toMatchObject({ tasks: [{ code: 'APP-11' }] })
  })

  it('aceita a lista de filhas e os bloqueios escolhidos', async () => {
    await seedRoot()
    await run('convert_to_epic', { task: 'APP-10', tasks: ['APP-12', 'APP-13'], dependencies: [{ task: 'APP-13', blockedBy: ['o/app#12'] }] })
    const { children } = (await run('get_epic', { epic: 'APP-10' })) as { children: { code: string; blockedBy?: { label: string }[] }[] }
    expect(children.map((child) => [child.code, child.blockedBy?.map((item) => item.label)])).toEqual([['APP-12', ['APP-11']], ['APP-13', ['APP-12']]])
  })

  it('tarefa de outro épico exige transfer', async () => {
    await seedRoot()
    await run('create_epic', { title: 'Outro', projectId, children: [{ ref: 'APP-12' }] })
    await expect(run('convert_to_epic', { task: 'APP-10' , tasks: ['APP-12'] })).rejects.toThrow('transfer=true')
    expect(byCode('APP-10').kind).toBe('task')
  })
})

it('o que muda a estrutura do épico pede confirmação, e a exceção manual não existe para os agentes', () => {
  expect(epicTools.filter((tool) => needsConfirmation(tool)).map((tool) => tool.name).sort()).toEqual(['archive_epic', 'conclude_epic', 'configure_epic_branch', 'convert_to_epic', 'publish_epic_environment', 'reopen_epic', 'resume_epic_execution', 'start_epic_execution', 'start_epic_tasks', 'stop_epic_environment', 'sync_epic_branch', 'transfer_epic_tasks', 'unlink_epic_tasks'])
  expect(epicTools.some((tool) => /exception|excecao/.test(tool.name))).toBe(false)
})
