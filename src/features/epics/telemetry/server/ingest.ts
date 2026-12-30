import { dbConnect } from "@/lib/db"
import { runAfterResponse } from "@/lib/after-response"
import { loggerFor } from "@/lib/logger"
import { EpicEnvironment } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour, type IEpicTestPublication, type IEpicTestTelemetryHour } from "@/lib/db/models/EpicTelemetry"
import { BatchRefused, checkWindow, parseBatch, TELEMETRY_LIMITS, TELEMETRY_RETENTION_MS, type TelemetryBatch } from "../contract"
import { extendCatalog, type BatchReceipt } from "../merge"
import { isCredentialValid, publicationOf, publicationState, RELEASE_HOLD, settlePublications } from "./credential"
import { notifyReception } from "./events"
import { claimBatch, hashOfBatch, openHour, readBody, requireServerCall, reserveRate, storeInHour, type AcceptedBatch } from "./reception"

/** Recepção dos lotes de telemetria de teste (OPE-293). Só responde sucesso depois de gravar. */

const log = loggerFor({ module: "epics-telemetry" })

export type { AcceptedBatch }

/** Conta o envio na hora corrente, somando os processos. */
const countBatch = ({ _id }: IEpicTestPublication, now: Date) =>
    reserveRate(
        now,
        async (hour) => (await EpicTestPublication.updateOne({ _id, "rate.hour": hour, "rate.count": { $lt: TELEMETRY_LIMITS.batchesPerHour } }, { $inc: { "rate.count": 1 } })).matchedCount > 0,
        async (hour) => (await EpicTestPublication.updateOne({ _id, $or: [{ rate: null }, { "rate.hour": { $lt: hour } }] }, { $set: { rate: { hour, count: 1 } } })).matchedCount > 0,
    )

async function reserveCatalog(id: IEpicTestPublication["_id"], batch: TelemetryBatch): Promise<boolean> {
    const current = await EpicTestPublication.findOne({ _id: id }).lean()
    if (!current) throw new BatchRefused("UNAUTHENTICATED")
    const catalog = extendCatalog(current.catalog, batch)
    if (!catalog) return true
    return (await EpicTestPublication.updateOne({ _id: id, catalogRevision: current.catalogRevision }, { $set: { catalog, catalogRevision: current.catalogRevision + 1 } })).matchedCount > 0
}

/** Confere a vigência no banco, não no que foi lido no começo do pedido. */
async function assertReceiving(id: IEpicTestPublication["_id"], now: Date): Promise<void> {
    const publication = await EpicTestPublication.findOne({ _id: id }).lean()
    if (!publication || !isCredentialValid(publication, now)) throw new BatchRefused("UNAUTHENTICATED")
    const env = await EpicEnvironment.findById(publication.environmentId).lean()
    const state = publicationState(publication, env)
    if (state === "revoked") throw new BatchRefused("UNAUTHENTICATED")
    if (state === "ended") throw new BatchRefused("PUBLICATION_ENDED")
    if (state === "pending") throw new BatchRefused("PUBLICATION_PENDING")
    const hold = env?.telemetryHold
    if (!hold) return
    if (hold.until > now) throw new BatchRefused("STORAGE_UNAVAILABLE")
    // Quem reservou parou antes de gravar. Desfeita a reserva, a mudança dele não entra mais, e a leitura é refeita.
    await EpicEnvironment.updateOne({ _id: env._id, "telemetryHold.token": hold.token }, { $set: RELEASE_HOLD })
    return assertReceiving(id, now)
}

/**
 * Quem troca, encerra ou revoga reserva o ambiente e muda a revisão das horas antes de gravar (`changeAir`): um lote que ficou no meio
 * do caminho perde a gravação e, na nova volta, é recusado.
 */
async function store(publication: IEpicTestPublication, batch: TelemetryBatch, hour: Date, receipt: BatchReceipt): Promise<{ status: AcceptedBatch["status"]; at: Date }> {
    const publicationId = String(publication._id)
    const expiresAt = new Date(Number(hour) + TELEMETRY_RETENTION_MS)
    // O identificador é único na publicação, em qualquer hora.
    await claimBatch(
        receipt.hash,
        () => EpicTestTelemetryBatch.create({ publicationId, batch: batch.batch, hash: receipt.hash, hour, measurements: batch.measurements, expiresAt }),
        () => EpicTestTelemetryBatch.findOne({ publicationId, batch: batch.batch }).lean(),
    )
    return storeInHour<IEpicTestTelemetryHour>(batch.measurements, receipt, {
        open: () =>
            openHour<IEpicTestTelemetryHour>(
                () => EpicTestTelemetryHour.findOne({ publicationId, hour }).lean(),
                () => EpicTestTelemetryHour.create({ publicationId, hour, revision: 0, series: [], batches: [], expiresAt }),
            ),
        assertReceiving: () => assertReceiving(publication._id, new Date()),
        reserveCatalog: () => reserveCatalog(publication._id, batch),
        save: async ({ _id, revision }, totals) => (await EpicTestTelemetryHour.updateOne({ _id, revision }, { $set: totals })).matchedCount > 0,
    })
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
    await assertReceiving(publication._id, now)
    await countBatch(publication, now)
    const batch = parseBatch(await readBody(req))
    const { from, to, hour } = checkWindow(batch, new Date(publication.createdAt), now)
    const receipt: BatchReceipt = { id: batch.batch, hash: hashOfBatch(batch), emitter: batch.emitter, sequence: batch.sequence, from, to, at: now, received: batch.collection.received, discarded: batch.collection.discarded, sampling: batch.collection.sampling }
    const { status, at } = await store(publication, batch, hour, receipt)
    // A publicação entrou no ar, mas quem a conduzia parou antes de marcar.
    if (!publication.activatedAt) await settlePublications(publication.environmentId)
    await EpicTestPublication.updateOne({ _id: publication._id }, { $set: { lastReceivedAt: now }, $inc: { [status === "accepted" ? "accepted" : "duplicated"]: 1 } })
    runAfterResponse("epic-telemetry-received", () => notifyReception(publication, "received", now))
    return { status, batch: batch.batch, receivedAt: at.toISOString() }
}

/** Confere e grava um lote. Lança `BatchRefused`; sem credencial válida, nada é gravado. */
export async function ingestBatch(req: Request, now = new Date()): Promise<AcceptedBatch> {
    requireServerCall(req)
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
