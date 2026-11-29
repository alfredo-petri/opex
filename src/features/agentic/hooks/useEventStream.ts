"use client"

import { useEffect, useState } from "react"
import { fetchStreamJson } from "@/lib/stream-json"
import { historyUrl, liveOnlyUrl, type StreamHistory } from "../stream-query"
import { splitNdjson, type TimelineState } from "../timeline"
import { readTimelineCache, writeTimelineCache } from "../timeline-cache"
import { applyStreamLines, streamViewFrom, type StreamView } from "../stream-view"
import type { WorkbenchEvent, WorkbenchStreamLine } from "../types"

const RETRY_MS = 3_000
/** Sem nada (nem `ping`) por este tempo, a conexão é refeita. */
const STALE_MS = 45_000

const nextFrame = (run: () => void): (() => void) => {
    if (typeof requestAnimationFrame === "function") {
        const handle = requestAnimationFrame(run)
        return () => cancelAnimationFrame(handle)
    }
    const handle = setTimeout(run, 16)
    return () => clearTimeout(handle)
}

interface StreamState {
    url: string | null
    view: StreamView
    connected: boolean
}

/**
 * Saída ao vivo de uma execução longa (OPE-188). A cada conexão, em paralelo:
 *
 * - o stream só ao vivo (`<url>?live=1`) abre na hora: começa por `live-from` (o maior `seq` já publicado) e traz
 *   tudo o que for publicado depois, inclusive os eventos transitórios (raciocínio, progresso de ferramenta,
 *   passo da verificação do PR), que não vão para o banco. O que ele entrega fica na fila até o histórico acabar;
 * - o histórico vem em páginas JSON (`<url>?history=1&after=N&limit=L`): a primeira aplica `reset` e pinta a tela
 *   sem esperar a mesa inteira; cada página tem o próprio prazo; a última fecha com `ready`.
 *
 * Com o histórico e o `live-from` em mãos: se o histórico ficou antes do `live-from`, as páginas que faltam são
 * lidas; depois a fila é aplicada, descartando os eventos gravados que o histórico já trouxe (`seq`), e o ao vivo
 * segue direto. Inspeções de rede que seguram streams (FortiGate, VPN) entregam o JSON assim que ele termina,
 * então a saída não espera o ao vivo. Caiu o stream ou falhou uma página → refaz tudo em 3 s, mantendo a saída
 * exibida. Genérico: a mesa, os forks, o refinamento, a revisão de PR e o bootstrap de projeto usam o mesmo formato.
 *
 * A saída já vista fica guardada em memória (`timeline-cache`) e aparece na hora ao voltar; o histórico
 * novo troca a tela de uma vez no `ready` (`stream-view`). As linhas são aplicadas uma vez por quadro.
 */
