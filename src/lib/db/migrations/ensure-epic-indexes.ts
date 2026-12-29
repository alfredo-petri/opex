/**
 * OPE-272: índices dos épicos, das dependências e da sincronização de vínculos com o GitHub (inclusive os únicos que
 * impedem vínculo duplicado) e, na OPE-291, o que permite uma só entrega final aberta por branch de épico; na OPE-290,
 * o de uma só sincronização aberta por branch e o de uma porta por ambiente de teste; na OPE-293, os da telemetria de teste,
 * com a exclusão automática (TTL). Só cria índices:
 * não converte nem altera nenhuma tarefa. Idempotente; roda dentro do `dbConnect()` (não chama `dbConnect` de novo, para
 * não travar o registro).
 */
export async function ensureEpicIndexes(): Promise<void> {
    const { Epic, EpicOperation, TaskDelivery, TaskDependency, TaskRelationSync } = await import("@/lib/db/models/Epic")
    const { EpicPromotion } = await import("@/lib/db/models/EpicPromotion")
    const { EpicBranchSync, EpicEnvironment } = await import("@/lib/db/models/EpicBranches")
    const { EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour } = await import("@/lib/db/models/EpicTelemetry")
    const models = [EpicPromotion, Epic, TaskDependency, TaskDelivery, TaskRelationSync, EpicOperation, EpicBranchSync, EpicEnvironment, EpicTestPublication, EpicTestTelemetryHour, EpicTestTelemetryBatch]
    await Promise.all(models.map((model) => model.createIndexes()))
}
