import type { z } from "zod"
import { batchSchema, TELEMETRY_ERRORS, TELEMETRY_LIMITS, TEST_TELEMETRY_PATH, TEST_TELEMETRY_SCHEMA, TEST_TELEMETRY_VERSION, type TelemetryBatch } from "@/features/epics/telemetry/contract"

/** Recepção da telemetria de teste (OPE-293) na especificação: corpo e erros saem do contrato usado pela rota. */

export const PUBLICATION_TOKEN_SCHEME = "publicationToken"

export const publicationTokenScheme = {
    [PUBLICATION_TOKEN_SCHEME]: {
        type: "http",
        scheme: "bearer",
        description: "Credencial da publicação (`mt_pub_…`), criada pelo Opex a cada versão do ambiente de teste e entregue só no `.env` dele (`OPEX_TELEMETRY_TOKEN`). Vale enquanto a versão está no ar. Um token de sistema não é aceito.",
    },
}

export const TEST_BATCH_EXAMPLE: TelemetryBatch = {
    schema: TEST_TELEMETRY_SCHEMA,
    version: TEST_TELEMETRY_VERSION,
    batch: "0b8f6f1e-4a53-4c0e-9d0a-5b1f6f1f2a10",
    emitter: "5d0c2f7a-93b1-4c55-8a6e-0e6b7a1f9c33",
    sequence: 42,
    window: { from: "2026-12-29T18:04:00.000Z", to: "2026-12-29T18:05:00.000Z" },
    collection: { received: 120, discarded: { invalid: 0, limit: 0, expired: 0, transport: 0 }, sampling: 1 },
    dimensions: [{ id: "engine", label: "Motor", comparable: true }],
    operations: [{ id: "campaigns.table.compose", feature: "campaigns", label: "Composição da mesa", parent: null }],
    measurements: [{ operation: "campaigns.table.compose", metric: "duration", kind: "distribution", unit: "ms", dimensions: { engine: "rust" }, count: 120, sum: 840, min: 2, max: 31, limits: [4, 8, 16], buckets: [30, 60, 25, 5] }],
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })

/** Uma resposta por status, com um exemplo por código. */
export function errorResponses(errors: Readonly<Record<string, { status: number; message: string }>>) {
    const byStatus = new Map<number, { code: string; message: string }[]>()
    for (const [code, { status, message }] of Object.entries(errors)) byStatus.set(status, [...(byStatus.get(status) ?? []), { code, message }])
    return Object.fromEntries(
        [...byStatus].map(([status, codes]) => [
            String(status),
            {
                description: codes.map(({ code, message }) => `\`${code}\`: ${message}.`).join(" "),
                ...(status === 429 ? { headers: { "Retry-After": { description: "Segundos até o próximo envio.", schema: { type: "integer" } } } } : {}),
                content: { "application/json": { schema: ref("ApiError"), examples: Object.fromEntries(codes.map(({ code, message }) => [code, { value: { success: false, error: message, code } }])) } },
            },
        ]),
    )
}

export const testTelemetryPaths = {
    [TEST_TELEMETRY_PATH]: {
        post: {
            operationId: "sendTestTelemetryBatch",
            tags: ["Telemetria de teste"],
            summary: "Envia um lote de telemetria de um ambiente de teste",
            description: [
                `Contrato \`${TEST_TELEMETRY_SCHEMA}\` v${TEST_TELEMETRY_VERSION}. Só entre servidores: requisição com \`Origin\` ou \`Sec-Fetch-Site\` é recusada.`,
                `Até ${TELEMETRY_LIMITS.bodyBytes / 1024} KB por lote, sem compactação, e ${TELEMETRY_LIMITS.batchesPerHour} lotes por hora e publicação.`,
                "O mesmo `batch` com o mesmo conteúdo não é somado de novo; com outro conteúdo, responde 409 `BATCH_CONFLICT`.",
                "Reenvie só em falha de rede, `PUBLICATION_PENDING`, 429 e 5xx.",
            ].join("\n"),
            security: [{ [PUBLICATION_TOKEN_SCHEME]: [] }],
            requestBody: { required: true, content: { "application/json": { schema: ref("TestTelemetryBatch"), example: TEST_BATCH_EXAMPLE } } },
            responses: {
                "200": {
                    description: "Lote gravado (`accepted`) ou já conhecido (`duplicate`).",
                    content: { "application/json": { schema: ref("TestTelemetryAccepted"), example: { success: true, data: { status: "accepted", batch: TEST_BATCH_EXAMPLE.batch, receivedAt: "2026-12-29T18:05:02.120Z" } } } },
                },
                ...errorResponses(TELEMETRY_ERRORS),
            },
        },
    },
}

export const testTelemetrySchemas = (fromZod: (schema: z.ZodType, io: "input") => Record<string, unknown>) => ({
    TestTelemetryBatch: fromZod(batchSchema, "input"),
    TestTelemetryAccepted: {
        type: "object",
        properties: {
            success: { const: true },
            data: { type: "object", properties: { status: { enum: ["accepted", "duplicate"] }, batch: { type: "string", format: "uuid" }, receivedAt: { type: "string", format: "date-time" } }, required: ["status", "batch", "receivedAt"] },
        },
        required: ["success", "data"],
    },
})
