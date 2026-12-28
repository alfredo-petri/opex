import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { promotionActionSchema } from "@/features/epics/promotion/schemas"
import { cleanupPromotion } from "@/features/epics/server/promotion/cleanup"
import { approvePromotion, mergePromotion } from "@/features/epics/server/promotion/merge"
import { openPromotion } from "@/features/epics/server/promotion/open"
import { getEpicPromotions } from "@/features/epics/server/promotion/view"
import { checkPromotion } from "@/features/epics/server/promotion/watch"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** POST /api/epics/[id]/promotions/[projectId] — conferir, abrir ou reabrir o PR, aprovar o conteúdo, fazer o merge ou apagar a branch. */
export const POST = withRoute<{ id: string; projectId: string }>(async ({ req, params: { id, projectId } }) => {
    const body = await parseBody(req, promotionActionSchema)
    if (!body.ok) return body.response
    const { data } = body
    const actorId = getLocalUser().id
    if (data.action === "check") await checkPromotion(id, projectId)
    else if (data.action === "approve") await approvePromotion(id, projectId, data, actorId)
    else if (data.action === "merge") await mergePromotion(id, projectId, data, actorId)
    else if (data.action === "cleanup") await cleanupPromotion(id, projectId, data, actorId)
    else await openPromotion(id, projectId, data, actorId)
    return ok(await getEpicPromotions(id))
})
