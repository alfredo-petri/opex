import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { configureIntegrationSchema, integrationActionSchema } from "@/features/epics/integration/schemas"
import { checkEpicIntegration, configureIntegration, listIntegrationBranches, previewIntegration } from "@/features/epics/server/integration/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

type Params = { id: string; projectId: string }

/** PUT /api/epics/[id]/integrations/[projectId] — herda da central, usa uma branch existente ou cria uma. */
export const PUT = withRoute<Params>(async ({ req, params }) => {
    const body = await parseBody(req, configureIntegrationSchema)
    if (!body.ok) return body.response
    return ok(await configureIntegration(params.id, params.projectId, body.data, getLocalUser().id))
})

/** POST /api/epics/[id]/integrations/[projectId] — prévia da mudança, "Conferir agora" ou busca de branches. */
export const POST = withRoute<Params>(async ({ req, params }) => {
    const body = await parseBody(req, integrationActionSchema)
    if (!body.ok) return body.response
    const { data } = body
    if (data.action === "check") return ok(await checkEpicIntegration(params.id, params.projectId))
    if (data.action === "branches") return ok(await listIntegrationBranches(params.id, params.projectId, data.search))
    return ok(await previewIntegration(params.id, params.projectId, { choice: data.choice, current: data.current }))
})
