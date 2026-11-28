import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { wantsSnapshot } from "@/features/agentic/server/stream-mode"
import { diagramStreamSnapshot, openDiagramStream } from "@/features/architect-agent/server/stream"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * GET /api/architect/diagrams/[id]/stream — NDJSON do diagrama ao vivo: `snapshot`, `ops` numeradas, `progress`, `end`.
 * `?snapshot=1`: só o retrato em JSON (`{ lines }`, OPE-188).
 */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => (wantsSnapshot(req) ? ok({ lines: [await diagramStreamSnapshot(params.id)] }) : openDiagramStream(params.id, req.signal)))
