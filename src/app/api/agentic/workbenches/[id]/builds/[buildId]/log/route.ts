import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { buildLogSnapshot, openBuildLogStream } from "@/features/agentic/server/build-logs"
import { wantsSnapshot } from "@/features/agentic/server/stream-mode"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * GET /api/agentic/workbenches/[id]/builds/[buildId]/log — log do build em NDJSON: `snapshot`, os
 * trechos novos ao vivo (`append`, com `ping` a cada 15 s) e o `status` final. Build encerrado:
 * só o `snapshot`. Reconectar refaz tudo. `?snapshot=1`: só o retrato em JSON (`{ lines }`, OPE-188).
 */
export const GET = withRoute<{ id: string; buildId: string }>(async ({ req, params }) =>
    wantsSnapshot(req) ? ok({ lines: [await buildLogSnapshot(params.id, params.buildId)] }) : openBuildLogStream(params.id, params.buildId, req.signal),
)
