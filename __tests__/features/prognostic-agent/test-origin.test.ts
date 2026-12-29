import { describe, expect, it } from "vitest"
import type { Measurement } from "@/features/epics/telemetry/contract"
import type { TestReading } from "@/features/epics/telemetry/server/read"
import { activeKeyOf, PRODUCTION_RUNS } from "@/features/prognostic-agent/constants"
import { factsFromTestComparison, factsFromTestOperations, readTestFacts, testCheck, testDataOf, type TestFactContext } from "@/features/prognostic-agent/logic/test-facts"
import { previewRunSchema, startRunSchema, testReadSchema } from "@/features/prognostic-agent/schemas"
import { testWindow } from "@/features/prognostic-agent/server/origin"

/** Análise de uma publicação de teste (OPE-293): período, base suficiente, fatos e recorte que o agente pode pedir. */

const HOUR = 3_600_000
const ID = "b".repeat(24)
const LIGHT = "campaigns.table.compose.light"
const TABLE = "campaigns.table.compose"
const context: TestFactContext = { origin: { publicationId: ID, projectId: "p1", activatedAt: "2026-12-29T18:00:00.000Z" }, window: { from: "2026-12-29T18:00:00.000Z", to: "2026-12-29T18:10:00.000Z" } }

const timed = (engine: string, count: number, each: number, change: Partial<Extract<Measurement, { kind: "distribution" }>> = {}): Measurement => ({
    operation: LIGHT,
    metric: "duration",
    kind: "distribution",
    unit: "ms",
    dimensions: { engine, gesture: "pan" },
    count,
    sum: count * each,
    min: each,
    max: each,
    limits: [8, 16, 32],
    buckets: [0, 1, 2, 3].map((index) => (index === [8, 16, 32].filter((limit) => each > limit).length ? count : 0)),
    outcomes: { ok: count, error: 0, cancelled: 0 },
    ...change,
})
const pauses = (engine: string, total: number): Measurement => ({ operation: LIGHT, metric: "pauses", kind: "total", unit: "count", dimensions: { engine, gesture: "pan" }, total })

const reading = (series: Measurement[], change: Partial<TestReading> = {}): TestReading => ({
    period: { from: "2026-12-29T18:00:00.000Z", to: "2026-12-29T18:10:00.000Z" },
    series,
    catalog: {
        operations: [
            { id: TABLE, feature: "campaigns", label: "Composição da mesa", parent: null },
            { id: LIGHT, feature: "campaigns", label: "Luz e sombras", parent: TABLE },
        ],
        dimensions: [
            { id: "engine", label: "Motor", comparable: true },
            { id: "gesture", label: "Gesto", comparable: false },
        ],
    },
    batches: 2,
    losses: { missingBatches: 0, discarded: { invalid: 0, limit: 0, expired: 0, transport: 0 }, sampling: 1 } as TestReading["losses"],
    coverage: { ratio: 1, holes: [] },
    ...change,
})

