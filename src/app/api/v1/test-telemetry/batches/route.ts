import { fail, ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { BatchRefused, TELEMETRY_ERRORS } from "@/features/epics/telemetry/contract"
import { ingestBatch } from "@/features/epics/telemetry/server/ingest"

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
        const { code, message, details, retryAfterSeconds } = error
        const response = fail(TELEMETRY_ERRORS[code].status, message, code, details.length ? details : undefined)
        if (retryAfterSeconds !== null) response.headers.set("Retry-After", String(retryAfterSeconds))
        return response
    }
})
