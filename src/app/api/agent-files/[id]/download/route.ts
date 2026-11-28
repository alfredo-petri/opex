import { ok } from "@/lib/api/responses"
import { withRoute } from "@/lib/api/route"
import { getLocalUser } from "@/lib/local-user"
import { agentFileDownload } from "@/features/agent-documents/server/download"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/** GET /api/agent-files/[id]/download — URL assinada nova do arquivo do catálogo dos agentes (cartão do chat, OPE-222). */
export const GET = withRoute<{ id: string }>(async ({ params }) => ok(await agentFileDownload(params.id, getLocalUser().id)))
