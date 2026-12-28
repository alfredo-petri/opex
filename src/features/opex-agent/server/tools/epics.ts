import { z } from "zod"
import { workbenchModelSchema } from "@/features/agentic/schemas"
import { TASK_AGENTIC_FLOWS, TASK_PRIORITIES, TASK_TYPES } from "@/features/tasks/constants"
import { COLUMN_ICON_KEYS } from "@/features/tasks/board"
import { listTasks } from "@/features/tasks/server/service"
import { EPIC_MAX_CHILDREN, TASK_MAX_BLOCKERS } from "@/features/epics/constants"
import { blockedAfterConversion, blockerNode, candidateKey, candidateNode, conversionPlan, CONVERSION_ORIGIN_LABELS, suggestColumnName } from "@/features/epics/conversion"
import { ATTENTION_LABELS, attentionItems } from "@/features/epics/execution/attention"
import { EPIC_EXECUTION_MODES, HOLD_REASONS, MAX_PARALLEL_MAX, MAX_PARALLEL_MIN, PAUSE_REASON_MAX } from "@/features/epics/execution/constants"
import { CENTRAL_PROBLEMS, INELIGIBLE_LABELS } from "@/features/epics/execution/eligibility"
import { updateEpicExecutionSchema } from "@/features/epics/execution/schemas"
import type { EpicExecutionDto } from "@/features/epics/execution/types"
import { routeText } from "@/features/agentic/git-route"
import { INTEGRATION_MODE_LABELS, INTEGRATION_MODES, type IntegrationMode } from "@/features/epics/integration/constants"
import { integrationChoiceSchema } from "@/features/epics/integration/schemas"
import type { EpicIntegrationsDto, IntegrationPreviewDto } from "@/features/epics/integration/types"
import { issueRefKey, parseBlockerKey, parseIssueRef, taskKey } from "@/features/epics/keys"
import { convertEpicSchema, createEpicSchema, updateEpicSchema, type EpicChildInput, type EpicDependencyInput } from "@/features/epics/schemas"
import { linkChildren, unlinkChildren } from "@/features/epics/server/children"
import { previewConversion } from "@/features/epics/server/conversion-preview"
import { getTaskDependencies, taskIdsByIssue } from "@/features/epics/server/dependencies"
import { configureEpicExecution, pauseEpicExecution, resumeEpicExecution, startEpicExecution, startEpicTasks } from "@/features/epics/server/execution/commands"
import { getEpicExecution } from "@/features/epics/server/execution/view"
import { getEpicGraph } from "@/features/epics/server/graph-view"
import { importEpicIssues } from "@/features/epics/server/import"
import { checkEpicIntegration, configureIntegration, getEpicIntegrations, previewIntegration } from "@/features/epics/server/integration/service"
import { getEpicPromotions } from "@/features/epics/server/promotion/view"
import { PROMOTION_STAGE_LABELS } from "@/features/epics/promotion/constants"
import type { EpicPromotionsDto } from "@/features/epics/promotion/types"
import { getEpicModels, setEpicModel } from "@/features/epics/server/models"
import { resumeOperation, startOperation } from "@/features/epics/server/operations"
import { archiveEpic, concludeEpic, getEpic, listEpics, reopenEpic, updateEpic } from "@/features/epics/server/service"
import { syncEpic } from "@/features/epics/server/sync"
import { applyTaskLinks } from "@/features/epics/server/task-links"
import type { ConversionPreviewDto, EpicChildDto, EpicDetailDto, EpicModelsDto, EpicOperationDto, EpicSummaryDto, TaskDependenciesDto } from "@/features/epics/types"
import { randomId } from "@/lib/random-id"
import { defineTool, OpexToolError } from "./define"
import { epicBranchConfirmedTools, epicBranchReadTools } from "./epic-branches"
import { resolveBlockerKeys, resolveTask, resolveTaskIds, slimTask, taskRefSchema } from "./helpers"

/**
 * Épicos e dependências (OPE-272): os mesmos schemas e serviços da tela. A exceção manual de uma dependência não existe
 * aqui de propósito: só o dono, pela interface, libera uma tarefa sem o merge comprovado.
 */

const epicRef = taskRefSchema.describe("Épico: código (ex.: OPX-123), issue ou id da tarefa principal")
const taskRefs = z.array(taskRefSchema).min(1).max(EPIC_MAX_CHILDREN)
const blockerRefs = z.array(taskRefSchema).max(TASK_MAX_BLOCKERS)
const epicProjectId = z.string().describe("Projeto do repositório (projectId em branches de get_epic)")
const DEFAULT_COLOR = "#8000FF"
const DEFAULT_ICON = "target"

const appearance = {
    color: z.string().optional().describe("Cor #RRGGBB da coluna do épico"),
    icon: z.enum(COLUMN_ICON_KEYS).optional(),
    columnName: z.string().optional().describe("Nome da coluna do épico (padrão: sugerido pelo título)"),
}

const closeInput = z.object({
    epic: epicRef,
    removeColumn: z.boolean().optional().describe("Remover também a coluna do épico (padrão: false)"),
    moveRemainingTo: z.string().optional().describe("Coluna de destino das tarefas que ainda estiverem na coluna do épico (obrigatória ao remover uma coluna com cards)"),
})

const epicIdOf = async (ref: string) => (await resolveTask(ref)).id

const branchChoiceShape = {
    epic: epicRef,
    projectId: epicProjectId,
    mode: z.enum(INTEGRATION_MODES),
    branch: z.string().optional().describe("Obrigatória em existing; em create, o padrão é a sugestão de get_epic"),
}

