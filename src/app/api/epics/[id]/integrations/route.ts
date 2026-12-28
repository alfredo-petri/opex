import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { getEpicIntegrations } from "@/features/epics/server/integration/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/integrations — branch de cada repositório do épico e a rota das próximas mesas. */
export const GET = withRoute<{ id: string }>(async ({ params }) => ok(await getEpicIntegrations(params.id)))
