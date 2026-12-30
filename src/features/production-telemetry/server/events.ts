import { OBSERVABILITY_UPDATED_EVENT } from "@/features/observability/constants"
import { ProductionTelemetrySource } from "@/lib/db/models/ProductionTelemetry"
import { publishAppEvent } from "@/lib/pusher/channels"

const NOTIFY_EVERY_MS = 60_000

export const notifyTelemetry = (project: string) => publishAppEvent(OBSERVABILITY_UPDATED_EVENT, { project, part: "telemetry" })

/** Avisa a tela no máximo uma vez por minuto, somando os processos. */
export async function notifyReception(project: string, now: Date): Promise<void> {
    const claimed = await ProductionTelemetrySource.updateOne({ _id: project, $or: [{ notifiedAt: null }, { notifiedAt: { $lte: new Date(Number(now) - NOTIFY_EVERY_MS) } }] }, { $set: { notifiedAt: now } })
    if (claimed.matchedCount) await notifyTelemetry(project)
}
