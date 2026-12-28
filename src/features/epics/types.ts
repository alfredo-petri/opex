import type { ColumnIcon } from "@/features/tasks/board"
import type { EpicOperationItemStatus, EpicOperationStatus, EpicStatus } from "@/lib/db/models/Epic"
import type { MonitorState } from "@/features/prognostic-agent/monitor/constants"
import type { WorkbenchModelRole } from "@/features/agentic/constants"
import type { ModelChoiceDto, ModelSourceDto } from "@/features/agentic/types"
import type { DependencyReason, EpicChange, RelationSyncState } from "./constants"
import type { DeliveryPrRef } from "./delivery-proof"
import type { DevelopmentState } from "./development-state"
import type { EpicExecutionSummaryDto } from "./execution/types"
import type { EpicProgress } from "./progress"

export interface TaskRefDto {
    id: string
    code: string
    title: string
    columnId: string
    archived: boolean
    isEpic: boolean
}

export interface ExternalIssueDto {
    repo: string
    number: number
    url: string
    title: string
}

/** Uma dependência com a situação calculada na leitura. */
export interface DependencyStateDto {
    id: string
    /** Tarefa que depende. */
    taskId: string
    blockerKey: string
    label: string
    /** Tarefa bloqueadora (`null` = issue externa ou bloqueadora excluída). */
    task: TaskRefDto | null
    issue: ExternalIssueDto | null
    satisfied: boolean
    /** Impede o início enquanto não for satisfeita; na tarefa avulsa, só a entrega que ainda está só na branch de um épico. */
    enforced: boolean
    via: "delivery" | "epic" | "exception" | null
    reason: DependencyReason | null
    message: string | null
    pr: DeliveryPrRef | null
    exception: { reason: string; by: string; at: string } | null
    /** Última consulta ao GitHub sobre a entrega. */
    checkedAt: string | null
}

export interface DependencyWithSyncDto extends DependencyStateDto {
    sync: RelationSyncState
    syncError: string | null
}

/** Dependências de uma tarefa: o que a bloqueia e o que ela desbloqueia. */
export interface TaskDependenciesDto {
    taskId: string
    /** Filha de épico: toda dependência trava o início. Na avulsa, veja `enforced` de cada uma. */
    enforced: boolean
    blocked: boolean
    /** Mesa em andamento (a dependência nova só avisa, não interrompe). */
    workbenchActive: boolean
    blockers: DependencyWithSyncDto[]
    unlocks: { task: TaskRefDto; satisfied: boolean }[]
}

/** Identificação do épico nos cards, na tabela e nos filtros. */
export interface EpicRefDto {
    /** Id da tarefa principal. */
    id: string
    code: string
    title: string
    color: string
    icon: ColumnIcon
    status: EpicStatus
}

export interface EpicSummaryDto extends EpicRefDto {
    columnKey: string | null
    /** Coluna de uma remoção interrompida: concluir ou arquivar de novo a retoma. */
    removingColumnKey?: string | null
    columnName: string
    projectId: string
    progress: EpicProgress
    /** Pior situação entre os vínculos do épico com o GitHub. */
    sync: RelationSyncState
    checkedAt: string | null
    concludedAt: string | null
    execution: EpicExecutionSummaryDto
    /** Concluídas que só chegaram à branch do épico, ainda não ao destino final (OPE-289). */
    awaitingFinal?: number
    development: DevelopmentState
    /** Acompanhamento contínuo do Agente Prognóstico. */
    monitoring: MonitorState
}

export interface EpicChildDto {
    task: TaskRefDto
    order: number
    projectName: string | null
    taskType: string | null
    priority: string
    issue: { repo: string; number: number; url: string; state: "open" | "closed" } | null
    concluded: boolean
    cancelled: boolean
    /** Conta no progresso (canceladas e arquivadas sem concluir ficam de fora). */
    counted: boolean
    delivered: boolean
    /** Merge comprovado na branch de integração do épico; `null` = o repositório herda da central (OPE-289). */
    integrated?: boolean | null
    pr: DeliveryPrRef | null
    /** Etapa da mesa (`null` = sem mesa). */
    workbench: { id: string; stage: string; running: boolean } | null
    blocked: boolean
    blockers: { label: string; message: string }[]
    /** Entrega comprovada, mas a tarefa voltou a ficar aberta. */
    reopenedAfterDelivery: boolean
    sync: RelationSyncState
    syncError: string | null
}

