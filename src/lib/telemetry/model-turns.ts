import type { WorkbenchModelRole } from "@/features/agentic/constants"
import type { ModelSourceDto } from "@/features/agentic/types"
import type { EpicCommandSource } from "@/features/epics/execution/constants"
import { telemetry } from "./server"

const RESULTS = ["ok", "error", "cancelled"] as const
type ModelTurnResult = (typeof RESULTS)[number]

const countTurn = telemetry.counter("opex_model_turns_total")
const addDuration = telemetry.counter("opex_model_turn_duration_ms_total")
const countChange = telemetry.counter("opex_epic_model_changes_total")
const addChangeDuration = telemetry.counter("opex_epic_model_change_duration_ms_total")

/** Uma ação da tela ou ferramenta, sem incluir a leitura posterior do resumo. */
export function measureEpicModelSave<T>(role: WorkbenchModelRole, origin: EpicCommandSource, action: "save" | "remove", save: () => Promise<T>) {
    return telemetry.measure("epics.models.save", async () => {
        const { enabled, sampleRate } = telemetry.settings()
        if (!enabled || Math.random() >= sampleRate) return save()
        const start = performance.now()
        let result = "error"
        try {
            const value = await save()
            result = "ok"
            return value
        } finally {
            const labels = { role, origin, action, result }
            countChange(labels, 1)
            addChangeDuration(labels, Math.round(performance.now() - start))
        }
    })
}

/** Desfecho do turno do OpenCode → resultado da métrica. */
const RESULT_OF: Record<"succeeded" | "failed" | "interrupted", ModelTurnResult> = { succeeded: "ok", failed: "error", interrupted: "cancelled" }

export interface ModelTurnLabels {
    role: WorkbenchModelRole
    /** Nível que definiu o modelo principal do turno (o fallback não muda a origem); `null` = desconhecido, sem medição. */
    origin: ModelSourceDto | null
}

/**
 * Conta os turnos dos agentes da mesa e soma a duração (ms) por papel, origem do modelo e resultado (OPE-292). Só
 * valores fechados: nada de ids, nomes de modelo ou textos. A amostragem da coleta é decidida uma vez por turno, no início dele. A reconexão que não chegou a acompanhar a
 * execução não conta.
 */
export async function measureModelTurn<T>({ role, origin }: ModelTurnLabels, run: () => Promise<T>, outcomeOf: (value: T) => { outcome: keyof typeof RESULT_OF; unattached?: boolean }): Promise<T> {
    const { enabled, sampleRate } = telemetry.settings()
    const sampled = enabled && Math.random() < sampleRate
    const startedAt = performance.now()
    const record = (result: ModelTurnResult) => {
        if (!sampled || !origin) return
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
