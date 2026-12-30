import { ok, validationError } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { requireAdminSession } from "@/features/auth/server/context"
import { deployOptionsSchema } from "@/features/observability/project-schemas"
import { listDeployOptions } from "@/features/observability/server/deploy-runs"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/observability/sources/deploys?repository=&workflow= — workflows, branches e jobs de um repositório no GitHub. */
export const GET = withRoute(async ({ req }) => {
    await requireAdminSession(req)
    const query = deployOptionsSchema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if (!query.success) return validationError(query.error)
    return ok(await listDeployOptions(query.data.repository, query.data.workflow ?? null))
})
