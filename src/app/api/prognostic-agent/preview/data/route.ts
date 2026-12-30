import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { requireAdminSession } from "@/features/auth/server/context"
import { previewRunSchema } from "@/features/prognostic-agent/schemas"
import { previewDetail } from "@/features/prognostic-agent/server/plan"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** POST /api/prognostic-agent/preview/data — dados detalhados de produção das entregas escolhidas. Não usa IA; só atualiza o histórico de deploys. */
export const POST = withRoute(async ({ req }) => {
    await requireAdminSession(req)
    const body = await parseBody(req, previewRunSchema)
    return body.ok ? ok(await previewDetail(body.data)) : body.response
})
