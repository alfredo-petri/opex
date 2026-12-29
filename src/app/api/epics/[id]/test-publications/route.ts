import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { listTestPublications } from "@/features/epics/telemetry/server/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/test-publications — publicações de teste do épico, com telemetria, que entraram no ar (OPE-293). */
export const GET = withRoute<{ id: string }>(async ({ params }) => ok(await listTestPublications(params.id)))
