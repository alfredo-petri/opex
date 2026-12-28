import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { environmentVariablesSchema } from "@/features/epics/branches/schemas"
import { saveEnvironmentVariables } from "@/features/epics/server/environment/variables"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** PUT /api/epics/[id]/branches/[projectId]/variables — variáveis do ambiente de teste (a resposta só traz os nomes). */
export const PUT = withRoute<{ id: string; projectId: string }>(async ({ req, params }) => {
    const body = await parseBody(req, environmentVariablesSchema)
    if (!body.ok) return body.response
    return ok(await saveEnvironmentVariables(params.id, params.projectId, body.data, getLocalUser().id))
})
