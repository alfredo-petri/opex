import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { getEpicPromotions } from "@/features/epics/server/promotion/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/promotions — entrega final de cada repositório do épico, no último estado conhecido. */
export const GET = withRoute<{ id: string }>(async ({ params }) => ok(await getEpicPromotions(params.id)))
