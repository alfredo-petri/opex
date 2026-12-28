import { Schema, model, models, type Model } from "mongoose"

/**
 * Épicos (OPE-272), ver `aicontext/modules/epics.md`:
 * - `epics`: um documento por épico, ancorado na tarefa principal (`dev_tasks` com `kind: "epic"`);
 * - `task_dependencies`: bloqueios entre tarefas (ou por uma issue externa) — o Opex é a fonte de verdade;
 * - `task_deliveries`: PRs conhecidos de cada tarefa/issue bloqueadora (fatos; a prova é calculada na leitura);
 * - `task_relation_sync`: estado desejado de cada sub-issue/bloqueio no GitHub e a situação do envio;
 * - `epic_operations`: criação, conversão, edição estrutural e aprovação de propostas retomáveis (chave de idempotência + resultado por item);
 * - `epic_locks`: trava com prazo das gravações que conferem ciclo (a prévia e a produção usam o mesmo banco).
 */

export type EpicStatus = "active" | "concluded" | "archived"

export type EpicExecutionMode = "manual" | "assisted" | "automatic"
export type EpicExecutionState = "idle" | "running" | "paused"

/** Como o épico é conduzido (OPE-274). Ausente em épicos anteriores: os padrões entram na leitura (`executionOf`). */
export interface IEpicExecution {
    mode: EpicExecutionMode
    /** Teto de tarefas em execução ao mesmo tempo na execução automática; `null` = só o limite da central. */
    maxParallel: number | null
    /** Fluxo das filhas sem escolha própria; `null` = o da central. */
    flow: "preview" | "auto_pr" | null
    state: EpicExecutionState
    /** Execução automática em curso (muda a cada "Iniciar épico"). */
    runId: string | null
    /** Última mudança de estado. */
    by: string | null
    at: Date | null
    reason: string | null
    /** Entregas disponíveis na última conferência (modo assistido); `null` = ainda não conferidas. */
    suggestedTaskIds: string[] | null
    /** Aviso de entrega liberada ainda não publicado, gravado junto com `suggestedTaskIds`. `key` identifica as repetições. */
    releaseNotice?: { key: string; taskIds: string[] } | null
}

/** Marcos do épico inteiro na telemetria da entrega final (OPE-291). */
export type EpicPromotionMilestone = "developed" | "delivered"

/** Um ciclo de desenvolvimento: abre na criação ou ao retomar e fecha ao concluir ou arquivar. */
export interface IEpicCycle {
    number: number
    startedAt: Date
    endedAt: Date | null
    /** Quem abriu o ciclo e por quê. */
    by: string | null
    reason: string | null
    /** Filhas entregues até o fechamento. */
    deliveredTaskIds: string[]
}

/** Referência e commit de que a branch de integração saiu. */
export interface IIntegrationSource {
    ref: string
    sha: string
}

/**
 * Branch de integração de um repositório do épico (OPE-289). Ausente = o repositório herda base e destino da central.
 * Trocar ou remover não apaga a entrada: ela fica `retired`, para as entregas antigas continuarem legíveis.
 */
export interface IEpicIntegration {
    id: string
    projectId: string
    /** `dono/nome` no momento da configuração. */
    repo: string
    branch: string
    /** Destino final da central no momento da configuração. */
    finalBranch: string
    origin: "existing" | "created"
    createdFrom: IIntegrationSource | null
    /** `creating`: reserva gravada antes de criar a branch no GitHub. */
    state: "creating" | "active" | "retired"
    by: string
    at: Date
    retiredAt: Date | null
}

export type IntegrationCheckStatus = "ok" | "missing" | "rewritten" | "no_access" | "unavailable" | "conflict"

/** Última conferência da branch no GitHub. */
export interface IIntegrationCheck {
    status: IntegrationCheckStatus
    message: string | null
    /** Último commit conhecido da branch: ele precisa continuar fazendo parte dela. */
    headSha: string | null
    checkedAt: Date
}

