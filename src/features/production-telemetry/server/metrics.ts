import type { BatchRefused } from "@/features/epics/telemetry/contract"
import { telemetry } from "@/lib/telemetry/server"

/** O que aconteceu com cada lote, em valores fixos: sem projeto, versão nem dimensão. */
const RESULTS = ["accepted", "duplicate", "pending", "refused", "unauthorized", "failed"] as const
export type IngestResult = (typeof RESULTS)[number]

const count = telemetry.counter("opex_production_telemetry_batches_total")

export function countIngest(result: IngestResult): void {
    // Os resultados nascem juntos: sem o zero inicial, o Prometheus não vê o primeiro como aumento.
    if (telemetry.settings().enabled) for (const item of RESULTS) count({ result: item }, item === result ? 1 : 0)
}

export function resultOf({ code }: BatchRefused): IngestResult {
    if (code === "UNAUTHENTICATED" || code === "SERVER_ONLY") return "unauthorized"
    if (code === "RELEASE_PENDING") return "pending"
    return code === "STORAGE_UNAVAILABLE" ? "failed" : "refused"
}
