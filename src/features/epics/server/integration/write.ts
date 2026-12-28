import { randomUUID } from "node:crypto"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral } from "@/lib/db/models/Agentic"
import { Epic } from "@/lib/db/models/Epic"
import { INTEGRATION_ERROR } from "../../integration/constants"

const changed = () => new DomainError(409, "A configuração mudou. Atualize e confirme novamente.", INTEGRATION_ERROR.changed)

// Sob a trava dos vínculos, uma reserva remanescente é de um titular anterior.
// Cancele no próprio épico antes de liberar a central: a gravação atrasada e o
// cancelamento disputam o mesmo documento, inclusive em Mongo standalone.
export async function recoverIntegrationWrite(projectId: string) {
    const central = await AgenticCentral.findOne({ projectId }).select({ integrationWrite: 1, gitRevision: 1 }).lean()
    const pending = central?.integrationWrite
    if (pending) {
        await Epic.updateOne({ taskId: pending.epicId, integrationWriteId: pending.id }, { $set: { integrationWriteId: null } })
        await AgenticCentral.updateOne({ projectId, "integrationWrite.id": pending.id }, { $set: { integrationWrite: null } })
    }
    return central?.gitRevision ?? null
}

export async function withIntegrationWrite(epicId: string, projectId: string, revision: string | null, save: (id: string) => Promise<void>) {
    const id = randomUUID()
    const staged = await Epic.updateOne({ taskId: epicId }, { $set: { integrationWriteId: id } })
    if (!staged.matchedCount) throw changed()
    try {
        const held = await AgenticCentral.updateOne(
            { projectId, deletion: null, gitRevision: revision, integrationWrite: null },
            { $set: { gitRevision: id, integrationWrite: { id, epicId } } },
        )
        if (!held.matchedCount) throw changed()
        await save(id)
    } finally {
        await Epic.updateOne({ taskId: epicId, integrationWriteId: id }, { $set: { integrationWriteId: null } })
        await AgenticCentral.updateOne({ projectId, "integrationWrite.id": id }, { $set: { integrationWrite: null } })
    }
}
