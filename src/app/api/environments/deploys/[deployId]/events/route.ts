import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { wantsSnapshot } from "@/features/agentic/server/stream-mode"
import { deploySnapshot, openDeployStream } from "@/features/environments/server/stream"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * POST /api/environments/deploys/[deployId]/events — log do deploy em NDJSON (ao vivo até o status final).
 * `?snapshot=1`: só o retrato em JSON (`{ lines }`: `meta`, o log até agora e o `status` final, OPE-188).
 */
export const POST = withRoute<{ deployId: string }>(async ({ req, params }) => {
    if (wantsSnapshot(req)) return ok({ lines: await deploySnapshot(params.deployId) })
    return openDeployStream(params.deployId, req.signal)
})
