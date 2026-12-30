import { detailOf, type DetailLimits } from "@/features/production-telemetry/detail"
import { readRelease, releasesWithData } from "@/features/production-telemetry/server/read"
import { findObservedProject } from "@/features/observability/server/registry"
import { refreshDeploys } from "@/features/observability/server/releases"
import { airReleases } from "@/features/production-telemetry/server/releases"
import { DomainError } from "@/lib/api/route"
import { ProductionTelemetrySource } from "@/lib/db/models/ProductionTelemetry"
import { loggerFor } from "@/lib/logger"
import { DETAIL_RELEASES } from "../constants"
import { factsOfRelease, readDetailFacts } from "../logic/detail-facts"
import type { DetailReadInput } from "../schemas"
import type { DeliveryScopeDto, DetailDataDto, DetailProjectDto, FactDraft } from "../types"
import type { GrantScope } from "./collect"
import { errorForLog } from "./log"

/** Dados detalhados de produção numa análise (OPE-294): uma fonte a mais, que nunca derruba as outras. */

const log = loggerFor({ feature: "prognostic-agent" })
/** O resumo fica gravado na análise. */
const FROZEN_LIMITS: DetailLimits = { operations: 80, time: 20, pairs: 30, missing: 10 }

interface Period {
    from: number
    to: number
}

export const projectsOf = (deliveries: readonly DeliveryScopeDto[]): { id: string; name: string }[] => [...new Map(deliveries.flatMap(({ project }) => (project ? [[project.id, project] as const] : []))).values()]

async function collectProject({ id, name }: { id: string; name: string }, period: Period, now: Date): Promise<{ project: DetailProjectDto; pairs: FactDraft[]; operations: FactDraft[] }> {
    const configured = Boolean((await ProductionTelemetrySource.findById(id).lean())?.current)
    if (!configured && (await releasesWithData(id, period, now)).length === 0) return { project: { id, name, state: "off", releases: [], omitted: 0, warning: null }, pairs: [], operations: [] }
    // Uma troca de versão ainda não lida deixaria dados na versão errada.
    const observed = await findObservedProject(id)
    const warning = observed && (await refreshDeploys(observed, now))
    const found = await releasesWithData(id, period, now)
    const pairs: FactDraft[] = []
    const operations: FactDraft[] = []
    const releases: DetailProjectDto["releases"] = []
    for (const release of found.slice(0, DETAIL_RELEASES)) {
        const reading = await readRelease(id, release, period, now)
        // Esteve no ar no período, mas os dados dela são de outro momento.
        if (reading.batches.length === 0) continue
        releases.push(detailOf(reading, FROZEN_LIMITS))
        const facts = factsOfRelease(id, reading)
        pairs.push(...facts.pairs)
        operations.push(...facts.operations)
    }
    return { project: { id, name, state: releases.length ? "data" : configured ? "empty" : "off", releases, omitted: Math.max(0, found.length - DETAIL_RELEASES), warning }, pairs, operations }
}

/** Lê cada versão separada. A falha de um projeto vira lacuna. As comparações vêm antes das demais medições. */
export async function collectDetail(projects: readonly { id: string; name: string }[], { from, to }: Period, now = new Date()): Promise<{ data: DetailDataDto; facts: FactDraft[] }> {
    const found: DetailProjectDto[] = []
    const pairs: FactDraft[] = []
    const operations: FactDraft[] = []
    for (const project of projects) {
        try {
            const read = await collectProject(project, { from, to }, now)
            found.push(read.project)
            pairs.push(...read.pairs)
            operations.push(...read.operations)
        } catch (error) {
            log.warn({ ...errorForLog(error), project: project.id }, "[prognostic] dados detalhados não lidos")
            found.push({ ...project, state: "failed", releases: [], omitted: 0, warning: null })
        }
    }
    return { data: { projects: found, ready: found.some(({ releases }) => releases.some(({ ready }) => ready)) }, facts: [...pairs, ...operations] }
}

const outside = (message: string) => new DomainError(403, message, "OUT_OF_SCOPE")

/** Leitura pedida pelo agente. Projeto, período e versão precisam caber no acesso da análise. */
export async function readDetailScope(input: DetailReadInput, scope: Pick<GrantScope, "projects" | "from" | "to">, analyzed: Period, now = new Date()): Promise<{ facts: FactDraft[]; gaps: string[] }> {
    const { project, release: releaseId } = input
    if (!scope.projects?.includes(project)) throw outside(`O projeto ${project} não faz parte desta análise`)
    const period = input.from && input.to ? { from: Date.parse(input.from), to: Date.parse(input.to) } : analyzed
    if (period.from < scope.from || period.to > scope.to) throw outside("O período pedido passa do período desta análise")
    const release = (await airReleases(project, Number(now))).find(({ id }) => id === releaseId)
    if (!release?.spans.some(({ startAt, endAt }) => startAt < period.to && endAt > period.from)) throw outside(`A versão ${releaseId} não esteve no ar no período`)
    const reading = await readRelease(project, release, period, now)
    if (reading.batches.length === 0) return { facts: [], gaps: ["Nenhum lote desta versão no período."] }
    return readDetailFacts(project, reading, input)
}
