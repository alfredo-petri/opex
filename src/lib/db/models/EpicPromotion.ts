import { Schema, model, models, type Model } from "mongoose"
import type { ApprovalLoss } from "@/features/epics/promotion/constants"
import type { ComparisonSummary, PullFacts } from "@/features/epics/promotion/types"

/**
 * Entrega final de um repositório do épico (OPE-291, `aicontext/modules/epics.md`): a branch do épico levada ao destino final
 * por um PR consolidado. Há no máximo uma aberta por integração; as encerradas são o histórico dos ciclos.
 */

/** `closed`: a integração foi trocada ou aposentada antes de a entrega terminar. */
export type PromotionStatus = "open" | "delivered" | "closed"

export interface IPromotionApproval {
    prNumber: number
    headSha: string
    target: string
    /** Tarefas incluídas quando o conteúdo foi aprovado. */
    children: string[]
    by: string
    at: Date
}

/** Marcos contados uma única vez na telemetria. */
export type PromotionMark = "developed" | "opened" | "reused" | "approved" | "merged" | "delivered" | "cleaned"

export interface IPromotionCleanup {
    /** `retired`: a integração já foi aposentada e a branch ainda existe (falha de rede ou interrupção). */
    state: "retired" | "done"
    /** Ponta que a pessoa mandou apagar. */
    headSha: string
    error: string | null
    by: string
    at: Date
    /** A branch está sendo apagada agora: até esse prazo, o épico não pode ser arquivado. */
    erasingUntil?: Date
}

export interface IEpicPromotion {
    epicId: string
    projectId: string
    integrationId: string
    /** Ciclo do épico em que esta entrega começou. */
    cycle: number
    repo: string
    branch: string
    target: string
    status: PromotionStatus
    /** PR desta entrega; `null` = ainda não aberto. */
    prNumber: number | null
    prUrl: string | null
    /** Última leitura do PR e da comparação no GitHub. */
    pull: PullFacts | null
    comparison: ComparisonSummary | null
    otherPulls: { number: number; url: string; baseRef: string }[]
    /** Leituras seguidas do mesmo commit sem nenhuma verificação. */
    emptyReads: number
    approval: IPromotionApproval | null
    approvalLost: ApprovalLoss | null
    /** Gravado antes do pedido de merge: um processo interrompido sabe que o merge partiu daqui. */
    mergeRequest: { headSha: string; by: string; at: Date } | null
    merge: { at: Date; sha: string | null; headSha: string; via: "opex" | "github" } | null
    cleanup: IPromotionCleanup | null
    /** Tarefas entregues, gravadas no encerramento. */
    children: string[]
    checkedAt: Date | null
    error: string | null
    /** Sem padrão nulo: cada marco é gravado sozinho (`marks.<nome>`). */
    marks?: Partial<Record<PromotionMark, Date>>
    /** Tempo já decorrido por espera (ms) e a espera em curso. */
    spent?: { owner: number; technical: number }
    waiting: { phase: "owner" | "technical"; since: Date } | null
    /** Sorteio da amostragem, feito uma vez. */
    sampled: boolean
    /** Reserva com prazo: uma ação por vez. */
    lease: { id: string; until: Date } | null
    createdAt: Date
    updatedAt: Date
}

const mixed = { type: Schema.Types.Mixed, default: null }

const EpicPromotionSchema = new Schema<IEpicPromotion>(
    {
        epicId: { type: String, required: true, index: true },
        projectId: { type: String, required: true },
        integrationId: { type: String, required: true },
        cycle: { type: Number, default: 1 },
        repo: { type: String, required: true },
        branch: { type: String, required: true },
        target: { type: String, required: true },
        status: { type: String, default: "open", index: true },
        prNumber: { type: Number, default: null },
        prUrl: { type: String, default: null },
        pull: mixed,
        comparison: mixed,
        otherPulls: { type: [Schema.Types.Mixed] as unknown as IEpicPromotion["otherPulls"], default: [] },
        emptyReads: { type: Number, default: 0 },
        approval: mixed,
        approvalLost: { type: String, default: null },
        mergeRequest: mixed,
        merge: mixed,
        cleanup: mixed,
        children: { type: [String], default: [] },
        checkedAt: { type: Date, default: null },
        error: { type: String, default: null },
        marks: { type: Schema.Types.Mixed },
        spent: { type: Schema.Types.Mixed },
        waiting: mixed,
        sampled: { type: Boolean, default: false },
        lease: mixed,
    },
    { collection: "epic_promotions", versionKey: false, timestamps: true },
)

EpicPromotionSchema.index({ integrationId: 1 }, { unique: true, partialFilterExpression: { status: "open" }, name: "one_open_promotion" })

export const EpicPromotion = (models.EpicPromotion as Model<IEpicPromotion>) || model<IEpicPromotion>("EpicPromotion", EpicPromotionSchema)
