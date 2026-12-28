import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { publishActionSchema } from "@/features/epics/branches/schemas"
import { publishEnvironments } from "@/features/epics/server/environment/publish"
import { reviewPublish } from "@/features/epics/server/environment/review"
import { getEpicBranches } from "@/features/epics/server/environment/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/branches — sincronização e ambiente de teste de cada repositório do épico. */
export const GET = withRoute<{ id: string }>(async ({ params }) => ok(await getEpicBranches(params.id)))

/** POST /api/epics/[id]/branches — revisão e publicação do ambiente de teste de um ou mais repositórios. */
export const POST = withRoute<{ id: string }>(async ({ req, params }) => {
    const body = await parseBody(req, publishActionSchema)
    if (!body.ok) return body.response
    const { data } = body
    if (data.action === "review") return ok(await reviewPublish(params.id, data.projectIds))
    return ok(await publishEnvironments(params.id, data, getLocalUser().id))
})
