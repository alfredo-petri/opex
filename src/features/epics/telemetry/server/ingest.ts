import { createHash } from "node:crypto"
import { dbConnect } from "@/lib/db"
import { runAfterResponse } from "@/lib/after-response"
import { loggerFor } from "@/lib/logger"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, EpicTestTelemetryHour, type IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import { BatchRefused, checkWindow, hourOf, parseBatch, TELEMETRY_LIMITS, TELEMETRY_RETENTION_MS, type TelemetryBatch } from "../contract"
import { extendCatalog, mergeSeries, type BatchReceipt } from "../merge"
import { publicationOf, publicationState, settlePublications } from "./credential"
import { notifyReception } from "./events"

/** Recepção dos lotes de telemetria de teste (OPE-293). Só responde sucesso depois de gravar. */

const log = loggerFor({ module: "epics-telemetry" })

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
const hashOf = (batch: TelemetryBatch) => createHash("sha256").update(JSON.stringify(canonical(batch))).digest("hex")

async function readBody(req: Request): Promise<unknown> {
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

/** Conta o envio na hora corrente, somando os processos. */
async function reserveRate({ _id }: IEpicTestPublication, now: Date): Promise<void> {
    const hour = hourOf(now)
    const count = () => EpicTestPublication.updateOne({ _id, "rate.hour": hour, "rate.count": { $lt: TELEMETRY_LIMITS.batchesPerHour } }, { $inc: { "rate.count": 1 } })
    if ((await count()).matchedCount) return
    const opened = await EpicTestPublication.updateOne({ _id, $or: [{ rate: null }, { "rate.hour": { $lt: hour } }] }, { $set: { rate: { hour, count: 1 } } })
    // Outro pedido pode ter aberto a hora no meio do caminho.
    if (opened.matchedCount || (await count()).matchedCount) return
    throw new BatchRefused("RATE_LIMITED", [], Math.ceil((Number(hour) + 3_600_000 - Number(now)) / 1000))
}

/** O mesmo lote já somado: devolve o recibo ou recusa o conteúdo diferente. */
function receiptOf(batches: readonly BatchReceipt[], id: string, hash: string): BatchReceipt | null {
    const known = batches.find((item) => item.id === id)
    if (known && known.hash !== hash) throw new BatchRefused("BATCH_CONFLICT")
    return known ?? null
}

async function reserveCatalog(id: IEpicTestPublication["_id"], batch: TelemetryBatch): Promise<boolean> {
    const current = await EpicTestPublication.findOne({ _id: id }).lean()
    if (!current) throw new BatchRefused("UNAUTHENTICATED")
    const catalog = extendCatalog(current.catalog, batch)
    if (!catalog) return true
    return (await EpicTestPublication.updateOne({ _id: id, catalogRevision: current.catalogRevision }, { $set: { catalog, catalogRevision: current.catalogRevision + 1 } })).matchedCount > 0
}

/** Soma o lote na hora dele. A soma e o registro do lote são uma gravação só, condicionada à revisão lida. */
async function store(publication: IEpicTestPublication, batch: TelemetryBatch, hour: Date, receipt: BatchReceipt): Promise<{ status: AcceptedBatch["status"]; at: Date }> {
    const publicationId = String(publication._id)
    const elsewhere = await EpicTestTelemetryHour.findOne({ publicationId, "batches.id": batch.batch }).lean()
    const seen = elsewhere && receiptOf(elsewhere.batches, batch.batch, receipt.hash)
    if (seen) return { status: "duplicate", at: new Date(seen.at) }
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt++) {
        const current = await EpicTestTelemetryHour.findOne({ publicationId, hour }).lean()
        const known = current && receiptOf(current.batches, batch.batch, receipt.hash)
        if (known) return { status: "duplicate", at: new Date(known.at) }
        const series = mergeSeries(current?.series ?? [], batch.measurements)
        if (series.length > TELEMETRY_LIMITS.seriesPerHour) throw new BatchRefused("CARDINALITY_EXCEEDED", [{ path: "measurements", message: `Máximo de ${TELEMETRY_LIMITS.seriesPerHour} séries por hora` }])
        // Os nomes entram antes: uma medição gravada sempre tem a operação dela na publicação.
        if (!(await reserveCatalog(publication._id, batch))) continue
        if (current) {
            const saved = await EpicTestTelemetryHour.updateOne({ _id: current._id, revision: current.revision }, { $set: { series, batches: [...current.batches, receipt], revision: current.revision + 1 } })
            if (saved.matchedCount) return { status: "accepted", at: receipt.at }
            continue
        }
        try {
            await EpicTestTelemetryHour.create({ publicationId, hour, revision: 1, series, batches: [receipt], expiresAt: new Date(Number(hour) + TELEMETRY_RETENTION_MS) })
            return { status: "accepted", at: receipt.at }
        } catch (error) {
            if (!isDuplicateKey(error)) throw error
        }
    }
    throw new BatchRefused("STORAGE_UNAVAILABLE")
}

