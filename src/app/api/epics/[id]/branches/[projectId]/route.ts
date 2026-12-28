import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { syncActionSchema } from "@/features/epics/branches/schemas"
import { compareBranches } from "@/features/epics/server/branches/compare"
import { reviewSync, startSync } from "@/features/epics/server/branches/sync"
import { cancelSync, finishSync } from "@/features/epics/server/branches/sync-pull"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** POST /api/epics/[id]/branches/[projectId] — compara as branches e conduz a sincronização do destino final para a do épico. */
export const POST = withRoute<{ id: string; projectId: string }>(async ({ req, params: { id, projectId } }) => {
    const body = await parseBody(req, syncActionSchema)
    if (!body.ok) return body.response
    const { data } = body
    const actorId = getLocalUser().id
    if (data.action === "compare") return ok(await compareBranches(id, projectId))
    if (data.action === "review") return ok(await reviewSync(id, projectId))
    if (data.action === "start") return ok(await startSync(id, projectId, data.token, actorId))
    if (data.action === "finish") return ok(await finishSync(id, projectId, actorId))
    await cancelSync(id, projectId, actorId)
    return ok({ cancelled: true })
})
