import { withRoute } from "@/lib/api/route"
import { openRefinementStream } from "@/features/refinement/server/stream"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

/**
 * GET /api/tasks/[id]/refinement/events — saída do agente: `?history=1` em JSON, `?after=N` só o ao vivo
 * depois do `seq` N, ou o NDJSON completo (`reset` + gravado + o que chegar), com `ping` periódico.
 * Fechar a conexão cancela só o stream (o turno segue no servidor).
 */
export const GET = withRoute<{ id: string }>(async ({ req, params }) => openRefinementStream(params.id, req))
