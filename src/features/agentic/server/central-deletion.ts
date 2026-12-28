import { Types } from "mongoose"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral, AgenticWorkbench, type IAgenticWorkbench } from "@/lib/db/models/Agentic"

// O _id único decide a disputa mesmo em Mongo standalone. Se a mesa já entrou, o
// upsert não a altera. Se o cancelamento venceu, o escritor antigo recebe E11000.
export async function recoverOpening(centralId: string) {
    const central = await AgenticCentral.findById(centralId).select({ openingId: 1, openingAt: 1, updatedAt: 1 }).lean()
    const openingId = central?.openingId
    if (!openingId || Date.now() - (central.openingAt ?? central.updatedAt).getTime() < RESERVATION_MS) return
    // Reservas anteriores usavam UUID e não sobrevivem como executores ao atualizar a versão.
    if (Types.ObjectId.isValid(openingId)) {
        await AgenticWorkbench.collection.updateOne(
            { _id: new Types.ObjectId(openingId) },
            { $setOnInsert: { taskId: `cancelled:${openingId}`, stage: "done" } },
            { upsert: true },
        )
    }
    await releaseOpening(centralId, openingId)
}

const releaseOpening = (centralId: string, openingId: string) =>
    AgenticCentral.updateOne({ _id: centralId, openingId }, { $set: { openingId: null, openingAt: null } })

export async function insertInCentral<T>(centralId: string, insert: (id: string) => Promise<T>): Promise<T> {
    const openingId = new Types.ObjectId().toHexString()
    const reserve = () => AgenticCentral.updateOne({ _id: centralId, deletion: null, openingId: null }, { $set: { openingId, openingAt: new Date() } })
    let claim = await reserve()
    if (!claim.matchedCount) {
        await recoverOpening(centralId)
        claim = await reserve()
    }
    if (!claim.matchedCount) throw new DomainError(409, "A central está em exclusão ou abrindo outra mesa. Atualize antes de tentar novamente.", "CENTRAL_BUSY")
    try {
        return await insert(openingId)
    } catch (error) {
        const duplicate = error as { code?: number; keyPattern?: { _id?: number } }
        if (duplicate.code === 11000 && duplicate.keyPattern?._id)
            throw new DomainError(409, "A abertura da mesa expirou. Atualize antes de tentar novamente.", "CENTRAL_BUSY")
        throw error
    } finally {
        await releaseOpening(centralId, openingId)
    }
}

// Só a reserva expira. A transição para limpeza e o cancelamento disputam o mesmo documento.
export const RESERVATION_MS = 90_000

export async function cancelReservation(centralId: string, id: string, expiredOnly: boolean) {
    const result = await AgenticCentral.updateOne(
        { _id: centralId, "deletion.id": id, "deletion.phase": "reserving",
            ...(expiredOnly ? { "deletion.at": { $lte: new Date(Date.now() - RESERVATION_MS) } } : {}) },
        { $set: { deletion: null } },
    )
    if (result.matchedCount) await AgenticWorkbench.updateMany({ centralId, centralDeletionId: id }, { $set: { centralDeletionId: null } })
    return Boolean(result.matchedCount)
}

export async function recoverReservation(centralId: string, id: string) {
    if (await cancelReservation(centralId, id, true)) return true
    // Uma interrupção entre o cancelamento e a liberação pode deixar marcas órfãs.
    if (await AgenticCentral.exists({ _id: centralId, "deletion.id": id })) return false
    await AgenticWorkbench.updateMany({ centralId, centralDeletionId: id }, { $set: { centralDeletionId: null } })
    return true
}

export const reservationFilter = (centralId: string, item: Pick<IAgenticWorkbench, "_id" | "completedAt">) => ({
    _id: item._id, centralId, stage: "done", completedAt: item.completedAt ?? null, centralDeletionId: null, pendingTurn: null,
})

export const reopenFilter = (doc: Pick<IAgenticWorkbench, "completedAt" | "pendingTurn">) => ({
    stage: "done", centralDeletionId: null, completedAt: doc.completedAt ?? null,
    ...(doc.pendingTurn ? { "pendingTurn.queuedAt": doc.pendingTurn.queuedAt } : { pendingTurn: null }),
})
