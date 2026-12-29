import { Schema, model, models, type Model, type Types } from "mongoose"
import type { Measurement, TelemetryErrorCode } from "@/features/epics/telemetry/contract"
import type { BatchReceipt, TelemetryCatalog } from "@/features/epics/telemetry/merge"
import type { IEpicEnvironmentDelivery } from "./EpicBranches"

/**
 * Telemetria dos ambientes de teste (OPE-293), ver `aicontext/modules/epic-test-telemetry.md`:
 * - `epic_test_publications`: cada publicação que recebe dados, com o hash da credencial dela;
 * - `epic_test_telemetry_hours`: os agregados somados, um documento por publicação e hora;
 * - `epic_test_telemetry_batches`: cada lote com a janela dele, único por publicação.
 */

export interface ITestRefusal {
    code: TelemetryErrorCode
    /** Caminhos e mensagens do primeiro problema, nunca o valor recebido. */
    path: string | null
    message: string
}

export interface IEpicTestPublication {
    _id: Types.ObjectId
    environmentId: string
    epicId: string
    projectId: string
    repo: string
    /** Tentativa que gerou a credencial: identifica a publicação deste repositório. */
    attempt: string
    /** A mesma dos repositórios publicados juntos. */
    publicationId: string
    sha: string
    branch: string
    deliveries: IEpicEnvironmentDelivery[]
    /** SHA-256 do segredo: o valor só existe no `.env` do ambiente. */
    tokenHash: string
    credentialExpiresAt: Date
    /** O Compose entrega as variáveis a algum serviço. */
    delivered: boolean
    createdAt: Date
    /** Entrou no ar. `null` = em publicação, ou a publicação falhou. */
    activatedAt: Date | null
    endedAt: Date | null
    revokedAt: Date | null
    /** Apagada nesta data (TTL); `null` enquanto está no ar. */
    expiresAt: Date | null
    catalog: TelemetryCatalog
    catalogRevision: number
    /** Envios autenticados na hora corrente. */
    rate: { hour: Date; count: number } | null
    accepted: number
    duplicated: number
    refused: number
    lastReceivedAt: Date | null
    lastRefusedAt: Date | null
    lastRefusal: ITestRefusal | null
    /** Último aviso às telas: no máximo um por minuto sem mudança de situação. */
    notifiedAt: Date | null
    notifiedAs: string | null
}

const EpicTestPublicationSchema = new Schema<IEpicTestPublication>(
    {
        environmentId: { type: String, required: true },
        epicId: { type: String, required: true },
        projectId: { type: String, required: true },
        repo: { type: String, required: true },
        attempt: { type: String, required: true },
        publicationId: { type: String, required: true },
        sha: { type: String, required: true },
        branch: { type: String, required: true },
        deliveries: { type: [Schema.Types.Mixed] as unknown as IEpicEnvironmentDelivery[], default: [] },
        tokenHash: { type: String, required: true },
        credentialExpiresAt: { type: Date, required: true },
        delivered: { type: Boolean, default: true },
        createdAt: { type: Date, required: true },
        activatedAt: { type: Date, default: null },
        endedAt: { type: Date, default: null },
        revokedAt: { type: Date, default: null },
        expiresAt: { type: Date, default: null },
        catalog: { type: Schema.Types.Mixed, default: () => ({ operations: [], dimensions: [] }) },
        catalogRevision: { type: Number, default: 0 },
        rate: { type: Schema.Types.Mixed, default: null },
        accepted: { type: Number, default: 0 },
        duplicated: { type: Number, default: 0 },
        refused: { type: Number, default: 0 },
        lastReceivedAt: { type: Date, default: null },
        lastRefusedAt: { type: Date, default: null },
        lastRefusal: { type: Schema.Types.Mixed, default: null },
        notifiedAt: { type: Date, default: null },
        notifiedAs: { type: String, default: null },
    },
    { collection: "epic_test_publications", versionKey: false, minimize: false },
)
EpicTestPublicationSchema.index({ environmentId: 1, createdAt: -1 })
EpicTestPublicationSchema.index({ epicId: 1, activatedAt: -1 })
EpicTestPublicationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export interface IEpicTestTelemetryHour {
    _id: Types.ObjectId
    publicationId: string
    hour: Date
    /** Muda a cada lote e quando a publicação deixa de receber: a gravação de um lote é condicionada a ela. */
    revision: number
    series: Measurement[]
    batches: BatchReceipt[]
    expiresAt: Date
}

const EpicTestTelemetryHourSchema = new Schema<IEpicTestTelemetryHour>(
    {
        /** `_id` do documento de `epic_test_publications`. */
        publicationId: { type: String, required: true },
        hour: { type: Date, required: true },
        revision: { type: Number, required: true },
        series: { type: Schema.Types.Mixed, default: () => [] },
        batches: { type: Schema.Types.Mixed, default: () => [] },
        expiresAt: { type: Date, required: true },
    },
    { collection: "epic_test_telemetry_hours", versionKey: false, minimize: false },
)
EpicTestTelemetryHourSchema.index({ publicationId: 1, hour: 1 }, { unique: true })
EpicTestTelemetryHourSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

/**
 * Reserva do identificador e medições do lote, para ler um trecho que corta a hora. O lote só conta quando o recibo dele está na
 * hora (`epic_test_telemetry_hours`).
 */
export interface IEpicTestTelemetryBatch {
    _id: Types.ObjectId
    publicationId: string
    batch: string
    hash: string
    hour: Date
    measurements: Measurement[]
    expiresAt: Date
}

const EpicTestTelemetryBatchSchema = new Schema<IEpicTestTelemetryBatch>(
    {
        publicationId: { type: String, required: true },
        batch: { type: String, required: true },
        hash: { type: String, required: true },
        hour: { type: Date, required: true },
        measurements: { type: Schema.Types.Mixed, default: () => [] },
        expiresAt: { type: Date, required: true },
    },
    { collection: "epic_test_telemetry_batches", versionKey: false, minimize: false },
)
EpicTestTelemetryBatchSchema.index({ publicationId: 1, batch: 1 }, { unique: true })
EpicTestTelemetryBatchSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const EpicTestPublication: Model<IEpicTestPublication> = (models.EpicTestPublication as Model<IEpicTestPublication>) ?? model<IEpicTestPublication>("EpicTestPublication", EpicTestPublicationSchema)
export const EpicTestTelemetryHour: Model<IEpicTestTelemetryHour> = (models.EpicTestTelemetryHour as Model<IEpicTestTelemetryHour>) ?? model<IEpicTestTelemetryHour>("EpicTestTelemetryHour", EpicTestTelemetryHourSchema)
export const EpicTestTelemetryBatch: Model<IEpicTestTelemetryBatch> = (models.EpicTestTelemetryBatch as Model<IEpicTestTelemetryBatch>) ?? model<IEpicTestTelemetryBatch>("EpicTestTelemetryBatch", EpicTestTelemetryBatchSchema)
