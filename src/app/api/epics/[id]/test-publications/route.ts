import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { listTestPublications } from "@/features/epics/telemetry/server/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/test-publications — publicações de teste do épico, com telemetria, que entraram no ar; `q` busca em todas e `after` pede a página seguinte (OPE-293). */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => {
    const { searchParams } = req.nextUrl
    return ok(await listTestPublications(params.id, { q: searchParams.get("q") ?? "", after: searchParams.get("after") ?? undefined }))
})
