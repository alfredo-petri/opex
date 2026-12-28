import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { workbenchModelSchema } from "@/features/agentic/schemas"
import { getEpicModels, setEpicModel } from "@/features/epics/server/models"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/models — modelo de cada etapa das mesas do épico, com o valor herdado e a origem. */
export const GET = withRoute<{ id: string }>(async ({ params }) => ok(await getEpicModels(params.id)))

/** PUT /api/epics/[id]/models — troca uma etapa (`model: null` volta a herdar da central). */
export const PUT = withRoute<{ id: string }>(async ({ req, params }) => {
    const body = await parseBody(req, workbenchModelSchema)
    if (!body.ok) return body.response
    return ok(await setEpicModel(params.id, body.data, getLocalUser().id))
})