/** Prévia real da mudança, calculada agora no servidor. */
async function previewBranch({ epic, projectId, mode, branch }: { epic: string; projectId: string; mode: IntegrationMode; branch?: string }) {
    const epicId = await epicIdOf(epic)
    const repo = (await getEpicIntegrations(epicId)).repos.find((item) => item.projectId === projectId)
    if (!repo) throw new OpexToolError("Este projeto não faz parte do épico: veja os projectId em branches de get_epic.")
    const choice = integrationChoiceSchema.parse(mode === "inherit" ? { mode } : { mode, branch: branch ?? (mode === "create" ? repo.suggestion : "") })
    return { epicId, choice, preview: await previewIntegration(epicId, projectId, { choice, current: repo.integration?.id ?? null }) }
}

function assertPreviewed(preview: IntegrationPreviewDto, token: string): void {
    if (preview.token !== token) throw new OpexToolError("O que a prévia mostrou mudou, ou o token não é desta escolha. Rode preview_epic_branch de novo.")
}

/** Card de confirmação: repositório, antes e depois, consequências e avisos que o dono aceita ao confirmar. */
const branchSummary = (epic: string, { repo, current, route, consequences, confirmations }: IntegrationPreviewDto) =>
    [`Mudar a branch do épico ${epic} em ${repo}.`, `Hoje: ${current.label}.`, `Próximas mesas: ${routeText(route)}.`, ...consequences, ...(confirmations.length ? [`Ao confirmar, você aceita: ${confirmations.map((item) => item.message).join(" ")}`] : [])].join(" ")

const slimSummary = (epic: EpicSummaryDto) => ({ code: epic.code, title: epic.title, id: epic.id, status: epic.status, column: epic.columnKey, columnName: epic.columnName, progress: epic.progress, sync: epic.sync, concludedAt: epic.concludedAt })

const slimChild = (child: EpicChildDto) => ({
    code: child.task.code,
    title: child.task.title,
    column: child.task.columnId,
    project: child.projectName,
    type: child.taskType,
    priority: child.priority,
    concluded: child.concluded,
    delivered: child.delivered,
    ...(child.integrated === null ? {} : { integratedInEpicBranch: child.integrated }),
    ...(child.pr ? { pr: child.pr.url } : {}),
    ...(child.counted ? {} : { outOfProgress: child.cancelled ? "cancelada" : "arquivada" }),
    workbench: child.workbench?.stage ?? null,
    blocked: child.blocked,
    ...(child.blockers.length ? { blockedBy: child.blockers } : {}),
    ...(child.reopenedAfterDelivery ? { warning: "Entrega comprovada, mas a tarefa voltou a ficar aberta" } : {}),
    sync: child.sync,
    ...(child.syncError ? { syncError: child.syncError } : {}),
})

/** Só os repositórios com algo a dizer: o que herda da central sem problema aparece apenas com a rota. */
const slimBranches = ({ repos }: EpicIntegrationsDto) =>
    repos.map((repo) => ({
        projectId: repo.projectId,
        project: repo.projectName,
        repo: repo.repo,
        mode: repo.integration ? "branch do épico" : INTEGRATION_MODE_LABELS.inherit,
        ...(repo.integration ? { branch: repo.integration.branch } : { suggestion: repo.suggestion }),
        ...(repo.route ? { route: routeText(repo.route) } : {}),
        ...(repo.impediment ? { impediment: repo.impediment } : {}),
        ...(repo.notice ? { notice: repo.notice } : {}),
    }))

const slimEpic = (epic: EpicDetailDto, branches: EpicIntegrationsDto) => ({
    ...slimSummary(epic),
    branches: slimBranches(branches),
    issue: epic.issue?.url ?? null,
    children: epic.children.map(slimChild),
    divergences: epic.divergences.map(({ label, message }) => ({ label, message })),
    checkedAt: epic.checkedAt,
    ...(epic.checkError ? { checkError: epic.checkError } : {}),
})

const epicResult = async (epicId: string) => {
    const [epic, branches] = await Promise.all([getEpic(epicId), getEpicIntegrations(epicId)])
    return slimEpic(epic, branches)
}

const slimDependencies = (dependencies: TaskDependenciesDto) => ({
    enforced: dependencies.enforced,
    blocked: dependencies.blocked,
    ...(dependencies.workbenchActive && dependencies.blocked ? { warning: "A tarefa já tem mesa em andamento: a dependência só avisa, nada foi interrompido" } : {}),
    blockers: dependencies.blockers.map((item) => ({ label: item.label, title: item.task?.title ?? item.issue?.title ?? null, satisfied: item.satisfied, via: item.via, message: item.message, sync: item.sync })),
    unlocks: dependencies.unlocks.map((item) => item.task.code),
})

function operationResult(operation: EpicOperationDto) {
    const failed = operation.items.filter((item) => item.status !== "done")
    return {
        status: operation.status,
        operationKey: operation.key,
        epic: operation.epicCode,
        items: operation.items.map(({ label, status, error }) => ({ label, status, ...(error ? { error } : {}) })),
        ...(operation.error ? { error: operation.error } : {}),
        ...(operation.status === "done" ? {} : { next: `${failed.length} item(ns) sem concluir. Corrija a causa e use resume_epic_operation com esta operationKey: nada é duplicado.` }),
    }
}

async function linkResult(epicId: string, result: Awaited<ReturnType<typeof linkChildren>>) {
    const epic = await getEpic(epicId)
    const codes = new Map(epic.children.map((child) => [child.task.id, child.task.code]))
    const label = (ids: readonly string[]) => ids.map((id) => codes.get(id) ?? id)
    return {
        epic: epic.code,
        linked: label(result.linked),
        transferred: label(result.transferred),
        skipped: label(result.skipped),
        ...(result.activeBlocked.length ? { warning: `Com mesa em andamento e pré-requisitos pendentes (nada foi interrompido): ${label(result.activeBlocked).join(", ")}` } : {}),
        progress: epic.progress,
    }
}

