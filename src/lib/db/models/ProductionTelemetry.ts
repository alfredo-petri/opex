import { Schema, model, models, type Model, type Types } from "mongoose"
import type { Measurement } from "@/features/epics/telemetry/contract"
import type { BatchReceipt, TelemetryCatalog } from "@/features/epics/telemetry/merge"
import type { ProductionErrorCode } from "@/features/production-telemetry/contract"

/**
 * Telemetria de produção (OPE-294), ver `aicontext/modules/production-telemetry.md`:
 * - `production_telemetry_sources`: a credencial de cada projeto e o que a recepção contou;
 * - `production_telemetry_releases`: nomes e contagens de cada versão que enviou dados;
 * - `production_telemetry_hours`: os agregados somados, um documento por projeto, versão e hora;
 * - `production_telemetry_batches`: cada lote com a janela dele, único por projeto.
 */

export interface IProductionCredential {
    id: string
    /** SHA-256 do segredo: o valor só aparece uma vez, ao gerar. */
    hash: string
    createdAt: Date
}

export type RefusalCounts = Partial<Record<ProductionErrorCode, number>>

export interface IProductionRefusal {
    code: ProductionErrorCode
    /** Caminho e mensagem do primeiro problema, nunca o valor recebido. */
    path: string | null
    message: string
    at: Date
}

export interface IProductionTelemetrySource {
    /** Projeto da Observabilidade. */
    _id: string
    /** `null` = nunca configurada ou revogada. */
    current: IProductionCredential | null
    previous: (IProductionCredential & { until: Date }) | null
    /** Muda a cada credencial gerada ou revogada. */
    revision: number
    configuredAt: Date | null
    revokedAt: Date | null
    rate: { hour: Date; count: number } | null
    accepted: number
    duplicated: number
    refused: RefusalCounts
    lastReceivedAt: Date | null
    lastRefusal: IProductionRefusal | null
    /** Último commit recebido sem deploy comprovado. */
    unproven: { commit: string; at: Date } | null
    /** Última procura de um deploy por causa de um lote. */
    proofAt: Date | null
    notifiedAt: Date | null
    notifiedAs: string | null
}

const counters = { accepted: { type: Number, default: 0 }, duplicated: { type: Number, default: 0 }, refused: { type: Schema.Types.Mixed, default: () => ({}) } }

const ProductionTelemetrySourceSchema = new Schema<IProductionTelemetrySource>(
    {
        _id: { type: String, required: true },
        current: { type: Schema.Types.Mixed, default: null },
        previous: { type: Schema.Types.Mixed, default: null },
        revision: { type: Number, default: 0 },
        configuredAt: { type: Date, default: null },
        revokedAt: { type: Date, default: null },
        rate: { type: Schema.Types.Mixed, default: null },
        ...counters,
        lastReceivedAt: { type: Date, default: null },
        lastRefusal: { type: Schema.Types.Mixed, default: null },
        unproven: { type: Schema.Types.Mixed, default: null },
        proofAt: { type: Date, default: null },
        notifiedAt: { type: Date, default: null },
        notifiedAs: { type: String, default: null },
    },
    { collection: "production_telemetry_sources", versionKey: false, minimize: false },
)
ProductionTelemetrySourceSchema.index({ "current.id": 1 })
ProductionTelemetrySourceSchema.index({ "previous.id": 1 })

export interface IProductionTelemetryRelease {
    /** `projeto|versão`. */
    _id: string
    project: string
    /** O mesmo da Observabilidade: os 12 primeiros caracteres do commit. */
    releaseId: string
    commit: string
    catalog: TelemetryCatalog
    catalogRevision: number
    accepted: number
    duplicated: number
    refused: RefusalCounts
    firstReceivedAt: Date
    lastReceivedAt: Date | null
    expiresAt: Date
}

const ProductionTelemetryReleaseSchema = new Schema<IProductionTelemetryRelease>(
    {
        _id: { type: String, required: true },
        project: { type: String, required: true },
        releaseId: { type: String, required: true },
        commit: { type: String, required: true },
        catalog: { type: Schema.Types.Mixed, default: () => ({ operations: [], dimensions: [] }) },
        catalogRevision: { type: Number, default: 0 },
        ...counters,
        firstReceivedAt: { type: Date, required: true },
        lastReceivedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true },
    },
    { collection: "production_telemetry_releases", versionKey: false, minimize: false },
)
ProductionTelemetryReleaseSchema.index({ project: 1, lastReceivedAt: -1 })
ProductionTelemetryReleaseSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export interface IProductionTelemetryHour {
    _id: Types.ObjectId
    project: string
    releaseId: string
    hour: Date
    /** Muda a cada lote e quando a credencial é revogada: a gravação de um lote é condicionada a ela. */
    revision: number
    series: Measurement[]
    batches: BatchReceipt[]
    expiresAt: Date
}

const ProductionTelemetryHourSchema = new Schema<IProductionTelemetryHour>(
    {
        project: { type: String, required: true },
        releaseId: { type: String, required: true },
        hour: { type: Date, required: true },
        revision: { type: Number, required: true },
        series: { type: Schema.Types.Mixed, default: () => [] },
        batches: { type: Schema.Types.Mixed, default: () => [] },
        expiresAt: { type: Date, required: true },
    },
    { collection: "production_telemetry_hours", versionKey: false, minimize: false },
)
ProductionTelemetryHourSchema.index({ project: 1, releaseId: 1, hour: 1 }, { unique: true })
ProductionTelemetryHourSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

/** Reserva do identificador e medições do lote. Ele só conta quando o recibo dele está na hora. */
export interface IProductionTelemetryBatch {
    _id: Types.ObjectId
    project: string
    releaseId: string
    batch: string
    hash: string
    hour: Date
    measurements: Measurement[]
    expiresAt: Date
}

const ProductionTelemetryBatchSchema = new Schema<IProductionTelemetryBatch>(
    {
        project: { type: String, required: true },
        releaseId: { type: String, required: true },
        batch: { type: String, required: true },
        hash: { type: String, required: true },
        hour: { type: Date, required: true },
        measurements: { type: Schema.Types.Mixed, default: () => [] },
        expiresAt: { type: Date, required: true },
    },
    { collection: "production_telemetry_batches", versionKey: false, minimize: false },
)
ProductionTelemetryBatchSchema.index({ project: 1, batch: 1 }, { unique: true })
ProductionTelemetryBatchSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const ProductionTelemetrySource: Model<IProductionTelemetrySource> = (models.ProductionTelemetrySource as Model<IProductionTelemetrySource>) ?? model<IProductionTelemetrySource>("ProductionTelemetrySource", ProductionTelemetrySourceSchema)
export const ProductionTelemetryRelease: Model<IProductionTelemetryRelease> = (models.ProductionTelemetryRelease as Model<IProductionTelemetryRelease>) ?? model<IProductionTelemetryRelease>("ProductionTelemetryRelease", ProductionTelemetryReleaseSchema)
export const ProductionTelemetryHour: Model<IProductionTelemetryHour> = (models.ProductionTelemetryHour as Model<IProductionTelemetryHour>) ?? model<IProductionTelemetryHour>("ProductionTelemetryHour", ProductionTelemetryHourSchema)
export const ProductionTelemetryBatch: Model<IProductionTelemetryBatch> = (models.ProductionTelemetryBatch as Model<IProductionTelemetryBatch>) ?? model<IProductionTelemetryBatch>("ProductionTelemetryBatch", ProductionTelemetryBatchSchema)
