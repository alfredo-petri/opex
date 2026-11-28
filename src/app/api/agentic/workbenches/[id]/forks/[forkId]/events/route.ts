import { withRoute } from "@/lib/api/route"
import { eventStreamResponse } from "@/features/agentic/server/stream"
import { assertForkExists } from "@/features/agentic/server/forks"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/agentic/workbenches/[id]/forks/[forkId]/events — saída do fork (`?history=1` em JSON, `?after=N` ao vivo ou o NDJSON completo). */
export const GET = withRoute<{ id: string; forkId: string }>(async ({ req, params }) => eventStreamResponse(req, params.forkId, (forkId) => assertForkExists(params.id, forkId)))
