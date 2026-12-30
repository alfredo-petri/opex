import { createHash } from "node:crypto"
import { fail } from "@/lib/api/responses"
import { BatchRefused, hourOf, TELEMETRY_LIMITS, type Measurement } from "../contract"
import { mergeSeries, type BatchReceipt } from "../merge"

/** O que a recepção de teste (OPE-293) e a de produção (OPE-294) têm em comum. Nada aqui conhece credencial, publicação ou versão. */

export interface AcceptedBatch {
    status: "accepted" | "duplicate"
    batch: string
    receivedAt: string
}

/** Duas gravações na mesma hora disputam a revisão; quem perde soma de novo sobre o que entrou. */
const WRITE_ATTEMPTS = 8

const isDuplicateKey = (error: unknown) => (error as { code?: number } | null)?.code === 11000

/** O conteúdo não depende da ordem dos campos no JSON. */
function canonical(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(canonical)
    if (typeof value !== "object" || value === null) return value
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, canonical(item)]))
}
export const hashOfBatch = (batch: object) => createHash("sha256").update(JSON.stringify(canonical(batch))).digest("hex")

export function requireServerCall(req: Request): void {
    if (req.headers.has("origin") || req.headers.has("sec-fetch-site")) throw new BatchRefused("SERVER_ONLY")
}

export async function readBody(req: Request): Promise<unknown> {
    const encoding = req.headers.get("content-encoding")?.trim().toLowerCase()
    const type = req.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase()
    if (type !== "application/json" || (encoding && encoding !== "identity")) throw new BatchRefused("UNSUPPORTED_MEDIA_TYPE")
    if (Number(req.headers.get("content-length") ?? 0) > TELEMETRY_LIMITS.bodyBytes) throw new BatchRefused("PAYLOAD_TOO_LARGE")
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = req.body?.getReader()
    for (let part = await reader?.read(); part && !part.done; part = await reader?.read()) {
        size += part.value.byteLength
        if (size > TELEMETRY_LIMITS.bodyBytes) {
            await reader?.cancel()
            throw new BatchRefused("PAYLOAD_TOO_LARGE")
        }
        chunks.push(part.value)
    }
    try {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))
    } catch {
        throw new BatchRefused("INVALID_JSON")
    }
}

/** Conta o envio na hora corrente, somando os processos. `count` soma um se a hora está aberta e cabe; `open` abre a hora com um. */
export async function reserveRate(now: Date, count: (hour: Date) => Promise<boolean>, open: (hour: Date) => Promise<boolean>): Promise<void> {
    const hour = hourOf(now)
    // Outro pedido pode ter aberto a hora no meio do caminho.
    if ((await count(hour)) || (await open(hour)) || (await count(hour))) return
    throw new BatchRefused("RATE_LIMITED", [], Math.ceil((Number(hour) + 3_600_000 - Number(now)) / 1000))
}

/** O primeiro conteúdo gravado fica com o identificador do lote. */
export async function claimBatch(hash: string, create: () => Promise<unknown>, known: () => Promise<{ hash: string } | null>): Promise<void> {
    try {
        await create()
    } catch (error) {
        if (!isDuplicateKey(error)) throw error
        if ((await known())?.hash !== hash) throw new BatchRefused("BATCH_CONFLICT")
    }
}

/** O resumo da hora, aberto vazio se ainda não existe: toda soma é uma gravação condicionada à revisão dele. */
export async function openHour<Hour>(read: () => Promise<Hour | null>, create: () => Promise<unknown>): Promise<Hour> {
    const current = await read()
    if (current) return current
    try {
        await create()
    } catch (error) {
        if (!isDuplicateKey(error)) throw error
    }
    const opened = await read()
    if (!opened) throw new BatchRefused("STORAGE_UNAVAILABLE")
    return opened
}

export interface HourTotals {
    revision: number
    series: Measurement[]
    batches: BatchReceipt[]
}

export interface HourStore<Hour extends HourTotals> {
    open(): Promise<Hour>
    /** Confere a vigência no banco. Vem depois de ler a revisão: quem encerra ou revoga muda a revisão, e o lote do meio do caminho perde a gravação. */
    assertReceiving(): Promise<void>
    /** Guarda os nomes do lote; `false` = outro lote mudou os nomes, e a volta é refeita. */
    reserveCatalog(): Promise<boolean>
    /** Grava só se a revisão ainda é a lida. */
    save(hour: Hour, totals: HourTotals): Promise<boolean>
}

/** Soma o lote na hora dele. A soma e o recibo do lote são uma gravação só, condicionada à revisão lida. */
export async function storeInHour<Hour extends HourTotals>(measurements: readonly Measurement[], receipt: BatchReceipt, store: HourStore<Hour>): Promise<{ status: AcceptedBatch["status"]; at: Date }> {
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        const current = await store.open()
        const known = current.batches.find((item) => item.id === receipt.id)
        if (known) return { status: "duplicate", at: new Date(known.at) }
        const series = mergeSeries(current.series, measurements)
        if (series.length > TELEMETRY_LIMITS.seriesPerHour) throw new BatchRefused("CARDINALITY_EXCEEDED", [{ path: "measurements", message: `Máximo de ${TELEMETRY_LIMITS.seriesPerHour} séries por hora` }])
        await store.assertReceiving()
        // Os nomes entram antes: uma medição gravada sempre tem a operação dela no catálogo.
        if (!(await store.reserveCatalog())) continue
        if (await store.save(current, { series, batches: [...current.batches, receipt], revision: current.revision + 1 })) return { status: "accepted", at: receipt.at }
    }
    throw new BatchRefused("STORAGE_UNAVAILABLE")
}

/** Resposta de uma recusa: só código, mensagem e caminhos, nunca o valor recebido. */
export function refusalResponse({ status, code, message, details, retryAfterSeconds }: BatchRefused) {
    const response = fail(status, message, code, details.length ? details : undefined)
    if (retryAfterSeconds !== null) response.headers.set("Retry-After", String(retryAfterSeconds))
    return response
}
