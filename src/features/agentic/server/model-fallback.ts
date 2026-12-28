import { runModelChain } from "@nandobfer/integracoes/ia/agents"
import type { OpencodeClient } from "@nandobfer/integracoes/modules/integrations/ia/ai/opencode-client"
import type { TurnResult } from "@/lib/ai/opencode-run"
import { modelChain } from "../logic"
import type { AgentConfig } from "../schemas"
import { describeModel } from "./models"

/** A sonda aceita idle >= início. Exclui a resposta anterior mesmo com relógios diferentes.
 * Repete uma leitura transitória antes de gravar o novo modelo e seu marco juntos. */
export async function nextAttemptStart(client: OpencodeClient, sessionId: string): Promise<Date> {
    const read = async () => client.session.get({ sessionID: sessionId })
    const previous = await read().catch(() => read())
    return new Date(Math.max(Date.now(), (previous?.time?.idle ?? 0) + 1))
}

/**
 * Modelos de fallback de um turno da mesa ou do fork: roda o turno com o modelo principal e, se o
 * **modelo/provedor** falhar (`failure: "model"`), reenvia o turno na mesma sessão com o próximo
 * modelo da lista, pedindo para retomar de onde parou. Inclui o limite de uso/cota do provedor: o
 * runner desiste das novas tentativas do OpenCode (`TurnRequest.providerLimit`) e devolve `limited`.
 * Parar, conexão perdida, reconexão e erros da etapa não trocam de modelo. O fallback vale só para
 * este turno (o próximo começa pelo principal). Limite sem próximo modelo: falha com o motivo claro.
 *
 * A corrente é a genérica da biblioteca (`runModelChain`, OPE-230); aqui ficam só as regras do turno do OpenCode
 * (o que é falha do modelo, o texto da retomada, a soma de custo e duração e a mensagem do limite).
 */

export interface FallbackSwitch {
    from: AgentConfig
    to: AgentConfig
    /** Posição do fallback que assume (1 = primeiro fallback). */
    index: number
    total: number
    reason: string
}

export interface FallbackOptions {
    signal: AbortSignal
    /** Reconexão: acompanha a execução existente, sem trocar de modelo. */
    attach?: boolean
    /** Texto reenviado ao trocar de modelo (padrão: retomada da etapa). */
    resumeText?: (reason: string, text: string) => string
    onSwitch?: (change: FallbackSwitch) => void | Promise<void>
}

/** Texto da retomada com o modelo seguinte (mesmo do "Tentar novamente" da mesa). */
export function fallbackResumeText(reason: string, text: string): string {
    return `A execução anterior desta etapa não terminou (${reason}). Retome de onde parou e conclua a etapa conforme as instruções abaixo.\n\n${text}`
}

/** Motivo da parada por limite sem modelo seguinte: sem fallback configurado ou corrente esgotada. */
export function limitStopMessage(message: string, total: number): string {
    return total > 1 ? `${message}. Todos os modelos de fallback também falharam.` : `${message}. Nenhum modelo de fallback configurado para esta etapa.`
}

/** Aviso da troca na saída: "X falhou (motivo): continuando com Y — fallback 1 de 2." */
export function fallbackNotice(change: FallbackSwitch): string {
    return `${describeModel(change.from)} falhou (${change.reason}): continuando com ${describeModel(change.to)} — fallback ${change.index} de ${change.total}.`
}

export async function runWithFallback(agent: AgentConfig, text: string, run: (agent: AgentConfig, text: string) => Promise<TurnResult>, options: FallbackOptions): Promise<TurnResult> {
    const resume = options.resumeText ?? fallbackResumeText
    let prompt = text
    const outcome = await runModelChain(modelChain(agent), (choice) => run(choice, prompt), {
        signal: options.signal,
        attachOnly: options.attach,
        shouldFallback: (result) => result.outcome === "failed" && result.failure === "model",
        reason: (result) => result.message,
        async onSwitch(change) {
            await options.onSwitch?.(change)
            prompt = resume(change.reason, text)
        },
    })
    const costUsd = outcome.results.reduce((total, item) => total + item.costUsd, 0)
    const durationMs = outcome.results.reduce((total, item) => total + item.durationMs, 0)
    const { result } = outcome
    if (outcome.exhausted && result.limited) return { ...result, message: limitStopMessage(result.message ?? "Limite de uso do provedor", outcome.results.length), costUsd, durationMs }
    return { ...result, costUsd, durationMs }
}
