import { DomainError } from "@/lib/api/route"
import { DevTask } from "@/lib/db/models/DevTask"
import type { IEpicTestPublication } from "@/lib/db/models/EpicTelemetry"
import type { IPrognosticRun } from "@/lib/db/models/Prognostic"
import { findTestPublication } from "@/features/epics/telemetry/server/view"
import { readPublication } from "@/features/epics/telemetry/server/read"
import { HOUR_MS, TEST_PERIOD_HOURS, type TestPeriod } from "../constants"
import { factsFromTestComparison, factsFromTestOperations, readTestFacts, testCheck, testDataOf, type TestFactContext } from "../logic/test-facts"
import type { StartRunData, TestReadInput } from "../schemas"
import type { DeliveryScopeDto, EvidenceCheckDto, FactDraft, TestDataDto, TestOriginDto } from "../types"
import type { AnalysisWindow } from "./scope"

/**
 * Análise de uma publicação do ambiente de teste (OPE-293). A publicação é resolvida pelo épico e fica congelada na análise:
 * nenhuma leitura do agente escolhe projeto, publicação ou período, e nada daqui passa pela Observabilidade.
 */

export interface TestScope {
    kind: "test"
    epicId: string
    origin: TestOriginDto
    window: { from: string; to: string }
}

const iso = (at: Date | number) => new Date(at).toISOString()

async function publicationOf(epicId: string, publicationId: string) {
    const found = await findTestPublication(epicId, publicationId)
    if (!found) throw new DomainError(404, "Esta publicação de teste não existe mais ou é de outro épico", "PUBLICATION_NOT_FOUND")
    return found
}

export async function loadTestOrigin(epicId: string, publicationId: string): Promise<{ origin: TestOriginDto; record: IEpicTestPublication }> {
    const { record, dto } = await publicationOf(epicId, publicationId)
    const { projectId, projectName, repo, sha, branch, activatedAt, endedAt } = dto
    return { record, origin: { kind: "test", publicationId: dto.id, projectId, projectName, repo, sha, branch, activatedAt, endedAt } }
}

/** As entregas da versão entram como contexto: as medições ficam no épico. */
export async function testDeliveries({ deliveries }: Pick<IEpicTestPublication, "deliveries">, { projectId, projectName }: TestOriginDto): Promise<DeliveryScopeDto[]> {
    if (deliveries.length === 0) return []
    const tasks = await DevTask.find({ _id: { $in: deliveries.map(({ taskId }) => taskId) } }).select({ title: 1 }).lean()
    const titles = new Map(tasks.map((task) => [String(task._id), task.title]))
    return deliveries.map(({ taskId, code }, order) => ({ taskId, code, title: titles.get(taskId) ?? code, order, publishedAt: null, lastPublishedAt: null, releases: [], exposure: [], project: { id: projectId, name: projectName }, selectable: true, reason: null }))
}

/** Período dentro da vida da publicação. Não há período anterior: a versão não existia. */
export function testWindow({ period, from, to }: Pick<StartRunData, "period" | "from" | "to">, { activatedAt, endedAt }: Pick<TestOriginDto, "activatedAt" | "endedAt">, now: number): AnalysisWindow {
    const start = Date.parse(activatedAt)
    const end = Math.max(start + 1, Math.min(now, endedAt ? Date.parse(endedAt) : now))
    const hours = TEST_PERIOD_HOURS[period as TestPeriod] ?? null
    const wanted = from && to ? { from: Date.parse(from), to: Date.parse(to) } : { from: hours === null ? start : end - hours * HOUR_MS, to: end }
    const window = { from: Math.max(start, wanted.from), to: Math.min(end, wanted.to) }
    if (window.to <= window.from) throw new DomainError(422, "A versão não esteve no ar no período escolhido", "WINDOW_OUTSIDE_PUBLICATION")
    return { ...window, previousFrom: window.from }
}

export function testScopeOf({ epicId, window }: Pick<IPrognosticRun, "epicId" | "window">, origin: TestOriginDto): TestScope {
    return { kind: "test", epicId, origin, window: { from: iso(window.from), to: iso(window.to) } }
}

const factContext = ({ origin, window }: TestScope): TestFactContext => ({ origin, window })

async function readScope(scope: TestScope) {
    const { record } = await publicationOf(scope.epicId, scope.origin.publicationId)
    return readPublication(record, { from: new Date(scope.window.from), to: new Date(scope.window.to) })
}

export const previewTestData = async (scope: TestScope): Promise<TestDataDto> => testDataOf(await readScope(scope), factContext(scope))

/** Coleta sem IA: volume, cobertura, perdas, cada operação e os lados que dá para comparar. */
export async function collectTestEvidence(scope: TestScope): Promise<{ data: TestDataDto; check: EvidenceCheckDto; facts: FactDraft[] }> {
    const reading = await readScope(scope)
    const context = factContext(scope)
    const data = testDataOf(reading, context)
    return {
        data,
        check: testCheck(data, `Versão ${scope.origin.sha.slice(0, 7)}`, scope.origin.activatedAt),
        facts: [...factsFromTestComparison(reading, context).facts, ...factsFromTestOperations(reading, context)],
    }
}

export const readTestScope = async (scope: TestScope, input: TestReadInput) => readTestFacts(await readScope(scope), factContext(scope), input)