export interface EpicDivergenceDto {
    key: string
    kind: "sub_issue" | "blocked_by" | "root_state"
    label: string
    message: string
    divergence: "missing_on_github" | "extra_on_github" | "closed_on_github" | "reopened_on_github"
}

export interface EpicDetailDto extends EpicSummaryDto {
    children: EpicChildDto[]
    divergences: EpicDivergenceDto[]
    checkError: string | null
    issue: { repo: string; number: number; url: string; state: "open" | "closed" } | null
    archivedAt: string | null
    /** Projeto da observabilidade ligado ao repositório do épico. */
    observedProject: { id: string; name: string } | null
}

/** Bloqueio de uma tarefa nas listas (só filhas de épico com início travado). */
export interface TaskBlockDto {
    label: string
    message: string
}

export interface EpicListDto {
    epics: EpicSummaryDto[]
    /** Tarefa → bloqueios que impedem o início. */
    blocks: Record<string, TaskBlockDto[]>
    /** Filhas abertas, sem mesa e sem pré-requisito pendente. */
    available: string[]
    fetchedAt: string
}

export interface EpicOperationDto {
    key: string
    kind: "create" | "convert" | "structure" | "proposals"
    status: EpicOperationStatus
    epicTaskId: string | null
    epicCode: string | null
    items: { key: string; label: string; status: EpicOperationItemStatus; taskId: string | null; error: string | null }[]
    error: string | null
    /** Outro processo ainda está executando. */
    running: boolean
}

/** De onde veio uma candidata da conversão. */
export type ConversionOrigin = "sub_issue" | "index" | "declares" | "blocking" | "mention" | "column"

export interface ConversionDependencyDto {
    /** Outra candidata (`item:<key>`) ou uma tarefa/issue de fora. */
    blocker: string
    label: string
    sources: ("opex" | "github" | "index" | "text")[]
}

export interface ConversionCandidateDto {
    /** Identificador do item na conversão. */
    key: string
    task: TaskRefDto | null
    issue: ExternalIssueDto | null
    title: string
    projectName: string | null
    columnName: string | null
    concluded: boolean
    /** Apelido na tabela do índice (`P05`). */
    alias: string | null
    origins: ConversionOrigin[]
    selected: boolean
    /** Épico atual (entrar neste é uma transferência). */
    currentEpic: { id: string; code: string } | null
    /** Impede a seleção. */
    conflict: string | null
    dependencies: ConversionDependencyDto[]
    /** Dependências escritas que não viraram tarefa: ligação manual. */
    unresolved: string[]
    /** Sub-issue escolhida na criação: a issue de fora do Opex que é o pai dela hoje (deixa de ser). */
    githubParent?: string | null
}

/** Sub-issues de uma issue, no assistente de criação. */
export interface SubIssuesDto {
    issue: ExternalIssueDto
    candidates: ConversionCandidateDto[]
    warnings: string[]
}

export interface ConversionPreviewDto {
    task: TaskRefDto
    issue: ExternalIssueDto | null
    projectId: string
    projectName: string | null
    suggestion: { color: string; icon: ColumnIcon; columnName: string; column: { mode: "new" } | { mode: "existing"; key: string } | { mode: "none" }; concluded: boolean }
    /** Colunas do quadro; `conflict` impede usá-la como a do épico. */
    columns: { key: string; name: string; conflict: string | null }[]
    candidates: ConversionCandidateDto[]
    /** Situação de cada bloqueadora citada (`task:`/`issue:`): o que ficará bloqueado e por quê. */
    blockers: Record<string, { satisfied: boolean; message: string | null }>
    /** Impedem a conversão. */
    problems: string[]
    warnings: string[]
}

/** Modelo de uma etapa das mesas do épico (OPE-292). */
export interface EpicRoleModelDto {
    role: WorkbenchModelRole
    /** Valor do épico ou o herdado; `overridden` = definido no épico. */
    choice: ModelChoiceDto
    /** Uma linha por central quando elas divergem no valor herdado (`choice.inherited` fica vazio); `null` = um valor só. */
    byCentral: { project: string | null; model: string | null; variant: string | null; source: ModelSourceDto }[] | null
}

export interface EpicModelsDto {
    epicId: string
    code: string
    /** Épico concluído ou arquivado é somente leitura, mas continua valendo para as mesas abertas. */
    editable: boolean
    roles: EpicRoleModelDto[]
}

/** Payload de `epic-updated`. */
export interface EpicUpdatedEvent {
    epicId: string
    change: EpicChange
}

/** Payload de `task-dependencies-updated`. */
export interface TaskDependenciesUpdatedEvent {
    taskIds: string[]
}
