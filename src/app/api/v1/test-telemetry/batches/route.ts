import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { BatchRefused } from "@/features/epics/telemetry/contract"
import { ingestBatch } from "@/features/epics/telemetry/server/ingest"
import { refusalResponse } from "@/features/epics/telemetry/server/reception"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * POST /api/v1/test-telemetry/batches — lote de telemetria de um ambiente de teste (OPE-293), autenticado pela credencial da
 * publicação, nunca por token de sistema. Contrato em `src/features/epics/telemetry/contract.ts`.
 */
export const POST = withRoute(async ({ req }) => {
    try {
        return ok(await ingestBatch(req))
    } catch (error) {
        if (!(error instanceof BatchRefused)) throw error
        return refusalResponse(error)
    }
})
