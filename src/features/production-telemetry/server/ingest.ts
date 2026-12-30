import { BatchRefused, checkWindow, TELEMETRY_LIMITS } from "@/features/epics/telemetry/contract"
import { extendCatalog, type BatchReceipt } from "@/features/epics/telemetry/merge"
import { claimBatch, hashOfBatch, openHour, readBody, requireServerCall, reserveRate, storeInHour, type AcceptedBatch } from "@/features/epics/telemetry/server/reception"
import { findObservedProject } from "@/features/observability/server/registry"
import { runAfterResponse } from "@/lib/after-response"
import { dbConnect } from "@/lib/db"
import { ProductionTelemetryBatch, ProductionTelemetryHour, ProductionTelemetryRelease, ProductionTelemetrySource, type IProductionTelemetryHour } from "@/lib/db/models/ProductionTelemetry"
import { loggerFor } from "@/lib/logger"
import { telemetry } from "@/lib/telemetry/server"
import { BATCHES_RETENTION_MS, HOURS_RETENTION_MS, parseProductionBatch, type ProductionBatch, type ProductionErrorCode } from "../contract"
import { isReceiving, senderOf, type Sender } from "./credential"
import { notifyReception } from "./events"
import { countIngest, resultOf } from "./metrics"
import { provenRelease, requireOnAir, type AirRelease } from "./releases"

/** Recepção da telemetria de produção (OPE-294). Só responde sucesso depois de gravar. */

const log = loggerFor({ module: "production-telemetry" })

const releaseKey = (project: string, releaseId: string) => `${project}|${releaseId}`

const countBatch = (project: string, now: Date) =>
    reserveRate(
        now,
        async (hour) => (await ProductionTelemetrySource.updateOne({ _id: project, "rate.hour": hour, "rate.count": { $lt: TELEMETRY_LIMITS.batchesPerHour } }, { $inc: { "rate.count": 1 } })).matchedCount > 0,
        async (hour) => (await ProductionTelemetrySource.updateOne({ _id: project, $or: [{ rate: null }, { "rate.hour": { $lt: hour } }] }, { $set: { rate: { hour, count: 1 } } })).matchedCount > 0,
    )

/** Só versões comprovadas ganham registro: um commit inventado não cria nada. */
async function openRelease(project: string, release: AirRelease, now: Date): Promise<void> {
    await ProductionTelemetryRelease.updateOne(
        { _id: releaseKey(project, release.id) },
        { $setOnInsert: { project, releaseId: release.id, commit: release.commit, catalog: { operations: [], dimensions: [] }, catalogRevision: 0, duplicated: 0, refused: {}, firstReceivedAt: now }, $max: { expiresAt: new Date(Number(now) + HOURS_RETENTION_MS) } },
        { upsert: true },
    )
}

async function reserveCatalog(key: string, batch: ProductionBatch): Promise<boolean> {
    const current = await ProductionTelemetryRelease.findById(key).lean()
    if (!current) return false
    const catalog = extendCatalog(current.catalog, batch, "versão")
    if (!catalog) return true
    return (await ProductionTelemetryRelease.updateOne({ _id: key, catalogRevision: current.catalogRevision }, { $set: { catalog, catalogRevision: current.catalogRevision + 1 } })).matchedCount > 0
}

async function store(sender: Sender, releaseId: string, batch: ProductionBatch, hour: Date, receipt: BatchReceipt) {
    const project = sender.source._id
    await claimBatch(
        receipt.hash,
        () => ProductionTelemetryBatch.create({ project, releaseId, batch: batch.batch, hash: receipt.hash, hour, measurements: batch.measurements, expiresAt: new Date(Number(hour) + BATCHES_RETENTION_MS) }),
        () => ProductionTelemetryBatch.findOne({ project, batch: batch.batch }).lean(),
    )
    return storeInHour<IProductionTelemetryHour>(batch.measurements, receipt, {
        open: () =>
            openHour<IProductionTelemetryHour>(
                () => ProductionTelemetryHour.findOne({ project, releaseId, hour }).lean(),
                () => ProductionTelemetryHour.create({ project, releaseId, hour, revision: 0, series: [], batches: [], expiresAt: new Date(Number(hour) + HOURS_RETENTION_MS) }),
            ),
        // Lida depois da revisão: revogar muda a revisão, e o lote que estava no meio do caminho é recusado.
        assertReceiving: async () => {
            if (!(await isReceiving(sender, new Date()))) throw new BatchRefused("UNAUTHENTICATED")
        },
        reserveCatalog: () => reserveCatalog(releaseKey(project, releaseId), batch),
        save: async ({ _id, revision }, totals) => (await ProductionTelemetryHour.updateOne({ _id, revision }, { $set: totals })).matchedCount > 0,
    })
}

