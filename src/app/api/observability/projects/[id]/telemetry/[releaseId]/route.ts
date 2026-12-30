import { ok, validationError } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { requireAdminSession } from "@/features/auth/server/context"
import { releaseIdSchema } from "@/features/production-telemetry/schemas"
import { getReleaseDetail } from "@/features/production-telemetry/server/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/observability/projects/:id/telemetry/:releaseId — operações, comparações e o que falta coletar de uma versão. */
export const GET = withRoute<{ id: string; releaseId: string }>(async ({ req, params }) => {
    await requireAdminSession(req)
    const release = releaseIdSchema.safeParse(params.releaseId)
    if (!release.success) return validationError(release.error)
    return ok(await getReleaseDetail(params.id, release.data))
})
