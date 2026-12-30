/**
 * OPE-294: índices da telemetria de produção, inclusive os que apagam o que venceu. Só cria índices. Idempotente; roda dentro do
 * `dbConnect()` (não chama `dbConnect` de novo, para não travar o registro).
 */
export async function ensureProductionTelemetryIndexes(): Promise<void> {
    const { ProductionTelemetryBatch, ProductionTelemetryHour, ProductionTelemetryRelease, ProductionTelemetrySource } = await import("@/lib/db/models/ProductionTelemetry")
    await Promise.all([ProductionTelemetrySource, ProductionTelemetryRelease, ProductionTelemetryHour, ProductionTelemetryBatch].map((model) => model.createIndexes()))
}
