import { withRoute } from "@/lib/api/route"
import { agentFileThumbnailUrl } from "@/features/agent-documents/server/download"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/agent-files/[id]/thumbnail — redireciona para a URL assinada da prévia PNG (miniatura do cartão do chat, OPE-222). */
export const GET = withRoute<{ id: string }>(async ({ params }) => {
    const { url, maxAgeSeconds } = await agentFileThumbnailUrl(params.id)
    return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": `private, max-age=${maxAgeSeconds}` } })
})
