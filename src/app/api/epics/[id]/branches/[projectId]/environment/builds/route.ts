import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { listBuilds } from "@/features/agentic/server/build-logs"
import { environmentIdOf } from "@/features/epics/server/environment/view"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/epics/[id]/branches/[projectId]/environment/builds — builds do ambiente de teste, sem o log. */
export const GET = withRoute<{ id: string; projectId: string }>(async ({ params }) => ok(await listBuilds(await environmentIdOf(params.id, params.projectId))))
