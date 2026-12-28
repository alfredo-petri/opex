import { randomUUID } from "node:crypto"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral, AgenticWorkbench, type IAgenticWorkbench } from "@/lib/db/models/Agentic"

// A autorização de inserir não expira entre a gravação da central e a da mesa.
// A exclusão disputa o mesmo documento e só pode começar sem titular.
export async function insertInCentral<T>(centralId: string, insert: () => Promise<T>): Promise<T> {
    const openingId = randomUUID()
    const claim = await AgenticCentral.updateOne({ _id: centralId, deletion: null, openingId: null }, { $set: { openingId } })
    if (!claim.matchedCount) throw new DomainError(409, "A central está em exclusão ou abrindo outra mesa. Atualize antes de tentar novamente.", "CENTRAL_BUSY")
    try {
        return await insert()
    } finally {
        await AgenticCentral.updateOne({ _id: centralId, openingId }, { $set: { openingId: null } })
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
