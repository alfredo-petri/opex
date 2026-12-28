import type { EpicPromotionMilestone } from "@/lib/db/models/Epic"
import type { PromotionMark } from "@/lib/db/models/EpicPromotion"
import { logger } from "@/lib/logger"
import { telemetry } from "./server"

/**
 * Entrega final dos épicos (OPE-291): o que o catálogo não cobre. Etapas contadas uma vez, tempos em ms e falhas por
 * categoria. Só valores fechados: nada de ids, branches, URLs ou textos. O sorteio da amostragem é o gravado na promoção.
 */

const STEPS: readonly PromotionMark[] = ["developed", "opened", "reused", "approved", "merged", "delivered", "cleaned"]
const FAILURES = ["conflict", "checks", "protection", "stale", "permission", "rate_limit", "unavailable", "rejected"] as const
export type PromotionFailure = (typeof FAILURES)[number]
export type PromotionFailureAction = "compare" | "open" | "merge" | "confirm" | "cleanup"

const countStep = telemetry.counter("opex_epic_promotion_steps_total")
/** Unidade diferente da de cima: um épico por ciclo, e não uma entrega de repositório. */
const countEpic = telemetry.counter("opex_epic_promotion_epics_total")
const addDuration = telemetry.counter("opex_epic_promotion_duration_ms_total")
const countFailure = telemetry.counter("opex_epic_promotion_failures_total")

/** A coleta nunca interrompe a entrega. */
function quietly(record: () => void): void {
    try {
        record()
    } catch (error) {
        logger.warn({ err: error }, "[epics] Telemetria da entrega final não registrada")
    }
}

/** Sorteio único da promoção, gravado na criação dela. */
export function samplePromotion(): boolean {
    try {
        const { enabled, sampleRate } = telemetry.settings()
        return enabled && Math.random() < sampleRate
    } catch {
        return false
    }
}

export function countPromotionStep(sampled: boolean, step: PromotionMark): void {
    if (!sampled) return
    quietly(() => {
        // Os passos nascem juntos: sem o zero inicial, o Prometheus não vê o primeiro como aumento.
        for (const item of STEPS) countStep({ step: item }, item === step ? 1 : 0)
    })
}

const MILESTONES: readonly EpicPromotionMilestone[] = ["developed", "delivered"]

export function countEpicMilestone(sampled: boolean, milestone: EpicPromotionMilestone): void {
    if (!sampled) return
    quietly(() => {
        for (const item of MILESTONES) countEpic({ milestone: item }, item === milestone ? 1 : 0)
    })
}

export function addPromotionDurations(sampled: boolean, spent: { owner: number; technical: number }): void {
    if (!sampled) return
    quietly(() => {
        addDuration({ phase: "owner" }, Math.round(spent.owner))
        addDuration({ phase: "technical" }, Math.round(spent.technical))
        addDuration({ phase: "total" }, Math.round(spent.owner + spent.technical))
    })
}

export function countPromotionFailure(sampled: boolean, action: PromotionFailureAction, category: PromotionFailure): void {
    if (!sampled) return
    quietly(() => {
        for (const item of FAILURES) countFailure({ action, category: item }, item === category ? 1 : 0)
    })
}
