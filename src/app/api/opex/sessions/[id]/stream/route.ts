import { withRoute } from "@/lib/api/route"
import { sessionStreamResponse } from "@/features/opex-agent/server/stream"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/opex/sessions/[id]/stream — NDJSON: `snapshot` + resposta ao vivo (`ping` a cada 15 s); `?snapshot=1`: só o retrato em JSON. */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => sessionStreamResponse(req, params.id))
