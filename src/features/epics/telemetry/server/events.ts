import { publishAppEvent } from "@/lib/pusher/channels"
import { EpicTestPublication, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { EPIC_TELEMETRY_UPDATED_EVENT } from "../../branches/rules"

export const notifyTelemetry = (epicId: string, environmentId: string) => publishAppEvent(EPIC_TELEMETRY_UPDATED_EVENT, { epicId, environmentId })

const NOTIFY_EVERY_MS = 60_000

/** Avisa as telas quando a situação muda e, sem mudança, no máximo uma vez por minuto (somando os processos). */
export async function notifyReception(publication: Pick<IEpicTestPublication, "_id" | "epicId" | "environmentId">, situation: "received" | "refused", now: Date): Promise<void> {
    const claimed = await EpicTestPublication.updateOne(
        { _id: publication._id, $or: [{ notifiedAs: { $ne: situation } }, { notifiedAt: null }, { notifiedAt: { $lte: new Date(Number(now) - NOTIFY_EVERY_MS) } }] },
        { $set: { notifiedAs: situation, notifiedAt: now } },
    )
    if (claimed.matchedCount) await notifyTelemetry(publication.epicId, publication.environmentId)
}
