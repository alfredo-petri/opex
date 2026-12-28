import { AgenticCentral, AgenticWorkbench, type IAgenticWorkbench } from "@/lib/db/models/Agentic"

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