describe("período", () => {
    const origin = { activatedAt: "2026-12-29T18:00:00.000Z", endedAt: null }
    const start = Date.parse(origin.activatedAt)

    it("fica dentro da vida da publicação e aceita menos de 24 horas", () => {
        const now = start + HOUR
        expect(testWindow({ period: "all" }, origin, now)).toEqual({ from: start, to: now, previousFrom: start })
        expect(testWindow({ period: "24h" }, origin, now)).toMatchObject({ from: start, to: now })
        expect(testWindow({ period: "24h" }, { ...origin, endedAt: new Date(start + 72 * HOUR).toISOString() }, start + 500 * HOUR)).toMatchObject({ from: start + 48 * HOUR, to: start + 72 * HOUR })
    })

    it("recusa datas em que a versão não estava no ar", () => {
        expect(() => testWindow({ from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" }, origin, start + HOUR)).toThrow(/não esteve no ar/)
    })

    it("cada origem só aceita os próprios períodos", () => {
        const accepts = (input: object) => previewRunSchema.safeParse({ epicId: ID, taskIds: [], ...input }).success
        expect([accepts({ publicationId: ID, period: "all" }), accepts({ period: "7d" }), accepts({ period: "all" })]).toEqual([true, true, false])
        expect(startRunSchema.safeParse({ key: "clique-123", epicId: ID, publicationId: "outra", period: "all" }).success).toBe(false)
    })
})

describe("base suficiente", () => {
    it("basta uma operação com 30 medições; as outras mostram a lacuna", () => {
        const data = testDataOf(reading([timed("rust", 30, 4)]), context)
        expect(data.operations.map(({ id, count, gap }) => [id, count, gap === null])).toEqual([[TABLE, 0, false], [LIGHT, 30, true]])
        expect(testCheck(data, "Versão", context.origin.activatedAt)).toMatchObject({ taskId: null, ready: true, count: 30, missing: [] })
        expect(testDataOf(reading([timed("rust", 29, 4)]), context).ready).toBe(false)
    })

    it("distingue falta de lotes, falta de uso e pouca amostra", () => {
        const codes = (value: TestReading) => testCheck(testDataOf(value, context), "Versão", context.origin.activatedAt).missing.map(({ code }) => code)
        expect(codes(reading([], { batches: 0, coverage: { ratio: null, holes: [] } }))).toEqual(["source"])
        expect(codes(reading([]))).toEqual(["usage"])
        expect(codes(reading([timed("rust", 5, 4)]))).toEqual(["sample"])
        expect(codes(reading([timed("rust", 50, 4)], { coverage: { ratio: 0.4, holes: [] } }))).toEqual(["coverage"])
    })

    it("um motor só vira lacuna, nunca comparação", () => {
        const only = reading([timed("rust", 120, 7)])
        expect(factsFromTestComparison(only, context).facts).toEqual([])
        expect(testDataOf(only, context).gaps.join(" ")).toContain('só há medições de "rust"')
    })
})

describe("fatos", () => {
    const both = reading([timed("rust", 120, 7), timed("ts", 60, 14), pauses("rust", 12), pauses("ts", 30)])

    it("compara os lados com as mesmas condições, sem tarefa nem ambiente de produção", () => {
        const { facts } = factsFromTestComparison(both, context)
        const average = facts.find(({ metric }) => metric === "average")!
        expect(average).toMatchObject({ value: 14, denominator: 60, taskId: null, environment: "preview", reference: { label: "Motor: rust", value: 7, denominator: 120, comparable: true }, test: { publicationId: ID, metric: "duration" } })
        // Uso diferente entre os lados não é resultado.
        expect(facts.some(({ metric }) => metric === "usage")).toBe(false)
        expect(facts.some(({ metric }) => metric === "p95")).toBe(false)
    })

    it("cada comparação usa a amostra da própria medida, nunca a de outra da mesma operação", () => {
        const wait = (engine: string, count: number) => timed(engine, count, 5, { metric: "wait" })
        const { facts } = factsFromTestComparison(reading([timed("rust", 120, 7), timed("ts", 120, 14), wait("rust", 40), wait("ts", 35)]), context)
        expect(facts.find(({ metric, test }) => metric === "average" && test?.metric === "wait")).toMatchObject({ denominator: 35, reference: { denominator: 40 } })
        const few = factsFromTestComparison(reading([timed("rust", 120, 7), timed("ts", 120, 14), wait("rust", 5), wait("ts", 5)]), context)
        expect(new Set(few.facts.map(({ test }) => test?.metric))).toEqual(new Set(["duration"]))
    })

    it("total não se compara: o contrato não diz quantas medições o sustentam", () => {
        const { facts, gaps } = factsFromTestComparison(both, context)
        expect(facts.some(({ metric }) => metric === "total")).toBe(false)
        expect(gaps.join(" ")).toContain("sem comparação de pauses")
    })

    it("não mistura os motores nem repete a chave de uma medição", () => {
        const facts = factsFromTestOperations(both, context)
        expect(facts.filter(({ metric }) => metric === "usage").map(({ value }) => value)).toEqual([120, 60])
        const keys = [...facts, ...factsFromTestComparison(both, context).facts].map(({ key }) => key)
        expect(new Set(keys).size).toBe(keys.length)
    })

    it("acima da última faixa o percentil é o mínimo e não diz qual lado é maior", () => {
        const { facts } = factsFromTestComparison(reading([timed("rust", 120, 40), timed("ts", 120, 90)]), context)
        const median = facts.find(({ metric }) => metric === "p50")!
        expect(median.reference).toMatchObject({ value: null, comparable: false })
        expect(median.gaps.join(" ")).toContain("é o mínimo")
    })
})

describe("recorte pedido pelo agente", () => {
    it("o esquema não tem projeto, publicação, ambiente nem período", () => {
        for (const extra of [{ publicationId: ID }, { project: "opex" }, { environment: "production" }, { from: "2026-01-01T00:00:00.000Z" }]) expect(testReadSchema.safeParse({ query: "operations", ...extra }).success).toBe(false)
    })

    it("nome desconhecido volta como lacuna e o filtro aparece no fato", () => {
        const both = reading([timed("rust", 120, 7), timed("ts", 60, 14)])
        expect(readTestFacts(both, context, { query: "operations", operations: ["nada"] })).toEqual({ facts: [], gaps: ["Operação desconhecida: nada."] })
        expect(readTestFacts(both, context, { query: "compare", compareBy: "cor" }).gaps).toEqual(["Dimensão desconhecida: cor."])
        const { facts } = readTestFacts(both, context, { query: "operations", dimensions: { gesture: "pan" } })
        expect(facts[0]!.label).toContain("Gesto: pan")
    })
})

describe("separação da produção", () => {
    it("teste e produção não disputam a vaga do épico, e análise antiga sem origem conta como produção", () => {
        expect(activeKeyOf(ID, "production")).toBe(ID)
        expect(activeKeyOf(ID, "test")).not.toBe(ID)
        expect(PRODUCTION_RUNS).toEqual({ "origin.kind": { $ne: "test" } })
    })
})
