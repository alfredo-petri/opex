import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { listTestPublications } from "@/features/epics/telemetry/server/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/test-publications — publicações de teste do épico, com telemetria, que entraram no ar; `q` busca em todas (OPE-293). */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => ok(await listTestPublications(params.id, { q: req.nextUrl.searchParams.get("q") ?? "" })))