export interface IEpic {
    /** Tarefa principal (raiz). */
    taskId: string
    color: string
    icon: string
    /** Coluna própria no quadro; `null` = sem coluna (só épico concluído ou arquivado). */
    columnKey: string | null
    /** Coluna já solta do épico e ainda não excluída do quadro: guardada para a remoção interrompida poder ser retomada (OPE-291). */
    removingColumnKey?: string | null
    /** Marca de quem está com a remoção: a da coluna (`claim`) em quem a soltou, ou a da retomada em andamento. Só quem a tem desfaz ou encerra a remoção. */
    removingColumnClaim?: string | null
    /** Nome da coluna, para recriá-la ao reabrir. */
    columnName: string
    status: EpicStatus
    concludedAt: Date | null
    archivedAt: Date | null
    /** Arquivamento em andamento: a branch do épico não é apagada enquanto a reserva vale (OPE-291). */
    archiving?: { id: string; until: Date } | null
    /** Última comparação com o GitHub (sub-issues e bloqueios). */
    checkedAt: Date | null
    checkError: string | null
    execution?: IEpicExecution | null
    /** Modelo/variante das mesas das entregas, por papel (OPE-292); papel ausente = herda da central. */
    modelOverrides?: Partial<Record<string, { model: string; variant: string | null }>>
    cycles?: IEpicCycle[]
    /** Gravado inteiro, sempre sob a trava dos vínculos. */
    integrations?: IEpicIntegration[]
    integrationWriteId?: string | null
    /** Por id da integração; fora da lista para a conferência não disputar com a configuração. */
    integrationChecks?: Record<string, IIntegrationCheck>
    /** Integrações que já receberam o primeiro merge (marca atômica, uma vez por integração). */
    integrationMerges?: string[]
    /** Marcos da entrega final por número do ciclo, cada um gravado uma vez, com o sorteio da amostragem. */
    promotionMarks?: Record<string, Partial<Record<EpicPromotionMilestone, Date>> & { sampled?: boolean }>
    createdAt: Date
    updatedAt: Date
}

const EpicSchema = new Schema<IEpic>(
    {
        taskId: { type: String, required: true, unique: true },
        color: { type: String, required: true },
        icon: { type: String, required: true },
        columnKey: { type: String, default: null, index: true },
        removingColumnKey: { type: String, default: null },
        removingColumnClaim: { type: String, default: null },
        columnName: { type: String, required: true },
        status: { type: String, default: "active", index: true },
        concludedAt: { type: Date, default: null },
        archivedAt: { type: Date, default: null },
        archiving: { type: Schema.Types.Mixed, default: null },
        checkedAt: { type: Date, default: null },
        checkError: { type: String, default: null },
        execution: { type: Schema.Types.Mixed, default: null },
        // Sem padrão `null`: cada papel é gravado sozinho (`modelOverrides.<papel>`), e o Mongo não cria campo dentro de `null`.
        modelOverrides: { type: Schema.Types.Mixed },
        cycles: { type: [Schema.Types.Mixed] as unknown as IEpicCycle[], default: [] },
        integrations: { type: [Schema.Types.Mixed] as unknown as IEpicIntegration[], default: [] },
        integrationWriteId: { type: String, default: null },
        // Sem padrão: `$set` por id não entra num campo nulo.
        integrationChecks: { type: Schema.Types.Mixed },
        integrationMerges: { type: [String], default: [] },
        promotionMarks: { type: Schema.Types.Mixed },
    },
    { collection: "epics", versionKey: false, timestamps: true },
)

/** Issue do GitHub sem tarefa no Opex (bloqueadora externa). */
export interface IExternalIssue {
    repo: string
    number: number
    url: string
    title: string
}

/** Liberação manual de UMA dependência (só pela interface do dono). */
export interface IDependencyException {
    reason: string
    by: string
    at: Date
}

/** Registro de auditoria "aplicada" de uma exceção, gravado junto com ela até ser entregue. */
export interface IExceptionAudit {
    /** Id do registro na auditoria: entregar duas vezes não o duplica. */
    id: string
    userId: string
    taskId: string
    at: Date
    antes: Record<string, unknown>
    depois: Record<string, unknown>
}

