import { withRoute } from "@/lib/api/route"
import { openPrReviewStream } from "@/features/pr-review/server/stream"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * GET /api/pr-reviews/[id]/events — saída do agente: `?history=1` em JSON, `?after=N` só o ao vivo depois
 * do `seq` N, ou o NDJSON completo. Fechar a conexão cancela só o stream (a revisão segue no servidor).
 */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => openPrReviewStream(params.id, req))
