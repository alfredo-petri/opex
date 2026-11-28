import { withRoute } from "@/lib/api/route"
import { sessionStreamResponse } from "@/features/opex-agent/server/stream"
import { MADDOX_OWNER_SCOPE } from "@/features/maddox-agent/server/sessions"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/maddox/sessions/[id]/stream — NDJSON: `snapshot` + resposta ao vivo; `?snapshot=1`: só o retrato em JSON. */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => sessionStreamResponse(req, params.id, MADDOX_OWNER_SCOPE))
