import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { stopEnvironmentSchema } from "@/features/epics/branches/schemas"
import { stopEnvironment } from "@/features/epics/server/environment/teardown"
import { getEpicBranches } from "@/features/epics/server/environment/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** DELETE /api/epics/[id]/branches/[projectId]/environment — encerra o ambiente de teste (também cancela a publicação em curso). */
export const DELETE = withRoute<{ id: string; projectId: string }>(async ({ req, params }) => {
    const body = await parseBody(req, stopEnvironmentSchema)
    if (!body.ok) return body.response
    await stopEnvironment(params.id, params.projectId, body.data, getLocalUser().id)
    return ok(await getEpicBranches(params.id))
})