export interface ITaskDependency {
    /** Tarefa que fica bloqueada. */
    taskId: string
    /** Identidade da bloqueadora: `task:<id>`, `issue:<repo>#<n>` ou `deleted:<id>`. */
    blockerKey: string
    blockerTaskId: string | null
    blockerIssue: IExternalIssue | null
    /** Código e título no momento do vínculo (legível mesmo se a bloqueadora for excluída). */
    blockerLabel: string
    exception: IDependencyException | null
    /** Entrega pendente da auditoria da última decisão; `null` = nada a entregar. */
    exceptionAudit?: IExceptionAudit | null
    /**
     * Fora de uso por uma edição do grafo (`IStructurePlan.id`): ainda vai entrar ou já saiu. `taskId` e `blockerKey` apontam
     * para o próprio registro, então nenhuma tarefa a enxerga. Some quando a edição termina.
     */
    parked?: string | null
    createdAt: Date
    updatedAt: Date
}

const ExternalIssueSchema = new Schema<IExternalIssue>(
    { repo: { type: String, required: true }, number: { type: Number, required: true }, url: { type: String, required: true }, title: { type: String, default: "" } },
    { _id: false },
)

const DependencyExceptionSchema = new Schema<IDependencyException>(
    { reason: { type: String, required: true }, by: { type: String, required: true }, at: { type: Date, required: true } },
    { _id: false },
)

const TaskDependencySchema = new Schema<ITaskDependency>(
    {
        taskId: { type: String, required: true },
        blockerKey: { type: String, required: true, index: true },
        blockerTaskId: { type: String, default: null, index: true },
        blockerIssue: { type: ExternalIssueSchema, default: null },
        blockerLabel: { type: String, default: "" },
        exception: { type: DependencyExceptionSchema, default: null },
        exceptionAudit: { type: Schema.Types.Mixed, default: null },
        parked: { type: String, default: null },
    },
    { collection: "task_dependencies", versionKey: false, timestamps: true },
)
TaskDependencySchema.index({ taskId: 1, blockerKey: 1 }, { unique: true })

export interface IDeliveryPr {
    repo: string
    number: number
    url: string
    title: string
    state: "open" | "closed" | "merged"
    baseRef: string
    mergeSha: string | null
    mergedAt: Date | null
    /** Como o PR foi ligado à entrega: mesa, fecha a issue ou código da tarefa no título. */
    via: "workbench" | "closes" | "code"
}

/** Rota de uma mesa cujo PR foi mergeado, como estava na abertura dela. */
export interface IDeliveryRoute {
    repo: string
    pr: number
    epicId: string
    integrationId: string | null
    base: string
    target: string
    finalTarget: string
}

/** Commit da entrega comprovadamente contido em outra branch. */
export interface IDeliveryContainment {
    /** `null` = destino final da central. */
    integrationId: string | null
    repo: string
    branch: string
    /** Commit de merge da entrega. */
    sha: string
    /** `ancestor`: contido na branch. `consolidated`: no PR mergeado que levou a integração ao destino. */
    via: "ancestor" | "consolidated"
    pr: { number: number; url: string; mergedAt: Date | null } | null
    at: Date
}

/**
 * Fatos da rota e da incorporação (OPE-289). Ficam fora de `prs`, que é regravado inteiro a cada consulta ao GitHub.
 */
export interface IDeliveryEvidence {
    routes: IDeliveryRoute[]
    contained: IDeliveryContainment[]
    /** Branch (`<repo>:<branch>`) → última ponta em que o commit não estava: só a ponta nova é consultada de novo. */
    misses: { branch: string; sha: string; head: string }[]
    /** Última conferência do commit na branch de integração (`head: null` = a branch não existe). `ok: false` = ele saiu dela. */
    presence?: { integrationId: string; sha: string; head: string | null; ok: boolean; observation?: string }[]
    error: string | null
}

export interface ITaskDelivery {
    /** `task:<id>` ou `issue:<repo>#<n>` (a mesma identidade de `ITaskDependency.blockerKey`). */
    key: string
    prs: IDeliveryPr[]
    /** Branch padrão do repositório (usada quando não há central). */
    defaultBranch: string | null
    /** Estado da issue na última consulta (só bloqueadora externa). */
    issueState: "open" | "closed" | null
    issueStateReason: string | null
    checkedAt: Date | null
    error: string | null
    evidence?: IDeliveryEvidence | null
    /** Sobe a cada gravação de fatos: quem leu uma versão antiga recalcula (`saveDelivery`). */
    revision?: number
    /** Reserva feita antes da leitura das pontas. Só a conferência mais recente pode gravar. */
    observation?: string
    updatedAt: Date
}