/** Recusas que o emissor resolve sozinho não viram problema na tela. */
const SILENT_REFUSALS: ReadonlySet<string> = new Set(["PUBLICATION_PENDING", "PUBLICATION_ENDED", "UNAUTHENTICATED", "STORAGE_UNAVAILABLE"])

async function recordRefusal(publication: IEpicTestPublication, refusal: BatchRefused, now: Date): Promise<void> {
    if (SILENT_REFUSALS.has(refusal.code)) return
    const [first] = refusal.details
    await EpicTestPublication.updateOne({ _id: publication._id }, { $inc: { refused: 1 }, $set: { lastRefusedAt: now, lastRefusal: { code: refusal.code, path: first?.path ?? null, message: first?.message ?? refusal.message } } })
    await notifyReception(publication, "refused", now)
}

async function receive(req: Request, publication: IEpicTestPublication, now: Date): Promise<AcceptedBatch> {
    const state = publicationState(publication, await EpicEnvironment.findById(publication.environmentId).lean())
    if (state === "ended") throw new BatchRefused("PUBLICATION_ENDED")
    if (state === "pending") throw new BatchRefused("PUBLICATION_PENDING")
    await reserveRate(publication, now)
    const batch = parseBatch(await readBody(req))
    const { from, to, hour } = checkWindow(batch, new Date(publication.createdAt), now)
    const receipt: BatchReceipt = { id: batch.batch, hash: hashOf(batch), emitter: batch.emitter, sequence: batch.sequence, from, to, at: now, received: batch.collection.received, discarded: batch.collection.discarded, sampling: batch.collection.sampling }
    const { status, at } = await store(publication, batch, hour, receipt)
    // A publicação entrou no ar, mas quem a conduzia parou antes de marcar.
    if (!publication.activatedAt) await settlePublications(publication.environmentId)
    await EpicTestPublication.updateOne({ _id: publication._id }, { $set: { lastReceivedAt: now }, $inc: { [status === "accepted" ? "accepted" : "duplicated"]: 1 } })
    runAfterResponse("epic-telemetry-received", () => notifyReception(publication, "received", now))
    return { status, batch: batch.batch, receivedAt: at.toISOString() }
}

/** Confere e grava um lote. Lança `BatchRefused`; sem credencial válida, nada é gravado. */
export async function ingestBatch(req: Request, now = new Date()): Promise<AcceptedBatch> {
    if (req.headers.has("origin") || req.headers.has("sec-fetch-site")) throw new BatchRefused("SERVER_ONLY")
    try {
        await dbConnect()
        const publication = await publicationOf(req.headers.get("authorization"), now)
        if (!publication) throw new BatchRefused("UNAUTHENTICATED")
        try {
            return await receive(req, publication, now)
        } catch (error) {
            if (error instanceof BatchRefused) await recordRefusal(publication, error, now)
            throw error
        }
    } catch (error) {
        if (error instanceof BatchRefused) throw error
        log.error({ reason: error instanceof Error ? error.name : "unknown" }, "[epics] Lote de telemetria de teste não gravado")
        throw new BatchRefused("STORAGE_UNAVAILABLE")
    }
}
