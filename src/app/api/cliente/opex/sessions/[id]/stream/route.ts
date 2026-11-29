import { withRoute } from "@/lib/api/route"
import { requireClientActor } from "@/features/auth/server/context"
import { assertClientOpexEnabled } from "@/features/opex-agent/server/client-config"
import { sessionStreamResponse } from "@/features/opex-agent/server/stream"
import { clientOpexScope } from "@/features/opex-agent/server/scope"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/cliente/opex/sessions/[id]/stream — NDJSON da sessão do usuário; `?snapshot=1`: só o retrato em JSON. */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => {
    const actor = await requireClientActor(req)
    await assertClientOpexEnabled(actor)
    return sessionStreamResponse(req, params.id, clientOpexScope(actor))
})
