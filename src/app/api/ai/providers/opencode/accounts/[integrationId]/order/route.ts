import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { rotationOrderSchema } from "@/features/opencode-accounts/types"
import { setAccountOrder } from "@/features/opencode-accounts/server/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** PUT — grava a ordem da rotação das contas do provider (a ordem da lista). */
export const PUT = withRoute<{ integrationId: string }>(async ({ req, params }) => {
    const body = await parseBody(req, rotationOrderSchema)
    if (!body.ok) return body.response
    await setAccountOrder(params.integrationId, body.data.order)
    return ok({ order: body.data.order })
})
