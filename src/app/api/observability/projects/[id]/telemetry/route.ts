import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { requireAdminSession } from "@/features/auth/server/context"
import { credentialChangeSchema } from "@/features/production-telemetry/schemas"
import { issueCredential, revokeCredential } from "@/features/production-telemetry/server/credential"
import { getProductionTelemetry } from "@/features/production-telemetry/server/view"
import { getLocalUser } from "@/lib/local-user"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/observability/projects/:id/telemetry — situação da telemetria detalhada de produção. */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => {
    await requireAdminSession(req)
    return ok(await getProductionTelemetry(params.id))
})

/** POST — gera a credencial, ou outra no lugar da atual. O valor só sai nesta resposta. */
export const POST = withRoute<{ id: string }>(async ({ req, params }) => {
    await requireAdminSession(req)
    const body = await parseBody(req, credentialChangeSchema)
    if (!body.ok) return body.response
    return ok(await issueCredential(params.id, body.data.revision, getLocalUser().id), { headers: { "Cache-Control": "no-store" } })
})

/** DELETE — revoga na hora. */
export const DELETE = withRoute<{ id: string }>(async ({ req, params }) => {
    await requireAdminSession(req)
    const body = await parseBody(req, credentialChangeSchema)
    if (!body.ok) return body.response
    await revokeCredential(params.id, body.data.revision, getLocalUser().id)
    return ok({ revoked: true })
})
