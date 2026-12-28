import type { AiModelDto } from "@nandobfer/integracoes/modules/integrations/ia/ai/providers"
import type { ModelChoiceDto, ModelSourceDto, TurnModelDto } from "../../types"

/** Origem do modelo em uso (dica do texto e resumo do "padrão" no popover). */
export const MODEL_SOURCE_LABELS: Record<ModelSourceDto, string> = {
    fork: "trocado neste fork",
    workbench: "definido nesta mesa",
    epic: "do épico",
    central: "da central",
    global: "do padrão global",
    refiner: "do Agente Refinador",
    adversary: "do Agente Adversário",
}

/** Nome do modelo para a tela (catálogo do OpenCode) ou "Padrão do agente". */
export function modelName(model: string | null, models?: AiModelDto[]): string {
    if (!model) return "Padrão do agente"
    return models?.find((item) => item.id === model)?.name ?? model
}

/** "Claude Opus (high)" / "GPT-5" / "Padrão do agente". */
export function describeChoice(choice: { model: string | null; variant: string | null }, models?: AiModelDto[]): string {
    return `${modelName(choice.model, models)}${choice.model && choice.variant ? ` (${choice.variant})` : ""}`
}

/** Texto (só leitura) de um modelo na barra da mesa ou do fork. */
export interface ModelInUseText {
    /** "Modelo do Plano", "Modelo do fork"... (dica e leitor de tela). */
    label: string
    /** "Neste turno" / "Próximo turno": só quando os dois modelos divergem. */
    moment?: string
    choice: Pick<ModelChoiceDto, "model" | "variant">
    /** Origem do valor ("da central", "definido nesta mesa"...). */
    sourceText?: string
    highlighted?: boolean
}

/**
 * Textos da barra (OPE-292): com um turno em andamento, vale o modelo solicitado nele; a configuração vigente, quando
 * é outra, aparece à parte como a do próximo turno.
 */
export function modelTexts(label: string, choice: ModelChoiceDto, turn: TurnModelDto | null | undefined): { inUse: ModelInUseText; next: ModelInUseText | null } {
    const configured: ModelInUseText = { label, choice, sourceText: choice.source ? MODEL_SOURCE_LABELS[choice.source] : undefined, highlighted: choice.overridden }
    if (!turn || (!turn.fallback && turn.model === choice.model && turn.variant === choice.variant && turn.source === choice.source)) return { inUse: configured, next: null }
    return {
        inUse: { label, moment: turn.fallback ? "Neste turno (fallback)" : "Neste turno", choice: turn, sourceText: turn.fallback ? "Modelo de fallback" : MODEL_SOURCE_LABELS[turn.source] },
        next: { ...configured, moment: "Próximo turno" },
    }
}
