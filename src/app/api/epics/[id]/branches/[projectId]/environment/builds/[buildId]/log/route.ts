import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { buildLogSnapshot, openBuildLogStream } from "@/features/agentic/server/build-logs"
import { wantsSnapshot } from "@/features/agentic/server/stream-mode"
import { environmentIdOf } from "@/features/epics/server/environment/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/branches/[projectId]/environment/builds/[buildId]/log — o mesmo NDJSON do log de build das mesas. */
export const GET = withRoute<{ id: string; projectId: string; buildId: string }>(async ({ req, params }) => {
    const environmentId = await environmentIdOf(params.id, params.projectId)
    return wantsSnapshot(req) ? ok({ lines: [await buildLogSnapshot(environmentId, params.buildId)] }) : openBuildLogStream(environmentId, params.buildId, req.signal)
})
