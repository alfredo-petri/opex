import { ok } from "@/lib/api/responses"
import { parseBody, withRoute } from "@/lib/api/route"
import { rotationSelectionSchema } from "@/features/opencode-accounts/types"
import { setAccountSelected } from "@/features/opencode-accounts/server/service"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** PATCH — põe (`selected: true`) ou tira a conta da rotação do opencode-multiaccount. */
export const PATCH = withRoute<{ credentialId: string }>(async ({ req, params }) => {
    const body = await parseBody(req, rotationSelectionSchema)
    if (!body.ok) return body.response
    await setAccountSelected(params.credentialId, body.data.selected)
    return ok({ selected: body.data.selected })
})