/** O que se sabe do lote até a recusa, para contá-la na versão certa. */
interface Progress {
    commit: string | null
    release: AirRelease | null
}

async function recordRefusal(project: string, refusal: BatchRefused, { commit, release }: Progress, now: Date): Promise<void> {
    const code = refusal.code as ProductionErrorCode
    // O emissor resolve sozinho ou já não tem acesso.
    if (code === "UNAUTHENTICATED" || code === "STORAGE_UNAVAILABLE") return
    if (code === "RELEASE_PENDING") await ProductionTelemetrySource.updateOne({ _id: project }, { $set: { unproven: commit && { commit, at: now } } })
    else {
        const [first] = refusal.details
        const counted = { $inc: { [`refused.${code}`]: 1 } }
        await ProductionTelemetrySource.updateOne({ _id: project }, { ...counted, $set: { lastRefusal: { code, path: first?.path ?? null, message: first?.message ?? refusal.message, at: now } } })
        if (release) await ProductionTelemetryRelease.updateOne({ _id: releaseKey(project, release.id) }, counted)
    }
    await notifyReception(project, now)
}

/** O lote já está gravado: uma falha aqui não pode fazer o emissor reenviá-lo. Os aceitos são contados pelos próprios recibos. */
async function settle(project: string, release: AirRelease, status: AcceptedBatch["status"], commit: string): Promise<void> {
    const repeated = { $inc: { duplicated: 1 } }
    try {
        await Promise.all([
            ...(status === "duplicate" ? [ProductionTelemetrySource.updateOne({ _id: project }, repeated), ProductionTelemetryRelease.updateOne({ _id: releaseKey(project, release.id) }, repeated)] : []),
            ProductionTelemetrySource.updateOne({ _id: project, "unproven.commit": commit }, { $set: { unproven: null } }),
        ])
    } catch (error) {
        log.warn({ reason: error instanceof Error ? error.name : "unknown" }, "[production-telemetry] Situação não atualizada")
    }
}

async function receive(req: Request, sender: Sender, progress: Progress, now: Date): Promise<AcceptedBatch> {
    const projectId = sender.source._id
    const project = await findObservedProject(projectId)
    if (!project || !(await isReceiving(sender, now))) throw new BatchRefused("UNAUTHENTICATED")
    await countBatch(projectId, now)
    const batch = parseProductionBatch(await readBody(req))
    const { commit } = batch.release
    progress.commit = commit
    const release = await provenRelease(project, commit, now)
    progress.release = release
    const { from, to, hour } = checkWindow(batch, new Date(0), now)
    await requireOnAir(project, release, { from, to }, now)
    await openRelease(projectId, release, now)
    const receipt: BatchReceipt = { id: batch.batch, hash: hashOfBatch(batch), emitter: batch.emitter, sequence: batch.sequence, from, to, at: now, received: batch.collection.received, discarded: batch.collection.discarded, sampling: batch.collection.sampling }
    const { status, at } = await store(sender, release.id, batch, hour, receipt)
    await settle(projectId, release, status, commit)
    runAfterResponse("production-telemetry-received", () => notifyReception(projectId, now))
    return { status, batch: batch.batch, receivedAt: at.toISOString() }
}

/** Confere e grava um lote. Lança `BatchRefused`; sem credencial válida, nada é gravado. */
async function ingest(req: Request, now: Date): Promise<AcceptedBatch> {
    requireServerCall(req)
    try {
        await dbConnect()
        const sender = await senderOf(req.headers.get("authorization"), now)
        if (!sender) throw new BatchRefused("UNAUTHENTICATED")
        const progress: Progress = { commit: null, release: null }
        const outcome = await telemetry.measure("observability.telemetry.ingest", async () => {
            try {
                return await receive(req, sender, progress, now)
            } catch (error) {
                // Uma recusa é resposta esperada; só a falha do Opex conta como erro da operação.
                if (error instanceof BatchRefused && error.code !== "STORAGE_UNAVAILABLE") return error
                throw error
            }
        })
        if (!(outcome instanceof BatchRefused)) return outcome
        await recordRefusal(sender.source._id, outcome, progress, now)
        throw outcome
    } catch (error) {
        if (error instanceof BatchRefused) throw error
        log.error({ reason: error instanceof Error ? error.name : "unknown" }, "[production-telemetry] Lote não gravado")
        throw new BatchRefused("STORAGE_UNAVAILABLE")
    }
}

export async function ingestProductionBatch(req: Request, now = new Date()): Promise<AcceptedBatch> {
    try {
        const accepted = await ingest(req, now)
        countIngest(accepted.status)
        return accepted
    } catch (error) {
        if (error instanceof BatchRefused) countIngest(resultOf(error))
        throw error
    }
}
