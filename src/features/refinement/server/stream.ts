import { DomainError } from "@/lib/api/route"
import { eventStreamResponse } from "@/features/agentic/server/stream"
import { refinementIdForTask } from "./service"

/**
 * Saída do refinamento: o mesmo formato e os mesmos modos das sessões longas da mesa (`?history=1`,
 * `?after=N`), chaveado pela tarefa. `404` quando a tarefa ainda não tem refinamento.
 */
export async function openRefinementStream(taskId: string, req: Pick<Request, "url" | "signal">): Promise<Response> {
    const id = await refinementIdForTask(taskId)
    if (!id) throw new DomainError(404, "Refinamento não encontrado", "REFINEMENT_NOT_FOUND")
    return eventStreamResponse(req, id)
}
