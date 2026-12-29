import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { revokeTelemetrySchema } from "@/features/epics/branches/schemas"
import { revokeTelemetry } from "@/features/epics/telemetry/server/credential"
import { getEnvironmentTelemetry } from "@/features/epics/telemetry/server/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { id: string; projectId: string }

/** GET /api/epics/[id]/branches/[projectId]/environment/telemetry — situação da coleta da versão no ar (OPE-293). */
export const GET = withRoute<Params>(async ({ params }) => ok(await getEnvironmentTelemetry(params.id, params.projectId)))

/** DELETE /api/epics/[id]/branches/[projectId]/environment/telemetry — para de receber, sem derrubar o ambiente. */
export const DELETE = withRoute<Params>(async ({ req, params }) => {
    const body = await parseBody(req, revokeTelemetrySchema)
    if (!body.ok) return body.response
    await revokeTelemetry(params.id, params.projectId, body.data.publicationId, getLocalUser().id)
    return ok(await getEnvironmentTelemetry(params.id, params.projectId))
})
