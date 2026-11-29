import { eventStreamResponse } from "@/features/agentic/server/stream"
import { getPrReview } from "./service"

/** Saída da revisão (mesmo formato e modos das mesas: `?history=1`, `?after=N`). `404` quando a revisão não existe. */
export function openPrReviewStream(id: string, req: Pick<Request, "url" | "signal">): Promise<Response> {
    return eventStreamResponse(req, id, getPrReview)
}
