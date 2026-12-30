import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { BatchRefused } from "@/features/epics/telemetry/contract"
import { refusalResponse } from "@/features/epics/telemetry/server/reception"
import { ingestProductionBatch } from "@/features/production-telemetry/server/ingest"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * POST /api/v1/production-telemetry/batches — lote de telemetria de uma aplicação em produção (OPE-294), autenticado pela credencial do
 * projeto, nunca por token de sistema nem de teste. Contrato em `src/features/production-telemetry/contract.ts`.
 */
export const POST = withRoute(async ({ req }) => {
    try {
        return ok(await ingestProductionBatch(req))
    } catch (error) {
        if (!(error instanceof BatchRefused)) throw error
        return refusalResponse(error)
    }
})
