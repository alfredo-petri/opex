import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { revealVariableSchema } from "@/features/epics/branches/schemas"
import { revealEnvironmentVariable } from "@/features/epics/server/environment/variables"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** POST /api/epics/[id]/branches/[projectId]/variables/reveal — "Visualizar" do dono: fora de cache e auditado só com o nome. */
export const POST = withRoute<{ id: string; projectId: string }>(async ({ req, params }) => {
    const body = await parseBody(req, revealVariableSchema)
    if (!body.ok) return body.response
    return ok(await revealEnvironmentVariable(params.id, params.projectId, body.data.key, getLocalUser().id), { headers: { "Cache-Control": "no-store" } })
})
