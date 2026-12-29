import { Schema, model, models, type Model, type Types } from "mongoose"
import type { EncryptedSecret } from "@/lib/crypto/secretBox"

/**
 * Sincronização e ambiente de teste das branches de épico (OPE-290), ver `aicontext/modules/epics.md`:
 * - `epic_branch_syncs`: cada sincronização do destino final para a branch do épico; uma aberta por repositório e branch;
 * - `epic_environments`: o ambiente de teste consolidado de cada repositório do épico.
 */

export type EpicSyncStatus = "running" | "pull_open" | "done" | "failed" | "cancelled"

export interface IEpicSyncPull {
    number: number
    url: string
    /** Branch auxiliar de onde o PR sai; nunca é a branch final. */
    head: string
}

export interface IEpicBranchSync {
    _id: Types.ObjectId
    /** `repo#branch` enquanto a operação está aberta; `null` depois (o índice único só vê as abertas). */
    openKey: string | null
    epicId: string
    projectId: string
    integrationId: string
    repo: string
    /** Branch do épico: a única que a operação grava. */
    branch: string
    finalBranch: string
    /** Commit do destino final conferido na revisão. */
    sourceSha: string
    /** Commit da branch do épico conferido na revisão. */
    targetSha: string
    status: EpicSyncStatus
    pull: IEpicSyncPull | null
    /** Arquivos em conflito; `null` = não foi possível listar. */
    conflicts: string[] | null
    /** Commit da branch do épico depois da sincronização. */
    resultSha: string | null
    message: string | null
    /** Pedido que está decidindo a operação agora; vale por `SYNC_GRACE_MS` a partir de `updatedAt`. */
    holder: string | null
    by: string
    startedAt: Date
    updatedAt: Date
    endedAt: Date | null
}

const EpicBranchSyncSchema = new Schema<IEpicBranchSync>(
    {
        openKey: { type: String, default: null },
        epicId: { type: String, required: true },
        projectId: { type: String, required: true },
        integrationId: { type: String, required: true },
        repo: { type: String, required: true },
        branch: { type: String, required: true },
        finalBranch: { type: String, required: true },
        sourceSha: { type: String, required: true },
        targetSha: { type: String, required: true },
        status: { type: String, required: true, default: "running" },
        pull: { type: Schema.Types.Mixed, default: null },
        conflicts: { type: Schema.Types.Mixed, default: null },
        resultSha: { type: String, default: null },
        message: { type: String, default: null },
        holder: { type: String, default: null },
        by: { type: String, required: true },
        startedAt: { type: Date, required: true },
        updatedAt: { type: Date, required: true },
        endedAt: { type: Date, default: null },
    },
    { collection: "epic_branch_syncs", versionKey: false },
)
EpicBranchSyncSchema.index({ openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: "string" } } })
EpicBranchSyncSchema.index({ epicId: 1, projectId: 1, startedAt: -1 })

export type EpicEnvironmentStatus = "idle" | "queued" | "preparing" | "checking" | "building" | "starting" | "running" | "failed" | "stopping" | "stopped"

export interface IEpicEnvironmentDelivery {
    taskId: string
    code: string
    title: string
}

/** O que uma publicação leva, fixado no início dela. */
export interface IEpicEnvironmentVersion {
    /** A mesma para todos os repositórios publicados juntos. */
    publicationId: string
    sha: string
    branch: string
    /** Entregas comprovadas neste commit. */
    deliveries: IEpicEnvironmentDelivery[]
    /** Entregas do épico neste repositório que ainda não estão no commit. */
    pending: IEpicEnvironmentDelivery[]
    by: string
    at: Date
    /** Publicação de telemetria desta versão (OPE-293): a credencial dela só vale enquanto a versão estiver em `published`. */
    telemetry?: string | null
    /** "Parar de receber": gravado aqui para valer junto com a versão no ar. */
    telemetryRevokedAt?: Date | null
    /** Quando passou no teste de saúde. */
    liveAt?: Date
}

export interface IEpicEnvironmentVariable {
    key: string
    value: EncryptedSecret
}