async function executionResult(epicId: string, run: (epicId: string) => Promise<EpicExecutionDto>) {
    const execution = await run(epicId)
    const [{ epic, nodes, divergences }, branches, promotions] = await Promise.all([getEpicGraph(epicId), getEpicIntegrations(epicId), getEpicPromotions(epicId)])
    const { code, status, progress } = epic
    const codes = new Map(nodes.flatMap((node) => (node.task ? [[node.task.id, node.task.code] as const] : [])))
    // A mesma lista "Precisa de mim" da tela.
    const attention = attentionItems({ nodes, tasks: execution.tasks, divergences: divergences.length, promotions: promotions.readOnly ? [] : promotions.repos })
    return {
        epic: code,
        status,
        mode: execution.mode,
        state: execution.state,
        ...(execution.reason ? { reason: execution.reason } : {}),
        maxParallel: execution.maxParallel ?? "só o limite da central",
        flow: execution.flow ?? "padrão da central",
        running: execution.running,
        queued: execution.queued,
        next: execution.eligible.map((id) => codes.get(id) ?? id),
        waiting: execution.tasks.flatMap((task) => (task.ineligible && task.ineligible !== "finished" && task.ineligible !== "not_counted" ? [{ task: codes.get(task.taskId) ?? task.taskId, why: task.dispatch?.hold ? HOLD_REASONS[task.dispatch.hold] : INELIGIBLE_LABELS[task.ineligible] }] : [])),
        needsOwner: attention.map((item) => ({ task: item.label, kind: item.kind, what: ATTENTION_LABELS[item.kind], detail: item.detail, action: item.action.label, ...(item.action.href ? { link: item.action.href } : {}) })),
        branches: slimBranches(branches),
        progress,
    }
}

const slimPromotions = ({ epicCode, readyToConclude, repos }: EpicPromotionsDto) => ({
    epic: epicCode,
    readyToConclude,
    repos: repos.map((repo) => ({
        project: repo.projectName,
        repo: repo.repo,
        from: repo.branch,
        to: repo.target,
        stage: PROMOTION_STAGE_LABELS[repo.stage],
        ...(repo.pull ? { pr: repo.pull.url } : {}),
        approved: repo.approval !== null,
        ...(repo.merge ? { mergedAt: repo.merge.at } : {}),
        tasks: repo.children.map(({ code, situation, reason, delivered }) => ({ code, situation, delivered, ...(reason ? { reason } : {}) })),
        ...(repo.comparison ? { newCommits: repo.comparison.ahead, commitsWithoutTask: repo.comparison.extraCount } : {}),
        ...(repo.impediments.length ? { missing: repo.impediments.map((item) => item.message) } : {}),
        ...(repo.error ? { error: repo.error } : {}),
        checkedAt: repo.checkedAt,
    })),
})

const slimModels = ({ code, editable, roles }: EpicModelsDto) => ({
    epic: code,
    editable,
    roles: roles.map(({ role, choice, byCentral }) => ({
        role,
        definedInEpic: choice.overridden,
        ...(choice.overridden ? { model: choice.model, variant: choice.variant } : {}),
        // Sem valor próprio, é o que as mesas usam; com valor próprio, para onde a etapa volta.
        inherited: byCentral ?? { ...choice.inherited, source: choice.inheritedSource },
    })),
})

const newChildSchema = z.object({
    ref: taskRefSchema.optional().describe("Tarefa existente (código ou id) ou issue (dono/repo#N) a vincular; ausente = entrega nova"),
    key: z.string().regex(/^[\w-]{1,40}$/).optional().describe("Apelido da entrega nova, para as outras citarem em dependsOn (ex.: api)"),
    title: z.string().optional().describe("Obrigatório na entrega nova"),
    description: z.string().optional(),
    projectId: z.string().optional().describe("Padrão: o projeto do épico"),
    taskType: z.enum(TASK_TYPES).exclude(["plugin"]).nullable().optional(),
    priority: z.enum(TASK_PRIORITIES).optional(),
    columnId: z.string().optional().describe("Padrão: a coluna do épico"),
    dependsOn: z.array(z.string().trim().min(1).max(120)).max(TASK_MAX_BLOCKERS).optional().describe("O que bloqueia esta entrega: key de outra desta lista, código, id ou dono/repo#N"),
})

/** Filhas e dependências do pedido no formato dos schemas (a ordem da lista é a ordem do épico). */
async function childrenPlan(items: readonly z.infer<typeof newChildSchema>[]): Promise<{ children: EpicChildInput[]; dependencies: EpicDependencyInput[] }> {
    const children: EpicChildInput[] = []
    const keyByNode = new Map<string, string>()
    for (const [index, item] of items.entries()) {
        const key = item.key ?? `item-${index + 1}`
        if (!item.ref) {
            if (!item.title?.trim()) throw new OpexToolError(`Item ${index + 1}: informe title (entrega nova) ou ref (tarefa ou issue existente).`)
            children.push({ kind: "new", key, title: item.title, description: item.description, projectId: item.projectId, taskType: item.taskType, priority: item.priority, columnId: item.columnId })
            continue
        }
        const { child, node } = await existingChild(item.ref, key)
        keyByNode.set(node, key)
        children.push(child)
    }
    const keys = new Set(children.map((child) => child.key))
    const dependencies: EpicDependencyInput[] = []
    for (const [index, item] of items.entries()) {
        for (const ref of item.dependsOn ?? []) {
            const node = keys.has(ref) ? null : (await resolveBlockerKeys([ref]))[0]!
            const inside = node ? keyByNode.get(await taskNode(node)) : ref
            dependencies.push({ blocked: children[index]!.key, blocker: inside ? `item:${inside}` : node! })
        }
    }
    return { children, dependencies }
}

/** `issue:` que já tem tarefa vira `task:`, para a mesma entrega ter um nome só. */
async function taskNode(node: string): Promise<string> {
    const ref = parseBlockerKey(node)
    if (ref?.kind !== "issue") return node
    const taskId = (await taskIdsByIssue([ref])).get(issueRefKey(ref))
    return taskId ? taskKey(taskId) : issueRefKey(ref)
}

