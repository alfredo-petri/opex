import { DomainError } from "@/lib/api/route"
import { ok } from "@/lib/api/responses"
import { logger } from "@/lib/logger"
import type { StreamHistory } from "../stream-query"
import type { WorkbenchEvent, WorkbenchStreamLine } from "../types"
import { currentWorkbenchSeq, flushWorkbenchEvents, listWorkbenchEventsPage, streamWorkbenchEvents, subscribeWorkbench } from "./hub"
import { streamQueryOf } from "./stream-mode"
import { assertWorkbenchExists } from "./workflow"

const PING_MS = 15_000

type Verify = (id: string) => Promise<unknown>

/**
 * Uma página do histórico da saída em JSON (OPE-188, `?history=1&after=N&limit=L`): grava o pendente e lê até
 * `limit` eventos de `seq` maior que `after`. Páginas pequenas pintam a tela sem esperar a mesa inteira e cada
 * uma passa sozinha pela inspeção de rede; `lastSeq` é de onde a próxima continua e `more` diz se há mais.
 */
export async function historyResponse(id: string, verify?: Verify, page: { after: number; limit: number } = { after: 0, limit: 300 }): Promise<Response> {
    if (verify) await verify(id)
    await flushWorkbenchEvents(id)
    const found = await listWorkbenchEventsPage(id, page.after, page.limit + 1)
    const more = found.length > page.limit
    const events = more ? found.slice(0, page.limit) : found
    const lastSeq = events.reduce((max, event) => Math.max(max, event.seq ?? 0), page.after)
    return ok<StreamHistory<WorkbenchEvent>>({ events, lastSeq, more })
}

/** Resposta da rota de eventos de uma execução longa, conforme o modo pedido na URL. */
export async function eventStreamResponse(req: Pick<Request, "url" | "signal">, id: string, verify?: Verify): Promise<Response> {
    const query = streamQueryOf(req)
    if (query.mode === "snapshot") throw new DomainError(400, "Use history=1, live=1 ou after=N", "INVALID_STREAM_QUERY")
    if (query.mode === "history") return historyResponse(id, verify, query)
    if (query.mode === "live") return openEventStream(id, req.signal, verify, { liveOnly: true })
    return openEventStream(id, req.signal, verify, query.mode === "after" ? { after: query.after } : {})
}

/**
 * Stream NDJSON de uma execução longa (mesa ou refinamento): assina o barramento (guardando o que
 * chega), grava o pendente, manda `reset`, escreve o histórico do banco conforme o cursor lê, fecha o
 * histórico com `ready` e só então repassa os eventos ao vivo com `seq` maior que o último lido.
 * `verify` confere a existência da execução (404 antes de abrir o stream). Com `after` (OPE-188: o
 * histórico já veio em JSON), não manda `reset` e lê do banco só os eventos de `seq` maior. Com `liveOnly`
 * (`?live=1`), não lê o banco: assina, manda `live-from` (o maior `seq` já publicado) e repassa tudo o que for
 * publicado depois — inclusive os eventos transitórios (raciocínio, progresso de ferramenta, passo da
 * verificação do PR), que não vão para o banco. O cliente abre este stream antes de ler o histórico.
 */
export async function openEventStream(id: string, signal: AbortSignal, verify?: Verify, options: { after?: number; liveOnly?: boolean } = {}): Promise<Response> {
    if (verify) await verify(id)
    const after = options.after
    const encoder = new TextEncoder()
    let cleanup = () => {}
    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            let open = true
            const write = (line: WorkbenchStreamLine) => {
                if (!open) return
                try {
                    controller.enqueue(encoder.encode(`${JSON.stringify(line)}\n`))
                } catch {
                    open = false
                }
            }
            const queued: WorkbenchEvent[] = []
            let live = false
            let lastSeq = after ?? 0
            const forward = (event: WorkbenchEvent) => {
                if (event.seq !== undefined) {
                    if (event.seq <= lastSeq) return
                    lastSeq = event.seq
                }
                write(event)
            }
            const unsubscribe = subscribeWorkbench(id, (event) => (live ? forward(event) : queued.push(event)))
            const ping = setInterval(() => write({ type: "ping", ts: new Date().toISOString() }), PING_MS)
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

            if (options.liveOnly) {
                // Assinado antes de ler o `seq`: o que vier depois dele chega por aqui.
                let from: number
                try {
                    from = await currentWorkbenchSeq(id)
                } catch (error) {
                    logger.warn({ err: error, id }, "[agentic] Falha ao abrir o ao vivo da saída")
                    cleanup()
                    return
                }
                if (!open) return
                write({ type: "live-from", seq: from })
                for (const event of queued) forward(event)
                queued.length = 0
                live = true
                return
            }

            await flushWorkbenchEvents(id)
            if (after === undefined) write({ type: "reset" })
            try {
                for await (const event of streamWorkbenchEvents(id, () => open && !signal.aborted, after ?? 0)) forward(event)
            } catch (error) {
                // Falha ao ler o histórico: fecha o stream (o cliente reconecta e relê, mantendo a saída exibida).
                logger.warn({ err: error, id }, "[agentic] Falha ao ler o histórico da saída")
                cleanup()
                return
            }
            if (!open) return
            for (const event of queued) forward(event)
            queued.length = 0
            write({ type: "ready" })
            live = true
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

/** Stream da mesa de trabalho: exige que a mesa exista (só a existência; o DTO vem do `by-task`). */
export function openWorkbenchStream(id: string, signal: AbortSignal): Promise<Response> {
    return openEventStream(id, signal, assertWorkbenchExists)
}

/** Rota de eventos da mesa de trabalho (histórico em JSON, ao vivo depois do `seq` ou o stream completo). */
export function workbenchEventsResponse(req: Pick<Request, "url" | "signal">, id: string): Promise<Response> {
    return eventStreamResponse(req, id, assertWorkbenchExists)
}
