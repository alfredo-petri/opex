import { z } from "zod"

/**
 * Modos dos streams NDJSON de execução longa (OPE-188, módulo puro). Inspeções de rede corporativa
 * (FortiGate, VPN) seguram uma resposta sem tamanho definido e só a entregam segundos depois, de uma vez;
 * uma resposta JSON comum passa assim que termina. Por isso o estado inicial vem em JSON e o stream fica
 * só com o ao vivo:
 *
 * - `?history=1`: o histórico inteiro da saída em JSON (`{ events, lastSeq }`);
 * - `?after=N`: o stream sem `reset`, só com os eventos de `seq` maior que N e o ao vivo;
 * - `?snapshot=1`: o retrato atual dos streams que começam por um retrato (chat, log de build, diagrama,
 *   log de deploy), em JSON (`{ lines }`), com as mesmas linhas que o stream manda primeiro;
 * - sem parâmetro: o stream completo de sempre.
 */
export type StreamQuery = { mode: "full" } | { mode: "history" } | { mode: "live"; after: number } | { mode: "snapshot" }

const flag = z.literal("1").optional()

const streamQuerySchema = z
    .object({
        history: flag,
        snapshot: flag,
        after: z
            .string()
            .regex(/^\d{1,15}$/, "after deve ser um inteiro não negativo")
            .transform(Number)
            .optional(),
    })
    .refine((query) => [query.history, query.snapshot, query.after].filter((value) => value !== undefined).length <= 1, {
        message: "Use só um entre history, after e snapshot",
    })

export type StreamQueryResult = { ok: true; query: StreamQuery } | { ok: false; message: string }

export function parseStreamQuery(params: URLSearchParams): StreamQueryResult {
    const raw: Record<string, string> = {}
    for (const key of ["history", "snapshot", "after"]) {
        const value = params.get(key)
        if (value !== null) raw[key] = value
    }
    const parsed = streamQuerySchema.safeParse(raw)
    if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? "Parâmetros do stream inválidos" }
    const { history, snapshot, after } = parsed.data
    if (history) return { ok: true, query: { mode: "history" } }
    if (snapshot) return { ok: true, query: { mode: "snapshot" } }
    if (after !== undefined) return { ok: true, query: { mode: "live", after } }
    return { ok: true, query: { mode: "full" } }
}

/** Acrescenta um parâmetro à URL, respeitando um `?` já existente. */
export function withStreamParam(url: string, key: string, value: string): string {
    return `${url}${url.includes("?") ? "&" : "?"}${encodeURIComponent(key)}=${encodeURIComponent(value)}`
}

export const historyUrl = (url: string) => withStreamParam(url, "history", "1")
export const liveUrl = (url: string, after: number) => withStreamParam(url, "after", String(after))
export const snapshotUrl = (url: string) => withStreamParam(url, "snapshot", "1")

/** Histórico em JSON (`?history=1`). */
export interface StreamHistory<T> {
    events: T[]
    /** Maior `seq` gravado (0 sem eventos): o `after` do stream ao vivo. */
    lastSeq: number
}

/** Retrato em JSON (`?snapshot=1`): as linhas que o stream manda primeiro. */
export interface StreamSnapshot<T> {
    lines: T[]
}