const DeliveryPrSchema = new Schema<IDeliveryPr>(
    {
        repo: { type: String, required: true },
        number: { type: Number, required: true },
        url: { type: String, required: true },
        title: { type: String, default: "" },
        state: { type: String, required: true },
        baseRef: { type: String, default: "" },
        mergeSha: { type: String, default: null },
        mergedAt: { type: Date, default: null },
        via: { type: String, required: true },
    },
    { _id: false },
)

const TaskDeliverySchema = new Schema<ITaskDelivery>(
    {
        key: { type: String, required: true, unique: true },
        prs: { type: [DeliveryPrSchema], default: [] },
        defaultBranch: { type: String, default: null },
        issueState: { type: String, default: null },
        issueStateReason: { type: String, default: null },
        checkedAt: { type: Date, default: null },
        error: { type: String, default: null },
        evidence: { type: Schema.Types.Mixed, default: null },
        revision: { type: Number },
        observation: { type: String },
    },
    { collection: "task_deliveries", versionKey: false, timestamps: true },
)

export type RelationKind = "sub_issue" | "blocked_by"
export type RelationSyncStatus = "synced" | "pending" | "error" | "divergent"

export interface ITaskRelationSync {
    /** `sub_issue:<filha>-><raiz>` ou `blocked_by:<bloqueada>-><blockerKey>`. */
    key: string
    kind: RelationKind
    /** Filha (sub_issue) ou bloqueada (blocked_by). */
    taskId: string
    /** Raiz (sub_issue: `task:<id>`) ou bloqueadora (blocked_by). */
    targetKey: string
    targetLabel: string
    /** Como a relação deve ficar no GitHub. */
    desired: "present" | "absent"
    status: RelationSyncStatus
    /** Só em `divergent`: falta no GitHub ou só existe lá. */
    divergence: "missing_on_github" | "extra_on_github" | null
    /** Issues gravadas para desfazer a relação mesmo depois de a tarefa ser excluída. */
    issue: { repo: string; number: number } | null
    targetIssue: { repo: string; number: number } | null
    error: string | null
    attempts: number
    nextAttemptAt: Date | null
    syncedAt: Date | null
    createdAt: Date
    updatedAt: Date
}

const IssueRefSchema = new Schema<{ repo: string; number: number }>({ repo: { type: String, required: true }, number: { type: Number, required: true } }, { _id: false })

const TaskRelationSyncSchema = new Schema<ITaskRelationSync>(
    {
        key: { type: String, required: true, unique: true },
        kind: { type: String, required: true },
        taskId: { type: String, required: true, index: true },
        targetKey: { type: String, required: true, index: true },
        targetLabel: { type: String, default: "" },
        desired: { type: String, required: true },
        status: { type: String, required: true, index: true },
        divergence: { type: String, default: null },
        issue: { type: IssueRefSchema, default: null },
        targetIssue: { type: IssueRefSchema, default: null },
        error: { type: String, default: null },
        attempts: { type: Number, default: 0 },
        nextAttemptAt: { type: Date, default: null },
        syncedAt: { type: Date, default: null },
    },
    { collection: "task_relation_sync", versionKey: false, timestamps: true },
)

export type EpicOperationStatus = "running" | "done" | "failed"
export type EpicOperationItemStatus = "pending" | "done" | "failed"

export interface IEpicOperationItem {
    key: string
    label: string
    status: EpicOperationItemStatus
    /** Tarefa criada ou vinculada pelo item. */
    taskId: string | null
    /** A chamada que cria a issue começou (uma nova tentativa procura a issue antes de criar outra). */
    startedAt: Date | null
    error: string | null
    /** Tarefa nova que só cabe depois das remoções da mesma edição: nasce depois delas, já com todos os bloqueios. */
    afterLinks?: boolean
}

/** Dependência como estava quando o plano foi feito (recriada ou com outra exceção, já não é a mesma). */
export interface IStructureLink {
    id: string
    blockerKey: string
    label: string
    exceptionAt: number | null
}

/** Uma gravação da edição estrutural, na ordem em que entra no banco. */
export type IStructureStep =
    | { type: "add" | "remove"; taskId: string; dependencyId: string; blocker: Pick<ITaskDependency, "blockerKey" | "blockerTaskId" | "blockerIssue" | "blockerLabel"> }
    | { type: "join"; taskId: string; from: string | null; order: number }

