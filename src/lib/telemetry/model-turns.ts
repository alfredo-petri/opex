import type { WorkbenchModelRole } from "@/features/agentic/constants"
import type { ModelSourceDto } from "@/features/agentic/types"
import { telemetry } from "./server"

const RESULTS = ["ok", "error", "cancelled"] as const
type ModelTurnResult = (typeof RESULTS)[number]

const countTurn = telemetry.counter("opex_model_turns_total")
const addDuration = telemetry.counter("opex_model_turn_duration_ms_total")

/** Desfecho do turno do OpenCode → resultado da métrica. */
const RESULT_OF: Record<"succeeded" | "failed" | "interrupted", ModelTurnResult> = { succeeded: "ok", failed: "error", interrupted: "cancelled" }

export interface ModelTurnLabels {
    role: WorkbenchModelRole
    /** Nível que definiu o modelo principal do turno (o fallback não muda a origem). */
    origin: ModelSourceDto
}

/**
 * Conta os turnos dos agentes da mesa e soma a duração (ms) por papel, origem do modelo e resultado (OPE-292). Só
 * valores fechados: nada de ids, nomes de modelo ou textos. A reconexão que não chegou a acompanhar a execução não conta.
 */
export async function measureModelTurn<T>({ role, origin }: ModelTurnLabels, run: () => Promise<T>, outcomeOf: (value: T) => { outcome: keyof typeof RESULT_OF; unattached?: boolean }): Promise<T> {
    const startedAt = performance.now()
    const record = (result: ModelTurnResult) => {
        if (!telemetry.settings().enabled) return
        // Os três resultados nascem juntos: sem o zero inicial, o Prometheus não vê o primeiro erro como aumento.
        for (const item of RESULTS) countTurn({ role, origin, result: item }, item === result ? 1 : 0)
        addDuration({ role, origin, result }, Math.round(performance.now() - startedAt))
    }
    try {
        const value = await run()
        const { outcome, unattached } = outcomeOf(value)
        if (!unattached) record(RESULT_OF[outcome])
        return value
    } catch (error) {
        record("error")
        throw error
    }
}
