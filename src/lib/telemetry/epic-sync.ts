import type { SyncResultDto } from "@/features/epics/branches/types"
import { telemetry } from "./server"

/**
 * Pedidos de sincronização da branch de um épico (OPE-290), pela resposta que a pessoa recebeu. É diferente do resultado da
 * operação (`epics.sync.run`, contado uma vez quando ela termina): um pedido que virou PR ainda não atualizou a branch.
 * Contador próprio, e não operações do catálogo: cada uma delas ocupa 11 das 500 séries do processo.
 */
const RESULTS = ["synced", "pull_open", "up_to_date", "error"] as const

const countRequest = telemetry.counter("opex_epic_sync_requests_total")

export async function measureSyncRequest(run: () => Promise<SyncResultDto>): Promise<SyncResultDto> {
    const { enabled, sampleRate } = telemetry.settings()
    const sampled = enabled && Math.random() < sampleRate
    let result: (typeof RESULTS)[number] = "error"
    try {
        const response = await run()
        result = response.outcome
        return response
    } finally {
        // Os resultados nascem juntos: sem o zero inicial, o Prometheus não vê o primeiro como aumento.
        if (sampled) for (const item of RESULTS) countRequest({ result: item }, item === result ? 1 : 0)
    }
}
