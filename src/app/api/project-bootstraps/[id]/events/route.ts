import { withRoute } from "@/lib/api/route"
import { eventStreamResponse } from "@/features/agentic/server/stream"
import { assertBootstrapExists } from "@/features/project-bootstrap/server/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/project-bootstraps/[id]/events — conversa do agente (`?history=1` em JSON, `?after=N` ao vivo ou o NDJSON completo). */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => {
    await assertBootstrapExists(params.id)
    return eventStreamResponse(req, params.id)
})
