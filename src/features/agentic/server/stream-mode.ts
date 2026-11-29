import { DomainError } from "@/lib/api/route"
import { parseStreamQuery, type StreamQuery } from "../stream-query"

/**
 * Modo pedido na URL de um stream NDJSON (`?history=1`, `?live=1`, `?after=N`, `?snapshot=1`, OPE-188); 400 quando
 * inválido. Módulo leve de propósito: os streams de outras features (chat, diagrama, build, deploy) importam
 * daqui sem trazer o fluxo da mesa.
 */
export function streamQueryOf(req: Pick<Request, "url">): StreamQuery {
    const parsed = parseStreamQuery(new URL(req.url).searchParams)
    if (!parsed.ok) throw new DomainError(400, parsed.message, "INVALID_STREAM_QUERY")
    return parsed.query
}

/** Streams que começam por um retrato: `true` em `?snapshot=1`; `history`/`live`/`after` não se aplicam (400). */
export function wantsSnapshot(req: Pick<Request, "url">): boolean {
    const query = streamQueryOf(req)
    if (query.mode !== "snapshot" && query.mode !== "full") throw new DomainError(400, "Este stream aceita só snapshot=1", "INVALID_STREAM_QUERY")
    return query.mode === "snapshot"
}
