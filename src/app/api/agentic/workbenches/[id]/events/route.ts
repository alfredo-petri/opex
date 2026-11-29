import { withRoute } from "@/lib/api/route"
import { workbenchEventsResponse } from "@/features/agentic/server/stream"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * GET /api/agentic/workbenches/[id]/events — saída da mesa. `?history=1`: todo o gravado em JSON
 * (`{ events, lastSeq }`); `?after=N`: NDJSON só com o que veio depois do `seq` N e o ao vivo (com `ping` a
 * cada 15 s); sem parâmetro: NDJSON completo (`reset` + gravado + `ready` + ao vivo). OPE-188.
 */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => workbenchEventsResponse(req, params.id))