export function useEventStream(id: string | null, url: string | null): { timeline: TimelineState; connected: boolean } {
    const key = id && url ? url : null
    const [state, setState] = useState<StreamState>(() => ({ url: key, view: streamViewFrom(key ? readTimelineCache(key) : null), connected: false }))

    useEffect(() => {
        if (!key) return
        let disposed = false
        let controller: AbortController | null = null
        let retry: ReturnType<typeof setTimeout> | null = null
        let watchdog: ReturnType<typeof setTimeout> | null = null
        let pending: WorkbenchStreamLine[] = []
        let cancelFrame: (() => void) | null = null

        const flush = () => {
            cancelFrame = null
            const lines = pending
            pending = []
            if (disposed || !lines.length) return
            setState((current) => {
                const base = current.url === key ? current.view : streamViewFrom(readTimelineCache(key))
                const view = applyStreamLines(base, lines)
                if (view.shown !== base.shown) writeTimelineCache(key, view.shown)
                return { ...current, url: key, view }
            })
        }
        const enqueue = (lines: WorkbenchStreamLine[]) => {
            if (!lines.length) return
            pending.push(...lines)
            cancelFrame ??= nextFrame(flush)
        }

        const armWatchdog = () => {
            if (watchdog) clearTimeout(watchdog)
            watchdog = setTimeout(() => controller?.abort(), STALE_MS)
        }

        const connect = async () => {
            const attempt = new AbortController()
            controller = attempt
            const signal = attempt.signal
            // Maior `seq` já aplicado pelo histórico; eventos gravados até ele que chegarem ao vivo são repetidos.
            let lastSeq = 0
            let liveFrom: number | null = null
            let historyDone = false
            let settling = false
            let liveReady = false
            let readySent = false
            let queued: WorkbenchStreamLine[] = []
            const fresh = (line: WorkbenchStreamLine) => !("seq" in line && typeof line.seq === "number" && line.type !== "live-from" && line.seq <= lastSeq)

            const readPages = async (first: boolean) => {
                for (;;) {
                    const page = await fetchStreamJson<StreamHistory<WorkbenchEvent>>(historyUrl(key, lastSeq), { signal })
                    if (disposed) return
                    enqueue(first ? [{ type: "reset" }, ...page.events] : page.events)
                    first = false
                    lastSeq = Math.max(lastSeq, page.lastSeq)
                    if (!page.more) return
                }
            }
            /**
             * Histórico pronto. Com o `live-from` conhecido: completa o buraco (se houver) antes do `ready` e solta o
             * `ready` e a fila na mesma atualização — a saída guardada só é trocada pelo histórico completo. Sem ele
             * (o stream preso na inspeção de rede), o `ready` sai logo: esperar o stream traria de volta a demora.
             */
            const settle = async () => {
                if (settling || !historyDone) return
                if (liveFrom === null) {
                    if (!readySent) {
                        readySent = true
                        enqueue([{ type: "ready" }])
                    }
                    return
                }
                settling = true
                if (lastSeq < liveFrom) await readPages(false)
                if (disposed) return
                const lines = queued.filter(fresh)
                queued = []
                liveReady = true
                enqueue(readySent ? lines : [{ type: "ready" }, ...lines])
                readySent = true
            }

            const readLive = async () => {
                armWatchdog()
                const res = await fetch(liveOnlyUrl(key), { signal, cache: "no-store" })
                if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
                setState((current) => (current.url === key ? { ...current, connected: true } : { url: key, view: streamViewFrom(readTimelineCache(key)), connected: true }))
                const reader = res.body.getReader()
                const decoder = new TextDecoder()
                let buffer = ""
                for (;;) {
                    const { value, done } = await reader.read()
                    if (done) return
                    armWatchdog()
                    buffer += decoder.decode(value, { stream: true })
                    const parsed = splitNdjson(buffer)
                    buffer = parsed.rest
                    for (const line of parsed.lines) {
                        if (line.type === "live-from") {
                            liveFrom = line.seq
                            void settle().catch(() => attempt.abort())
                        } else if (liveReady) {
                            if (fresh(line)) enqueue([line])
                        } else queued.push(line)
                    }
                }
            }

            const live = readLive()
            live.catch(() => attempt.abort())
            try {
                await readPages(true)
                if (disposed) return
                historyDone = true
                await settle()
                await live
            } catch {
                // queda, aborto ou falha de uma página: tenta de novo abaixo (a saída exibida fica)
            }
            attempt.abort()
            if (watchdog) clearTimeout(watchdog)
            if (disposed) return
            setState((current) => ({ ...current, connected: false }))
            retry = setTimeout(() => void connect(), RETRY_MS)
        }

        void connect()
        return () => {
            disposed = true
            controller?.abort()
            cancelFrame?.()
            if (retry) clearTimeout(retry)
            if (watchdog) clearTimeout(watchdog)
        }
    }, [key])

    if (!key) return { timeline: streamViewFrom(null).shown, connected: false }
    if (state.url !== key) return { timeline: streamViewFrom(readTimelineCache(key)).shown, connected: false }
    return { timeline: state.view.shown, connected: state.connected }
}
