import { PRODUCTION_STATUS } from "@/features/production-telemetry/status"
import { formatValue } from "./facts"
import type { ReleaseReading } from "@/features/production-telemetry/detail"
import type { TestReading } from "@/features/epics/telemetry/server/read"
import type { DetailReadInput } from "../schemas"
import type { DetailDataDto, FactDraft } from "../types"
import { factsFromTestComparison, factsFromTestOperations, readTestFacts, type TestFactContext } from "./test-facts"

/** Fatos dos dados detalhados de produção (OPE-294): cada leitura é de uma versão só, e nada soma versões. */

const asReading = ({ batches, ...reading }: ReleaseReading): TestReading => ({ ...reading, batches: batches.length })
const contextOf = (projectId: string, { release, period }: ReleaseReading): TestFactContext => ({ origin: { projectId, release }, window: period })

/** Fatos da coleta, com as comparações separadas para virem antes de tudo. */
export function factsOfRelease(projectId: string, reading: ReleaseReading): { pairs: FactDraft[]; operations: FactDraft[] } {
    const context = contextOf(projectId, reading)
    return { pairs: factsFromTestComparison(asReading(reading), context).facts, operations: factsFromTestOperations(asReading(reading), context) }
}

export const readDetailFacts = (projectId: string, reading: ReleaseReading, input: DetailReadInput) => readTestFacts(asReading(reading), contextOf(projectId, reading), input)

const STATES = { empty: "envia telemetria, e nada chegou no período", failed: "não foi possível ler agora", off: "não envia telemetria detalhada" }

/** O que há em cada versão, no texto entregue ao agente. Os valores vão nos fatos. */
export function detailBlock({ projects }: DetailDataDto): string {
    return projects
        .flatMap(({ id, name, state, releases, omitted, warning, excluded, reception }) => {
            const late = [...(warning ? [warning] : []), ...excluded].map((gap) => `  lacuna | ${gap}`)
            if (state !== "data") return [`Projeto ${id} (${name}): ${STATES[state]}${reception ? ` | coleta agora: ${PRODUCTION_STATUS[reception.status].label}` : ""}`, ...late]
            return [
                `Projeto ${id} (${name})${omitted ? ` | mais ${omitted} versões com dados ficaram de fora` : ""}`,
                ...late,
                ...releases.flatMap(({ release, period, coverage, time, missing, gaps }) => [
                    `Versão ${release.id} (${release.label}) | ${period.from} a ${period.to} | cobertura ${coverage.ratio === null ? "desconhecida" : formatValue(coverage.ratio, "fração")}`,
                    ...time.slice(0, 10).map(({ operation, label, metric, side, totalMs, count }) => `  tempo acumulado | ${operation} | ${label} | ${metric}${side ? ` | ${side}` : ""} | ${formatValue(totalMs, "ms")} em ${count} medições`),
                    ...missing.slice(0, 5).map(({ operation, label, context, sides, need }) => `  falta para comparar | ${operation} | ${label}${context.length ? ` (${context.map((item) => `${item.label}: ${item.value}`).join(", ")})` : ""} | ${sides.map(({ value, sample }) => `${value} ${sample} de ${need}`).join("; ")}`),
                    ...gaps.map((gap) => `  lacuna | ${gap}`),
                ]),
            ]
        })
        .join("\n")
}
