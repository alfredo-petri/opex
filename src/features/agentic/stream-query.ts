import { z } from "zod"

/**
 * Modos dos streams NDJSON de execução longa (OPE-188, módulo puro). Inspeções de rede corporativa
 * (FortiGate, VPN) seguram uma resposta sem tamanho definido e só a entregam segundos depois, de uma vez;
 * uma resposta JSON comum passa assim que termina. Por isso o estado inicial vem em JSON e o stream fica
 * só com o ao vivo:
 *
 * - `?history=1&after=N&limit=L`: uma página do histórico em JSON (`{ events, lastSeq, more }`), com os
 *   eventos gravados de `seq` maior que N (padrão 0) — a primeira página pinta a tela sem esperar a mesa inteira;
 * - `?live=1`: o stream só com o ao vivo, assinado na hora: começa por `live-from` (o maior `seq` já
 *   publicado) e traz tudo o que for publicado depois, inclusive os eventos transitórios;
 * - `?after=N`: o stream sem `reset`, só com os eventos de `seq` maior que N (do banco) e o ao vivo;
 * - `?snapshot=1`: o retrato atual dos streams que começam por um retrato (chat, log de build, diagrama,
 *   log de deploy), em JSON (`{ lines }`), com as mesmas linhas que o stream manda primeiro;
 * - sem parâmetro: o stream completo de sempre.
 */
export type StreamQuery =
    | { mode: "full" }
    | { mode: "history"; after: number; limit: number }
    | { mode: "live" }
    | { mode: "after"; after: number }
    | { mode: "snapshot" }

/** Eventos por página do histórico (~350 KB na média das mesas) e o teto aceito. */
export const HISTORY_PAGE_SIZE = 300
export const HISTORY_PAGE_MAX = 1_000

const flag = z.literal("1").optional()
const count = (message: string) =>
    z
        .string()
        .regex(/^\d{1,15}$/, message)
        .transform(Number)
        .optional()

const streamQuerySchema = z
    .object({
        history: flag,
        live: flag,
        snapshot: flag,
        after: count("after deve ser um inteiro não negativo"),
        limit: count("limit deve ser um inteiro positivo").refine((value) => value === undefined || (value >= 1 && value <= HISTORY_PAGE_MAX), {
            message: `limit deve estar entre 1 e ${HISTORY_PAGE_MAX}`,
        }),
    })
    .refine((query) => [query.history, query.live, query.snapshot].filter(Boolean).length <= 1, { message: "Use só um entre history, live e snapshot" })
    .refine((query) => !(query.after !== undefined && (query.live || query.snapshot)), { message: "after não se aplica a live nem a snapshot" })
    .refine((query) => query.limit === undefined || query.history, { message: "limit só se aplica a history" })

export type StreamQueryResult = { ok: true; query: StreamQuery } | { ok: false; message: string }

export function parseStreamQuery(params: URLSearchParams): StreamQueryResult {
    const raw: Record<string, string> = {}
    for (const key of ["history", "live", "snapshot", "after", "limit"]) {
        const value = params.get(key)
        if (value !== null) raw[key] = value
    }
    const parsed = streamQuerySchema.safeParse(raw)
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Parâmetros do stream inválidos" }
    const { history, live, snapshot, after, limit } = parsed.data
    if (history) return { ok: true, query: { mode: "history", after: after ?? 0, limit: limit ?? HISTORY_PAGE_SIZE } }
    if (live) return { ok: true, query: { mode: "live" } }
    if (snapshot) return { ok: true, query: { mode: "snapshot" } }
    if (after !== undefined) return { ok: true, query: { mode: "after", after } }
    return { ok: true, query: { mode: "full" } }
}

/** Acrescenta um parâmetro à URL, respeitando um `?` já existente. */
export function withStreamParam(url: string, key: string, value: string): string {
    return `${url}${url.includes("?") ? "&" : "?"}${encodeURIComponent(key)}=${encodeURIComponent(value)}`
}

export const historyUrl = (url: string, after = 0, limit = HISTORY_PAGE_SIZE) => withStreamParam(withStreamParam(withStreamParam(url, "history", "1"), "after", String(after)), "limit", String(limit))
export const liveOnlyUrl = (url: string) => withStreamParam(url, "live", "1")
export const liveUrl = (url: string, after: number) => withStreamParam(url, "after", String(after))
export const snapshotUrl = (url: string) => withStreamParam(url, "snapshot", "1")

/** Uma página do histórico em JSON (`?history=1`). */
export interface StreamHistory<T> {
    events: T[]
    /** Maior `seq` da página (o `after` informado, sem eventos): de onde a próxima página continua. */
    lastSeq: number
    /** Há mais eventos gravados depois desta página. */
    more: boolean
}

/** Retrato em JSON (`?snapshot=1`): as linhas que o stream manda primeiro. */
export interface StreamSnapshot<T> {
    lines: T[]
}
