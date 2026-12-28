import { randomUUID } from "node:crypto"
import { DomainError } from "@/lib/api/route"
import { EpicPromotion, type IEpicPromotion, type PromotionMark } from "@/lib/db/models/EpicPromotion"
import { countPromotionStep, samplePromotion } from "@/lib/telemetry/epic-promotion"
import { PROMOTION_ERROR } from "../../promotion/constants"
import { allDelivered } from "../../promotion/rules"
import type { PromotionContext } from "./context"

/** Registro da entrega final: criação única, reserva com prazo e marcos atômicos (OPE-291). */

export type PromotionDoc = IEpicPromotion & { _id: unknown }

/** Maior que a soma das consultas de um passo; renovada antes de cada escrita no GitHub. */
const LEASE_MS = 3 * 60_000

const isDuplicate = (error: unknown) => typeof error === "object" && error !== null && (error as { code?: unknown }).code === 11000

const findOpen = async (integrationId: string) => (await EpicPromotion.findOne({ integrationId, status: "open" }).lean()) as PromotionDoc | null

export const latestDelivered = async (integrationId: string) => (await EpicPromotion.findOne({ integrationId, status: "delivered" }).sort({ createdAt: -1 }).lean()) as PromotionDoc | null

/** A entrega em curso ou, com tudo entregue e nada novo na branch, a última encerrada. */
export async function currentPromotion(context: Pick<PromotionContext, "integration" | "children">): Promise<PromotionDoc | null> {
    return (await findOpen(context.integration.id)) ?? (allDelivered(context.children) ? await latestDelivered(context.integration.id) : null)
}

export async function ensurePromotion(context: PromotionContext): Promise<PromotionDoc> {
    const known = await currentPromotion(context)
    if (known) return known
    const { epicId, projectId, integration, cycle, repo, target } = context
    try {
        const created = await EpicPromotion.create({ epicId, projectId, integrationId: integration.id, cycle, repo, branch: integration.branch, target, status: "open", sampled: samplePromotion() })
        return (await EpicPromotion.findById(created._id).lean()) as PromotionDoc
    } catch (error) {
        // Outra tela criou a mesma entrega neste instante.
        const other = isDuplicate(error) ? await findOpen(integration.id) : null
        if (other) return other
        throw error
    }
}

const busy = () => new DomainError(409, "Outra ação nesta entrega está em andamento. Tente de novo em instantes.", PROMOTION_ERROR.busy)

export interface HeldPromotion {
    /** Cópia local, atualizada a cada gravação. */
    doc: PromotionDoc
    /** Grava só enquanto a reserva é desta ação. */
    save: (fields: Partial<IEpicPromotion>) => Promise<void>
    /** Renova a reserva. Chame antes de cada escrita no GitHub: uma ação que perdeu a vez não pode mais agir. */
    renew: () => Promise<void>
    /** Marco contado uma única vez, mesmo com duas instâncias. */
    mark: (step: PromotionMark) => Promise<boolean>
}

/** Uma ação por entrega de cada vez, inclusive entre processos. */
export async function withPromotion<T>(promotion: PromotionDoc, run: (held: HeldPromotion) => Promise<T>): Promise<T> {
    const id = randomUUID()
    const _id = promotion._id as string
    const now = Date.now()
    const lease = (from: number) => ({ id, until: new Date(from + LEASE_MS) })
    const taken = await EpicPromotion.updateOne({ _id, $or: [{ lease: null }, { "lease.until": { $lte: new Date(now) } }] }, { $set: { lease: lease(now) } })
    if (!taken.matchedCount) throw busy()
    try {
        const doc = (await EpicPromotion.findById(_id).lean()) as PromotionDoc
        const save = async (fields: Partial<IEpicPromotion>) => {
            const saved = await EpicPromotion.updateOne({ _id, "lease.id": id }, { $set: fields })
            if (!saved.matchedCount) throw busy()
            Object.assign(doc, fields)
        }
        return await run({
            doc,
            save,
            renew: () => save({ lease: lease(Date.now()) }),
            mark: async (step) => {
                const at = new Date()
                const marked = await EpicPromotion.updateOne({ _id, [`marks.${step}`]: null }, { $set: { [`marks.${step}`]: at } })
                if (!marked.modifiedCount) return false
                doc.marks = { ...doc.marks, [step]: at }
                countPromotionStep(doc.sampled, step)
                return true
            },
        })
    } finally {
        await EpicPromotion.updateOne({ _id, "lease.id": id }, { $set: { lease: null } })
    }
}
