import type { z } from "zod"
import { TELEMETRY_LIMITS } from "@/features/epics/telemetry/contract"
import { PRODUCTION_ENV, PRODUCTION_ERRORS, PRODUCTION_TELEMETRY_PATH, PRODUCTION_TELEMETRY_SCHEMA, PRODUCTION_TELEMETRY_VERSION, productionBatchSchema, type ProductionBatch } from "@/features/production-telemetry/contract"
import { errorResponses, TEST_BATCH_EXAMPLE } from "./test-telemetry"

/** Recepção da telemetria detalhada de produção (OPE-294) na especificação: corpo e erros saem do contrato usado pela rota. */

export const PRODUCTION_TOKEN_SCHEME = "productionTelemetryToken"

export const productionTokenScheme = {
    [PRODUCTION_TOKEN_SCHEME]: {
        type: "http",
        scheme: "bearer",
        description: `Credencial de produção do projeto (\`mt_prd_…\`), gerada em Observabilidade › projeto › Telemetria e lida só pelo servidor da aplicação (\`${PRODUCTION_ENV.token}\`). Não vence; ao trocar, a anterior vale por mais 24 horas. Token de sistema e credencial de teste não são aceitos.`,
    },
}

const EXAMPLE: ProductionBatch = {
    ...TEST_BATCH_EXAMPLE,
    schema: PRODUCTION_TELEMETRY_SCHEMA,
    version: PRODUCTION_TELEMETRY_VERSION,
    release: { commit: "c1bb1fa0d9e84b7f6a5c3e2d1f0a9b8c7d6e5f40" },
    dimensions: [{ id: "engine", label: "Motor", comparable: true, values: [{ id: "classic", label: "Clássico", side: true }, { id: "rust", label: "Rust", side: true }] }],
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })

export const productionTelemetryPaths = {
    [PRODUCTION_TELEMETRY_PATH]: {
        post: {
            operationId: "sendProductionTelemetryBatch",
            tags: ["Telemetria de produção"],
            summary: "Envia um lote de telemetria detalhada de uma aplicação em produção",
            description: [
                `Contrato \`${PRODUCTION_TELEMETRY_SCHEMA}\` v${PRODUCTION_TELEMETRY_VERSION}. Só entre servidores: requisição com \`Origin\` ou \`Sec-Fetch-Site\` é recusada.`,
                "`release.commit` é a versão em execução. O lote só entra com o deploy dela comprovado e a janela dentro do período em que esteve no ar.",
                `Até ${TELEMETRY_LIMITS.bodyBytes / 1024} KB por lote, sem compactação, e ${TELEMETRY_LIMITS.batchesPerHour} lotes por hora e projeto.`,
                "O mesmo `batch` com o mesmo conteúdo não é somado de novo; com outro conteúdo, responde 409 `BATCH_CONFLICT`.",
                "Reenvie só em falha de rede, `RELEASE_PENDING`, 429 e 5xx. Em `RELEASE_ENDED`, descarte o lote e siga com os próximos.",
            ].join("\n"),
            security: [{ [PRODUCTION_TOKEN_SCHEME]: [] }],
            requestBody: { required: true, content: { "application/json": { schema: ref("ProductionTelemetryBatch"), example: EXAMPLE } } },
            responses: {
                "200": {
                    description: "Lote gravado (`accepted`) ou já conhecido (`duplicate`).",
                    content: { "application/json": { schema: ref("TestTelemetryAccepted"), example: { success: true, data: { status: "accepted", batch: EXAMPLE.batch, receivedAt: "2026-12-29T18:05:02.120Z" } } } },
                },
                ...errorResponses(PRODUCTION_ERRORS),
            },
        },
    },
}

export const productionTelemetrySchemas = (fromZod: (schema: z.ZodType, io: "input") => Record<string, unknown>) => ({ ProductionTelemetryBatch: fromZod(productionBatchSchema, "input") })