export interface IEpicEnvironment {
    _id: Types.ObjectId
    epicId: string
    projectId: string
    repo: string
    status: EpicEnvironmentStatus
    /** Tentativa em curso: gravação de outra tentativa é descartada. */
    attempt: string | null
    /** Versão que a tentativa em curso está publicando. */
    target: IEpicEnvironmentVersion | null
    /** Versão no ar. Só muda quando a nova responde ao teste de saúde. */
    published: IEpicEnvironmentVersion | null
    /** O container trocou, mas a versão nova não respondeu: não há versão no ar. */
    offline: boolean
    /** Última vez em que a versão no ar trocou ou saiu. */
    airChangedAt: Date | null
    /** Reserva de quem vai trocar, tirar ou revogar a versão no ar (OPE-293): enquanto vale, nenhum lote de telemetria é gravado. */
    telemetryHold: { token: string; until: Date } | null
    method: "local" | "github"
    port: number | null
    previewHost: string | null
    composeProject: string | null
    composeFile: string
    /** Pasta da versão no ar: nenhuma publicação altera os arquivos dela. */
    worktreePath: string | null
    /** Pasta da versão em publicação; vira a `worktreePath` quando os containers trocam. */
    candidatePath: string | null
    /** Pastas que saíram de uso e ainda não foram apagadas do servidor. */
    retiredPaths: string[]
    /** Servidor (conta, endereço e chave) em que o ambiente está: todos os comandos dele vão para lá. */
    destination: string | null
    /** Checkout principal da central no servidor. */
    directory: string | null
    helperBranch: string | null
    variables: IEpicEnvironmentVariable[]
    /** Muda a cada gravação das variáveis. */
    variablesRevision: string | null
    /** Variáveis que apontam para o banco, quando o nome não basta para reconhecê-las. */
    databaseKeys: string[]
    noDatabase: boolean
    noProduction: boolean
    /** Receber telemetria (OPE-293): a última escolha, sugerida na próxima publicação. */
    telemetry: boolean
    /** Último commit visto na branch do épico. */
    latestSha: string | null
    latestAt: Date | null
    /** Nomes de variáveis iguais às da produção, avisados na última conferência. */
    warnings: string[]
    message: string | null
    /**
     * Posse da operação e até quando ela vale; vencida, outro processo retoma. É outra a cada publicação, retomada e
     * encerramento, e toda gravação a exige: quem a perdeu não grava nem manda comandos, mesmo com a mesma tentativa.
     */
    holder: string | null
    leaseUntil: Date | null
    /** O comando do build já foi enviado ao host nesta tentativa. */
    buildSent: boolean
    /** Encerrar também apaga os volumes de teste. */
    removeVolumes: boolean
    createdAt: Date
    updatedAt: Date
}

const EpicEnvironmentSchema = new Schema<IEpicEnvironment>(
    {
        epicId: { type: String, required: true },
        projectId: { type: String, required: true },
        repo: { type: String, required: true },
        status: { type: String, required: true, default: "idle", index: true },
        attempt: { type: String, default: null },
        target: { type: Schema.Types.Mixed, default: null },
        published: { type: Schema.Types.Mixed, default: null },
        offline: { type: Boolean, default: false },
        airChangedAt: { type: Date, default: null },
        telemetryHold: { type: Schema.Types.Mixed, default: null },
        method: { type: String, default: "local" },
        port: { type: Number, default: null },
        previewHost: { type: String, default: null },
        composeProject: { type: String, default: null },
        composeFile: { type: String, default: "" },
        worktreePath: { type: String, default: null },
        candidatePath: { type: String, default: null },
        retiredPaths: { type: [String], default: [] },
        destination: { type: String, default: null },
        directory: { type: String, default: null },
        helperBranch: { type: String, default: null },
        variables: { type: [Schema.Types.Mixed] as unknown as IEpicEnvironmentVariable[], default: [] },
        variablesRevision: { type: String, default: null },
        databaseKeys: { type: [String], default: [] },
        noDatabase: { type: Boolean, default: false },
        noProduction: { type: Boolean, default: false },
        telemetry: { type: Boolean, default: false },
        latestSha: { type: String, default: null },
        latestAt: { type: Date, default: null },
        warnings: { type: [String], default: [] },
        message: { type: String, default: null },
        holder: { type: String, default: null },
        leaseUntil: { type: Date, default: null },
        buildSent: { type: Boolean, default: false },
        removeVolumes: { type: Boolean, default: false },
    },
    { collection: "epic_environments", versionKey: false, timestamps: true, minimize: false },
)
EpicEnvironmentSchema.index({ epicId: 1, projectId: 1 }, { unique: true })
EpicEnvironmentSchema.index({ port: 1 }, { unique: true, partialFilterExpression: { port: { $type: "number" } } })

export const EpicBranchSync: Model<IEpicBranchSync> = (models.EpicBranchSync as Model<IEpicBranchSync>) ?? model<IEpicBranchSync>("EpicBranchSync", EpicBranchSyncSchema)
export const EpicEnvironment: Model<IEpicEnvironment> = (models.EpicEnvironment as Model<IEpicEnvironment>) ?? model<IEpicEnvironment>("EpicEnvironment", EpicEnvironmentSchema)