async function existingChild(ref: string, key?: string): Promise<{ child: EpicChildInput; node: string }> {
    const issue = parseIssueRef(ref)
    const node = issue ? await taskNode(issueRefKey(issue)) : taskKey((await resolveTask(ref)).id)
    const target = parseBlockerKey(node)!
    const itemKey = key ?? candidateKey(node)
    return { child: target.kind === "issue" ? { kind: "issue", key: itemKey, repo: target.repo, number: target.number } : { kind: "task", key: itemKey, taskId: target.id }, node }
}

const conversionTasksSchema = z.object({ task: taskRefSchema, blockedBy: blockerRefs })

/** Escolhas do agente sobre a prévia: quais filhas entram e a lista de bloqueios de cada uma. */
async function conversionChoice(preview: ConversionPreviewDto, tasks: readonly string[] | undefined, overrides: readonly z.infer<typeof conversionTasksSchema>[] = []) {
    const byNode = new Map(preview.candidates.map((candidate) => [candidateNode(candidate), candidate]))
    const extra: EpicChildInput[] = []
    let selected: string[] | undefined
    if (tasks) {
        selected = []
        for (const ref of tasks) {
            const { child, node } = await existingChild(ref)
            const candidate = byNode.get(node)
            if (candidate?.conflict) throw new OpexToolError(`${ref}: ${candidate.conflict}`)
            if (candidate) selected.push(candidate.key)
            else extra.push(child)
        }
    }
    const plan = conversionPlan(preview, selected)
    const children = [...plan.children, ...extra]
    const keyOf = new Map(children.map((child) => [child.kind === "task" ? taskKey(child.taskId) : child.kind === "issue" ? issueRefKey(child) : "", child.key]))
    let dependencies = plan.dependencies
    for (const { task, blockedBy } of overrides) {
        const blocked = keyOf.get((await existingChild(task)).node)
        if (!blocked) throw new OpexToolError(`${task} não está entre as tarefas do épico: inclua em tasks antes de definir os bloqueios dela.`)
        const blockers = await Promise.all((await resolveBlockerKeys(blockedBy)).map(taskNode))
        dependencies = [...dependencies.filter((item) => item.blocked !== blocked), ...blockers.map((node) => ({ blocked, blocker: node }))]
    }
    return {
        children,
        // Bloqueadora que também entra no épico é citada pelo item (a issue pode ainda não ter tarefa).
        dependencies: dependencies.map((item) => {
            const inside = keyOf.get(blockerNode(item.blocker, preview.candidates))
            return inside ? { ...item, blocker: `item:${inside}` } : item
        }),
        transfers: plan.transfers,
    }
}

const readTools = [
    defineTool({
        name: "list_epics",
        group: "epics",
        label: "Listar épicos",
        risk: "read",
        description: "Lista os épicos do Opex com situação, coluna, progresso (filhas concluídas, sem contar a tarefa principal; delivered = merge comprovado) e sincronização com o GitHub.",
        input: z.object({ status: z.enum(["active", "concluded", "archived", "all"]).optional().describe("Padrão: active") }),
        execute: async ({ status = "active" }) => {
            const { epics } = await listEpics()
            const chosen = epics.filter((epic) => status === "all" || epic.status === status)
            return { total: chosen.length, epics: chosen.map(slimSummary) }
        },
    }),
    defineTool({
        name: "get_epic",
        group: "epics",
        label: "Ler épico",
        risk: "read",
        description: "Um épico com todas as tarefas filhas na ordem: coluna, mesa, entrega comprovada, o que bloqueia cada uma e por quê, a branch de cada repositório (branches: base e destino dos PRs) e as divergências com o GitHub que esperam decisão.",
        input: z.object({ epic: epicRef }),
        execute: async ({ epic }) => epicResult(await epicIdOf(epic)),
    }),
    defineTool({
        name: "list_epic_available_tasks",
        group: "epics",
        label: "Tarefas disponíveis do épico",
        risk: "read",
        description: "Tarefas de épico que podem começar agora: abertas, sem mesa e com todos os pré-requisitos comprovados (merge na branch de destino) ou liberados por exceção. Com epic, vêm na ordem recomendada, e withoutCentral traz as que só esperam a central do projeto (com o motivo); sem epic, procura em todos os épicos ativos.",
        input: z.object({ epic: epicRef.optional() }),
        execute: async ({ epic }) => {
            if (epic) {
                const id = await epicIdOf(epic)
                const [{ eligible, tasks }, { children }] = await Promise.all([getEpicExecution(id), getEpic(id)])
                const byId = new Map(children.map((child) => [child.task.id, child]))
                const withoutCentral = tasks.flatMap(({ taskId, ineligible }) => {
                    const child = byId.get(taskId)
                    return child && ineligible && CENTRAL_PROBLEMS.has(ineligible) ? [{ code: child.task.code, reason: INELIGIBLE_LABELS[ineligible] }] : []
                })
                return { tasks: eligible.flatMap((taskId) => byId.get(taskId) ?? []).map(slimChild), ...(withoutCentral.length ? { withoutCentral } : {}) }
            }
            const [{ available }, { tasks }] = await Promise.all([listEpics(), listTasks(false)])
            const ids = new Set(available)
            return { tasks: tasks.filter((task) => ids.has(task.id)).map(slimTask) }
        },
    }),
    defineTool({
        name: "get_epic_execution",
        group: "epics",
        label: "Execução do épico",
        risk: "read",
        description: "Como o épico está sendo conduzido: modo, limite em paralelo, estado (não iniciada, em execução, pausada), quantas tarefas estão executando, a ordem recomendada das próximas, por que cada uma das outras não pode começar e, em needsOwner, o que espera uma ação do dono (plano, pergunta, prévia, PR, falha...) com o link.",
        input: z.object({ epic: epicRef }),
        execute: async ({ epic }) => executionResult(await epicIdOf(epic), getEpicExecution),
    }),
    defineTool({
        name: "get_epic_promotion",
        group: "epics",
        label: "Entrega final do épico",
        risk: "read",
        description:
            "Como está a entrega final do épico em cada repositório que usa uma branch do épico: etapa, PR consolidado, tarefas incluídas, pendentes e de fora, aprovação do dono, o que falta para o merge e se cada tarefa já chegou ao destino final. Só leitura: abrir o PR, aprovar, fazer o merge e apagar a branch são ações do dono, na aba Entrega final do épico.",
        input: z.object({ epic: epicRef }),
        execute: async ({ epic }) => slimPromotions(await getEpicPromotions(await epicIdOf(epic))),
    }),
    defineTool({
        name: "get_epic_models",
        group: "epics",
        label: "Modelos por etapa do épico",
        risk: "read",
        description:
            "Modelo e variante de cada etapa das mesas do épico: o definido no épico e o herdado, com a origem (central, global, refiner, adversary). Quando os projetos do épico têm centrais com valores diferentes, inherited traz uma linha por projeto. Modelo null = o padrão do agente. Precedência: mesa > épico > central > configuração global.",
        input: z.object({ epic: epicRef }),
        execute: async ({ epic }) => slimModels(await getEpicModels(await epicIdOf(epic))),
    }),
    defineTool({
        name: "preview_epic_conversion",
        group: "epics",
        label: "Prévia da conversão em épico",
        risk: "read",
        description: "Mostra, sem mudar nada, como uma tarefa existente viraria épico: candidatas a filhas com a origem de cada uma (sub-issue, índice da tarefa principal, texto, só bloqueio…), dependências encontradas, conflitos, o que ficaria bloqueado e o que impede a conversão. Use antes de convert_to_epic.",
        input: z.object({ task: taskRefSchema }),
        execute: async ({ task }) => {
            const preview = await previewConversion(await epicIdOf(task))
            const labels = new Map(preview.candidates.map((candidate) => [candidate.key, candidate.task?.code ?? `${candidate.issue!.repo}#${candidate.issue!.number}`]))
            return {
                task: { code: preview.task.code, title: preview.task.title },
                problems: preview.problems,
                warnings: preview.warnings,
                suggestion: preview.suggestion,
                columns: preview.columns,
                candidates: preview.candidates.map((candidate) => ({
                    task: labels.get(candidate.key),
                    title: candidate.title,
                    column: candidate.columnName,
                    concluded: candidate.concluded,
                    origins: candidate.origins.map((origin) => CONVERSION_ORIGIN_LABELS[origin]),
                    suggested: candidate.selected,
                    ...(candidate.currentEpic ? { currentEpic: candidate.currentEpic.code } : {}),
                    ...(candidate.conflict ? { conflict: candidate.conflict } : {}),
                    blockedBy: candidate.dependencies.map((item) => item.label),
                    ...(candidate.unresolved.length ? { unresolved: candidate.unresolved } : {}),
                })),
                willBeBlocked: blockedAfterConversion(preview, conversionPlan(preview)).map(({ label, reasons }) => ({ task: label, reasons })),
            }
        },
    }),
]