/** Plano guardado antes da primeira gravação: a retomada confere o que já entrou e entrega os efeitos que faltarem. */
interface StructurePlanBase {
    /** Marca as gravações deste plano nos próprios documentos (`parked` e `structurePlans`). */
    id: string
    at: Date
    tasks: { id: string; code: string; epicId: string | null; links: IStructureLink[]; auditId: string }[]
    steps: IStructureStep[]
}

/**
 * `ready`: as gravações podem ter começado. `written`: todas entraram; faltam só os efeitos (GitHub, auditoria, eventos).
 * `conflict`: recusada, com os efeitos já entregues; falta só apagar as provas e devolver o motivo original (`refusal`).
 */
export type IStructurePlan = StructurePlanBase & ({ stage: "planned" | "ready" | "written" } | { stage: "conflict"; refusal: { status: number; message: string; code?: string } })

export interface IEpicOperation {
    /** Chave de idempotência gerada pelo assistente. */
    key: string
    kind: "create" | "convert" | "structure" | "proposals"
    status: EpicOperationStatus
    /** Pedido validado, para retomar exatamente o que foi revisado. */
    payload: unknown
    epicTaskId: string | null
    items: IEpicOperationItem[]
    error: string | null
    actorId: string
    /** Só na edição estrutural, depois de conferida. */
    structure?: IStructurePlan | null
    /** Processo que está executando; vencido, a operação pode ser retomada. */
    leaseUntil: Date | null
    createdAt: Date
    updatedAt: Date
}

const EpicOperationItemSchema = new Schema<IEpicOperationItem>(
    {
        key: { type: String, required: true },
        label: { type: String, default: "" },
        status: { type: String, default: "pending" },
        taskId: { type: String, default: null },
        startedAt: { type: Date, default: null },
        error: { type: String, default: null },
        afterLinks: { type: Boolean, default: false },
    },
    { _id: false },
)

const EpicOperationSchema = new Schema<IEpicOperation>(
    {
        key: { type: String, required: true, unique: true },
        kind: { type: String, required: true },
        status: { type: String, required: true },
        payload: { type: Schema.Types.Mixed, required: true },
        epicTaskId: { type: String, default: null, index: true },
        items: { type: [EpicOperationItemSchema], default: [] },
        error: { type: String, default: null },
        actorId: { type: String, required: true },
        structure: { type: Schema.Types.Mixed, default: null },
        leaseUntil: { type: Date, default: null },
    },
    { collection: "epic_operations", versionKey: false, timestamps: true, minimize: false },
)

export interface IEpicLock {
    _id: string
    holder: string
    expiresAt: Date
}

const EpicLockSchema = new Schema<IEpicLock>(
    { _id: { type: String, required: true }, holder: { type: String, required: true }, expiresAt: { type: Date, required: true } },
    { collection: "epic_locks", versionKey: false },
)

if (process.env.NODE_ENV === "development") {
    for (const name of ["Epic", "TaskDependency", "TaskDelivery", "TaskRelationSync", "EpicOperation", "EpicLock"]) delete models[name]
}

export const Epic: Model<IEpic> = (models.Epic as Model<IEpic>) || model<IEpic>("Epic", EpicSchema)
export const TaskDependency: Model<ITaskDependency> = (models.TaskDependency as Model<ITaskDependency>) || model<ITaskDependency>("TaskDependency", TaskDependencySchema)
export const TaskDelivery: Model<ITaskDelivery> = (models.TaskDelivery as Model<ITaskDelivery>) || model<ITaskDelivery>("TaskDelivery", TaskDeliverySchema)
export const TaskRelationSync: Model<ITaskRelationSync> = (models.TaskRelationSync as Model<ITaskRelationSync>) || model<ITaskRelationSync>("TaskRelationSync", TaskRelationSyncSchema)
export const EpicOperation: Model<IEpicOperation> = (models.EpicOperation as Model<IEpicOperation>) || model<IEpicOperation>("EpicOperation", EpicOperationSchema)
export const EpicLock: Model<IEpicLock> = (models.EpicLock as Model<IEpicLock>) || model<IEpicLock>("EpicLock", EpicLockSchema)
