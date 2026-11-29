import { ok } from "@/lib/api/responses"
import { wantsSnapshot } from "@/features/agentic/server/stream-mode"
import type { StreamSnapshot } from "@/features/agentic/stream-query"
import type { OpexStreamLine } from "../types"
import { liveMessageOf, subscribeSession } from "./hub"
import { loadSession } from "./sessions"
import { OWNER_SCOPE, type OpexServerScope } from "./scope"

const PING_MS = 15_000

/** Retrato da sessão: situação e resposta em andamento (a mesma primeira linha do stream). */
function snapshotLine(sessionId: string, session: Pick<Awaited<ReturnType<typeof loadSession>>, "status">): OpexStreamLine {
    const live = liveMessageOf(sessionId)
    return { type: "snapshot", status: live ? "running" : session.status === "running" ? "idle" : session.status, live }
}

/**
 * Rota do stream da sessão: `?snapshot=1` devolve o retrato em JSON (OPE-188: inspeções de rede seguram o
 * stream por segundos, e o JSON passa na hora); sem parâmetro, o NDJSON de sempre.
 */
export async function sessionStreamResponse(req: Pick<Request, "url" | "signal">, sessionId: string, scope: OpexServerScope = OWNER_SCOPE): Promise<Response> {
    if (!wantsSnapshot(req)) return openSessionStream(sessionId, req.signal, scope)
    const session = await loadSession(sessionId, scope)
    return ok<StreamSnapshot<OpexStreamLine>>({ lines: [snapshotLine(sessionId, session)] })
}

/**
 * Stream NDJSON da sessão: `snapshot` (situação + resposta em andamento) e as linhas ao vivo, com
 * `ping` a cada 15 s. Reconectar recomeça pelo `snapshot`, então nada se perde no meio do turno.
 */
export async function openSessionStream(sessionId: string, signal: AbortSignal, scope: OpexServerScope = OWNER_SCOPE): Promise<Response> {
    const session = await loadSession(sessionId, scope)
    const encoder = new TextEncoder()
    let cleanup = () => {}
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            let open = true
            const write = (line: OpexStreamLine) => {
                if (!open) return
                try {
                    controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`))
                } catch {
                    open = false
                }
            }
            // Assina antes do retrato: nenhuma linha fica entre os dois.
            const unsubscribe = subscribeSession(sessionId, write)
            write(snapshotLine(sessionId, session))
            const ping = setInterval(() => write({ type: "ping" }), PING_MS)
            ping.unref?.()
            cleanup = () => {
                if (!open) return
                open = false
                clearInterval(ping)
                unsubscribe()
                try {
                    controller.close()
                } catch {
                    // já fechado
                }
            }
            signal.addEventListener("abort", cleanup, { once: true })
        },
        cancel() {
            cleanup()
        },
    })
    return new Response(stream, {
        headers: {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
    })
}