const writeTools = [
    defineTool({
        name: "create_epic",
        group: "epics",
        label: "Criar épico",
        risk: "write",
        description:
            "Cria um épico: a coluna dele, a tarefa principal (com issue) e as filhas novas ou existentes na ordem dada, com sub-issues e bloqueios no GitHub. A tarefa principal nunca é executada; a filha só começa quando os pré-requisitos tiverem merge comprovado. Tarefa que já é de outro épico é recusada: use transfer_epic_tasks depois. Se parar no meio, continue com resume_epic_operation.",
        input: z.object({
            title: z.string(),
            projectId: z.string().describe("Projeto da tarefa principal (id de get_task_options)"),
            description: z.string().optional().describe("Markdown"),
            priority: z.enum(TASK_PRIORITIES).optional(),
            ...appearance,
            children: z.array(newChildSchema).max(EPIC_MAX_CHILDREN).optional(),
        }),
        summarize: (input) => `Criar o épico "${input.title}"${input.children?.length ? ` com ${input.children.length} tarefa(s)` : ""} (issues e vínculos no GitHub)`,
        execute: async ({ children = [], color, icon, columnName, ...identity }, context) => {
            const plan = await childrenPlan(children)
            const input = createEpicSchema.parse({ ...identity, color: color ?? DEFAULT_COLOR, icon: icon ?? DEFAULT_ICON, columnName: columnName ?? suggestColumnName(identity.title), key: randomId(), ...plan })
            return operationResult(await startOperation({ kind: "create", input }, context.actorId, { wait: true }))
        },
    }),
    defineTool({
        name: "resume_epic_operation",
        group: "epics",
        label: "Retomar criação ou conversão",
        risk: "write",
        description: "Continua uma criação ou conversão de épico que parou no meio, só com os itens que faltam (nada é duplicado). Use a operationKey devolvida por create_epic ou convert_to_epic.",
        input: z.object({ operationKey: z.string().trim().min(8).max(64) }),
        summarize: () => "Continuar a operação do épico que parou no meio",
        execute: async ({ operationKey }) => operationResult(await resumeOperation(operationKey, { wait: true })),
    }),
    defineTool({
        name: "update_epic",
        group: "epics",
        label: "Editar épico",
        risk: "write",
        description: "Altera título, descrição, prioridade, cor, ícone ou nome da coluna do épico. Envie só o que muda.",
        input: z.object({ epic: epicRef, title: z.string().optional(), description: z.string().optional(), priority: z.enum(TASK_PRIORITIES).optional(), ...appearance }),
        summarize: (input) => `Editar o épico ${input.epic}`,
        execute: async ({ epic, ...rest }, context) => slimSummary(await updateEpic(await epicIdOf(epic), updateEpicSchema.parse(rest), context.actorId)),
    }),
    defineTool({
        name: "import_epic_issues",
        group: "epics",
        label: "Importar issues no épico",
        risk: "write",
        description: "Traz issues do GitHub (dono/repo#N ou URL) para o épico: a que ainda não tem tarefa ganha uma, a que já tem só é vinculada. Issue de tarefa que é de outro épico é recusada.",
        input: z.object({ epic: epicRef, issues: z.array(z.string().trim().min(1).max(300)).min(1).max(EPIC_MAX_CHILDREN) }),
        summarize: (input) => `Importar ${input.issues.length} issue(s) no épico ${input.epic}`,
        execute: async ({ epic, issues }, context) => {
            const epicId = await epicIdOf(epic)
            const result = await importEpicIssues(epicId, issues, context.actorId)
            const linked = await linkResult(epicId, { ...result, linked: [...result.imported, ...result.linked] })
            return { ...linked, errors: result.errors }
        },
    }),
    defineTool({
        name: "link_epic_tasks",
        group: "epics",
        label: "Vincular tarefas ao épico",
        risk: "write",
        description: "Vincula tarefas existentes a um épico, sem mudar a coluna delas. Tarefa que já é de outro épico é recusada: use transfer_epic_tasks.",
        input: z.object({ epic: epicRef, tasks: taskRefs }),
        summarize: (input) => `Vincular ${input.tasks.join(", ")} ao épico ${input.epic}`,
        execute: async ({ epic, tasks }, context) => {
            const [epicId, ids] = await Promise.all([epicIdOf(epic), resolveTaskIds(tasks)])
            return linkResult(epicId, await linkChildren(epicId, ids, context.actorId))
        },
    }),
    defineTool({
        name: "set_task_dependencies",
        group: "epics",
        label: "Definir dependências",
        risk: "write",
        description: "Grava a lista COMPLETA do que bloqueia uma tarefa (a lista atual vem em get_task; vazia remove todas) e registra as relações no GitHub. Ciclos são recusados. Em filha de épico a dependência trava o início até o merge comprovado; em tarefa avulsa só informa. Você não pode criar exceções: quem libera uma tarefa sem o merge é o dono, na página dela.",
        input: z.object({ task: taskRefSchema, blockedBy: blockerRefs.describe("Tarefas ou issues que bloqueiam (código, id ou dono/repo#N)") }),
        summarize: (input) => (input.blockedBy.length ? `Definir que ${input.task} depende de ${input.blockedBy.join(", ")}` : `Remover todas as dependências de ${input.task}`),
        execute: async ({ task, blockedBy }, context) => {
            const id = await epicIdOf(task)
            await applyTaskLinks(id, { blockers: await resolveBlockerKeys(blockedBy) }, context.actorId)
            return { task, ...slimDependencies(await getTaskDependencies(id)) }
        },
    }),
    defineTool({
        name: "sync_epic",
        group: "epics",
        label: "Sincronizar épico",
        risk: "write",
        description: "Reenvia ao GitHub os vínculos que faltam, compara os dois lados e verifica de novo os merges do épico. O que só existe no GitHub vira divergência para o dono decidir; nada é apagado.",
        input: z.object({ epic: epicRef }),
        summarize: (input) => `Sincronizar o épico ${input.epic} com o GitHub`,
        execute: async ({ epic }) => {
            const id = await epicIdOf(epic)
            const synced = await syncEpic(id)
            return slimEpic(synced, await getEpicIntegrations(id))
        },
    }),
    defineTool({
        name: "configure_epic_execution",
        group: "epics",
        label: "Configurar execução do épico",
        risk: "write",
        description:
            "Muda como o épico conduz as entregas: mode (manual, assisted = sugere e avisa, automatic = abre as mesas depois de start_epic_execution), maxParallel (quantas tarefas a execução automática mantém ao mesmo tempo, 1 a 10; null = só o limite da central) e flow (fluxo das tarefas sem escolha própria; null = padrão da central). Nunca inicia nada; tirar do automático com a execução em curso a pausa. Envie só o que muda.",
        input: z.object({ epic: epicRef, mode: z.enum(EPIC_EXECUTION_MODES).optional(), maxParallel: z.number().int().min(MAX_PARALLEL_MIN).max(MAX_PARALLEL_MAX).nullable().optional(), flow: z.enum(TASK_AGENTIC_FLOWS).nullable().optional() }),
        summarize: (input) => `Configurar a execução do épico ${input.epic}`,
        execute: async ({ epic, ...rest }, context) => executionResult(await epicIdOf(epic), (id) => configureEpicExecution(id, updateEpicExecutionSchema.parse(rest), context.actorId, "agente")),
    }),
    defineTool({
        name: "preview_epic_branch",
        group: "epics",
        label: "Ver mudança na branch do épico",
        risk: "read",
        description:
            "Mostra o que mudaria na branch de integração do épico num repositório, sem gravar nem criar nada: configuração atual, rota das próximas mesas, consequências, avisos e o que impede. mode: inherit (volta a usar a base e o destino da central), existing (usa uma branch que já existe) ou create (cria a branch no GitHub a partir do destino final da central). O token devolvido é exigido por configure_epic_branch.",
        input: z.object(branchChoiceShape),
        execute: async (input) => {
            const { route, ...rest } = (await previewBranch(input)).preview
            return { ...rest, route: routeText(route) }
        },
    }),
    defineTool({
        name: "check_epic_branch",
        group: "epics",
        label: "Conferir branch do épico",
        risk: "write",
        description: "Confere no GitHub se a branch do épico num repositório ainda existe com o mesmo histórico. Quando ela volta ao normal, as mesas na fila seguem sozinhas. Não cria nem altera branch.",
        input: z.object({ epic: epicRef, projectId: epicProjectId }),
        summarize: (input) => `Conferir a branch do épico ${input.epic} no GitHub`,
        execute: async ({ epic, projectId }) => ({ branches: slimBranches(await checkEpicIntegration(await epicIdOf(epic), projectId)) }),
    }),
    defineTool({
        name: "set_epic_model",
        group: "epics",
        label: "Trocar modelo do épico",
        risk: "write",
        description:
            "Define o modelo (e a variante) de uma etapa para todas as mesas do épico que não têm troca própria: refinement, planning, implementation, adversarial, build, pr ou fork. Vale a partir do próximo turno; o turno em andamento termina com o modelo atual. `model: null` volta a herdar da central. Só em épico ativo. Para uma mesa só, use set_workbench_model.",
        input: workbenchModelSchema.extend({ epic: epicRef }),
        summarize: (input) => (input.model ? `Usar ${input.model}${input.variant ? ` (${input.variant})` : ""} no papel ${input.role} das mesas do épico ${input.epic}` : `Voltar o papel ${input.role} do épico ${input.epic} ao modelo herdado`),
        execute: async ({ epic, ...input }, context) => setEpicModel(await epicIdOf(epic), input, context.actorId, "agente"),
    }),
    defineTool({
        name: "pause_epic_execution",
        group: "epics",
        label: "Pausar execução do épico",
        risk: "write",
        description: "Pausa a execução automática: nenhuma mesa nova é aberta pelo épico. As mesas em andamento continuam e o dono ainda pode abrir mesas à mão.",
        input: z.object({ epic: epicRef, reason: z.string().max(PAUSE_REASON_MAX).optional() }),
        summarize: (input) => `Pausar a execução do épico ${input.epic}`,
        execute: async ({ epic, reason }, context) => executionResult(await epicIdOf(epic), (id) => pauseEpicExecution(id, reason?.trim() || null, context.actorId, "agente")),
    }),
]

