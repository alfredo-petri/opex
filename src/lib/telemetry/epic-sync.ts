import type { IEpicBranchSync } from "@/lib/db/models/EpicBranches"
import type { SyncResultDto } from "@/features/epics/branches/types"
import { telemetry } from "./server"

/**
 * Sincronização da branch de um épico (OPE-290), em duas medidas: o **pedido**, pela resposta que a pessoa recebeu, e a
 * **operação**, do começo gravado no banco até o resultado final, que pode chegar dias depois e em outro processo. O catálogo
 * (`epics.sync.run`) só conta o resultado: ele mede do início ao fim no mesmo processo. Métricas próprias, e não operações do
 * catálogo: cada uma delas ocupa 11 das 500 séries do processo.
 */
const RESULTS = ["synced", "pull_open", "up_to_date", "error"] as const

const countRequest = telemetry.counter("opex_epic_sync_requests_total")
const requestSeconds = telemetry.histogram("opex_epic_sync_request_duration_seconds", { help: "Tempo de cada pedido de Sincronizar ou Concluir, em segundos" })
/** Do merge direto, em segundos, ao PR que espera dias pela pessoa. */
const OPERATION_LIMITS = [1, 2.5, 5, 10, 30, 60, 300, 1_800, 3_600, 21_600, 86_400, 604_800]
const operationSeconds = telemetry.histogram("opex_epic_sync_duration_seconds", { help: "Tempo da sincronização, do começo ao resultado final, em segundos", limits: OPERATION_LIMITS })

const isSampled = () => {
    const { enabled, sampleRate } = telemetry.settings()
    return enabled && Math.random() < sampleRate
}

export async function measureSyncRequest(run: () => Promise<SyncResultDto>): Promise<SyncResultDto> {
    const sampled = isSampled()
    const startedAt = performance.now()
    let result: (typeof RESULTS)[number] = "error"
    try {
        const response = await run()
        result = response.outcome
        return response
    } finally {
        if (sampled) {
            // Os resultados nascem juntos: sem o zero inicial, o Prometheus não vê o primeiro como aumento.
            for (const item of RESULTS) countRequest({ result: item }, item === result ? 1 : 0)
            requestSeconds({ result }, (performance.now() - startedAt) / 1000)
        }
    }
}

/** `mode`: o merge direto leva segundos; o PR inclui a espera da pessoa. */
export function measureSyncOperation({ startedAt, pull }: Pick<IEpicBranchSync, "startedAt" | "pull">, result: "done" | "failed" | "cancelled", endedAt: Date): void {
    if (isSampled()) operationSeconds({ mode: pull ? "pull" : "direct", result }, Math.max(0, endedAt.getTime() - new Date(startedAt).getTime()) / 1000)
}