/** Sempre com confirmação por padrão. */
const confirmedTools = [
    defineTool({
        name: "configure_epic_branch",
        group: "epics",
        label: "Configurar branch do épico",
        risk: "destructive",
        description:
            "Grava a branch de integração do épico num repositório: base das próximas mesas e destino dos PRs delas. Rode antes preview_epic_branch com os mesmos epic, projectId, mode e branch, e mande o token dela em preview. Os avisos são mostrados ao dono na confirmação e só ele aceita; se algo mudar depois da prévia, a gravação é recusada. Mesas abertas não mudam de destino e nenhuma branch é apagada.",
        input: z.object({ ...branchChoiceShape, preview: z.string().min(1).max(64).describe("token devolvido por preview_epic_branch") }),
        describeConfirmation: async (input) => {
            const { preview } = await previewBranch(input)
            assertPreviewed(preview, input.preview)
            if (preview.blockers.length) throw new OpexToolError(preview.blockers.join(" "))
            return branchSummary(input.epic, preview)
        },
        execute: async (input, context) => {
            const { epicId, choice, preview } = await previewBranch(input)
            assertPreviewed(preview, input.preview)
            // O token cobre os avisos: os que valem agora são os que o dono leu no card. Sem card, ninguém os aceitou.
            if (preview.confirmations.length && !context.confirmed) throw new OpexToolError(`Só o dono aceita estes avisos, na confirmação ou nas configurações do épico: ${preview.confirmations.map((item) => item.message).join(" ")}`)
            const saved = await configureIntegration(epicId, input.projectId, { choice, current: preview.current.id, preview: input.preview, confirmations: preview.confirmations.map((item) => item.id) }, context.actorId)
            return { branches: slimBranches(saved) }
        },
    }),
    defineTool({
        name: "start_epic_tasks",
        group: "epics",
        label: "Iniciar tarefas do épico",
        risk: "destructive",
        description: "Põe entregas disponíveis do épico na fila da central: cada uma abre a mesa quando houver vaga. Sem tasks, inicia todas as disponíveis. Tarefa bloqueada é recusada. Veja antes get_epic_execution.",
        input: z.object({ epic: epicRef, tasks: taskRefs.optional().describe("Padrão: todas as disponíveis") }),
        summarize: (input) => `Iniciar ${input.tasks ? input.tasks.join(", ") : "todas as entregas disponíveis"} do épico ${input.epic} (abre mesas de desenvolvimento)`,
        execute: async ({ epic, tasks }, context) =>
            executionResult(await epicIdOf(epic), async (id) => {
                const ids = tasks ? await resolveTaskIds(tasks) : (await getEpicExecution(id)).eligible
                if (!ids.length) throw new OpexToolError("Nenhuma entrega do épico pode começar agora: veja os motivos em get_epic_execution.")
                return startEpicTasks(id, ids, context.actorId, "agente")
            }),
    }),
    defineTool({
        name: "start_epic_execution",
        group: "epics",
        label: "Iniciar épico",
        risk: "destructive",
        description: "Liga a execução automática do épico (modo automatic): o Opex abre as mesas das entregas liberadas, até o limite do épico e as vagas da central, e segue conforme os merges são comprovados.",
        input: z.object({ epic: epicRef }),
        summarize: (input) => `Iniciar a execução automática do épico ${input.epic} (abre mesas de desenvolvimento)`,
        execute: async ({ epic }, context) => executionResult(await epicIdOf(epic), (id) => startEpicExecution(id, context.actorId, "agente")),
    }),
    defineTool({
        name: "resume_epic_execution",
        group: "epics",
        label: "Retomar execução do épico",
        risk: "destructive",
        description: "Retoma a execução automática pausada: as mesas das entregas liberadas voltam a ser abertas.",
        input: z.object({ epic: epicRef }),
        summarize: (input) => `Retomar a execução automática do épico ${input.epic} (abre mesas de desenvolvimento)`,
        execute: async ({ epic }, context) => executionResult(await epicIdOf(epic), (id) => resumeEpicExecution(id, context.actorId, "agente")),
    }),
    defineTool({
        name: "reopen_epic",
        group: "epics",
        label: "Retomar desenvolvimento do épico",
        risk: "destructive",
        description: "Reabre um épico concluído ou arquivado num ciclo novo: a issue principal reabre e a coluna removida é recriada. A execução automática volta desligada.",
        input: z.object({ epic: epicRef, reason: z.string().max(PAUSE_REASON_MAX).optional() }),
        summarize: (input) => `Retomar o desenvolvimento do épico ${input.epic} num ciclo novo`,
        execute: async ({ epic, reason }, context) => slimSummary(await reopenEpic(await epicIdOf(epic), context.actorId, reason?.trim() || null, "agente")),
    }),
    defineTool({
        name: "convert_to_epic",
        group: "epics",
        label: "Converter em épico",
        risk: "destructive",
        description:
            "Converte uma tarefa existente em tarefa principal de um épico. Rode preview_epic_conversion antes e mostre ao usuário. Sem tasks, entram as candidatas sugeridas; as filhas mantêm a coluna. Épico ativo precisa de coluna (nova ou uma existente sem conflito); só o histórico já concluído fica sem coluna.",
        input: z.object({
            task: taskRefSchema,
            ...appearance,
            column: z.string().optional().describe('"new", "none" ou a chave de uma coluna existente (padrão: a sugestão da prévia)'),
            concluded: z.boolean().optional().describe("Nasce concluído (padrão: a sugestão da prévia)"),
            tasks: z.array(taskRefSchema).max(EPIC_MAX_CHILDREN).optional().describe("Lista completa das filhas, na ordem (padrão: as sugeridas)"),
            dependencies: z.array(conversionTasksSchema).max(EPIC_MAX_CHILDREN).optional().describe("Substitui os bloqueios das filhas citadas (as demais ficam com os da prévia)"),
            transfer: z.boolean().optional().describe("Aceita trazer tarefas que já são de outro épico"),
        }),
        summarize: (input) => `Converter ${input.task} em épico${input.tasks ? ` com ${input.tasks.length} tarefa(s)` : " com as tarefas sugeridas na prévia"}${input.transfer ? ", trazendo as que são de outro épico" : ""}`,
        execute: async ({ task, color, icon, columnName, column, concluded, tasks, dependencies, transfer }, context) => {
            const taskId = await epicIdOf(task)
            const preview = await previewConversion(taskId)
            if (preview.problems.length) throw new OpexToolError(`Não dá para converter ${preview.task.code}: ${preview.problems.join("; ")}`)
            const { transfers, ...plan } = await conversionChoice(preview, tasks, dependencies)
            if (transfers.length && !transfer) throw new OpexToolError(`${transfers.length} tarefa(s) já são de outro épico: confirme com transfer=true ou tire-as de tasks.`)
            const { suggestion } = preview
            const input = convertEpicSchema.parse({
                taskId,
                key: randomId(),
                color: color ?? suggestion.color,
                icon: icon ?? suggestion.icon,
                columnName: columnName ?? suggestion.columnName,
                column: column === undefined ? suggestion.column : column === "new" || column === "none" ? { mode: column } : { mode: "existing", key: column },
                concluded: concluded ?? suggestion.concluded,
                transfer,
                ...plan,
            })
            return operationResult(await startOperation({ kind: "convert", input }, context.actorId, { wait: true }))
        },
    }),
    defineTool({
        name: "unlink_epic_tasks",
        group: "epics",
        label: "Desvincular tarefas do épico",
        risk: "destructive",
        description: "Tira tarefas do épico (elas continuam existindo, na coluna em que estão). Fora do épico as dependências deixam de travar o início.",
        input: z.object({ epic: epicRef, tasks: taskRefs }),
        summarize: (input) => `Tirar ${input.tasks.join(", ")} do épico ${input.epic}`,
        execute: async ({ epic, tasks }, context) => {
            const [epicId, ids] = await Promise.all([epicIdOf(epic), resolveTaskIds(tasks)])
            const { unlinked } = await unlinkChildren(epicId, ids, context.actorId)
            return { unlinked: tasks.filter((_, index) => unlinked.includes(ids[index]!)), notInEpic: tasks.filter((_, index) => !unlinked.includes(ids[index]!)), progress: (await getEpic(epicId)).progress }
        },
    }),
    defineTool({
        name: "transfer_epic_tasks",
        group: "epics",
        label: "Transferir tarefas de épico",
        risk: "destructive",
        description: "Leva tarefas de outro épico para este (a sub-issue muda de épico no GitHub). As que não têm épico também são vinculadas.",
        input: z.object({ epic: epicRef.describe("Épico de destino"), tasks: taskRefs }),
        summarize: (input) => `Transferir ${input.tasks.join(", ")} para o épico ${input.epic}`,
        execute: async ({ epic, tasks }, context) => {
            const [epicId, ids] = await Promise.all([epicIdOf(epic), resolveTaskIds(tasks)])
            return linkResult(epicId, await linkChildren(epicId, ids, context.actorId, { transfer: true }))
        },
    }),
    defineTool({
        name: "conclude_epic",
        group: "epics",
        label: "Concluir épico",
        risk: "destructive",
        description: "Conclui o épico quando todas as filhas que contam no progresso estão concluídas: fecha a issue principal e, se pedido, remove a coluna. As filhas mantêm o vínculo.",
        input: closeInput,
        summarize: (input) => `Concluir o épico ${input.epic}${input.removeColumn ? " e remover a coluna dele" : ""}`,
        execute: async ({ epic, removeColumn = false, moveRemainingTo }, context) => slimSummary(await concludeEpic(await epicIdOf(epic), { removeColumn, moveRemainingTo }, context.actorId)),
    }),
    defineTool({
        name: "archive_epic",
        group: "epics",
        label: "Arquivar épico",
        risk: "destructive",
        description: "Arquiva o épico: a tarefa principal sai das listas e as filhas mantêm o vínculo e a coluna.",
        input: closeInput,
        summarize: (input) => `Arquivar o épico ${input.epic}${input.removeColumn ? " e remover a coluna dele" : ""}`,
        execute: async ({ epic, removeColumn = false, moveRemainingTo }, context) => slimSummary(await archiveEpic(await epicIdOf(epic), { removeColumn, moveRemainingTo }, context.actorId)),
    }),
]

export const epicTools = [...readTools, ...epicBranchReadTools, ...writeTools, ...confirmedTools, ...epicBranchConfirmedTools]
