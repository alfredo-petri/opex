import { aiAgentsTester, type AiAgentCheck } from "@nandobfer/integracoes/ia/agents/server"
import {
    availabilityOfBudgetPreview,
    availabilityOfEstimateHours,
    availabilityOfPluginVersionSummary,
    availabilityOfPrReview,
    availabilityOfTaskRefinement,
    availabilityOfTaskSummary,
    availabilityOfTaskTags,
    loadBudgetPreviewSettings,
    loadEstimateHoursSettings,
    loadPluginVersionSummarySettings,
    loadPrReviewSettings,
    loadTaskRefinementSettings,
    loadTaskSummarySettings,
    loadTaskTagsSettings,
} from "./settings"

/**
 * Teste do hub "Agentes" (OPE-230, molde do Zaturno): disponibilidade de cada feature de IA ligada (provedor
 * configurado e conectado, modelo escolhido). Os agentes com tela própria (Opex, Maddox, Secretário, mesas, Arquiteto,
 * Adversário, Mentor, rotineiros e Bootstrap) mostram a disponibilidade na própria aba.
 */
const FEATURES: readonly (() => Promise<AiAgentCheck>)[] = [
    async () => feature("Resumos de tarefas", (await loadTaskSummarySettings()).settings, availabilityOfTaskSummary),
    async () => feature("Tags de tarefas", (await loadTaskTagsSettings()).settings, availabilityOfTaskTags),
    async () => feature("Orçamentos", (await loadBudgetPreviewSettings()).settings, availabilityOfBudgetPreview),
    async () => feature("Estimar prazos", (await loadEstimateHoursSettings()).settings, availabilityOfEstimateHours),
    async () => feature("Descritivo de versão de plugin", (await loadPluginVersionSummarySettings()).settings, availabilityOfPluginVersionSummary),
    async () => feature("Agente Refinador", (await loadTaskRefinementSettings()).settings, availabilityOfTaskRefinement),
    async () => feature("Agente Revisor", (await loadPrReviewSettings()).settings, availabilityOfPrReview),
]

async function feature<T extends { enabled: boolean }>(label: string, settings: T, availability: (settings: T) => Promise<AiAgentCheck["availability"]>): Promise<AiAgentCheck> {
    return { label, enabled: settings.enabled, availability: settings.enabled ? await availability(settings) : { available: false, reason: null } }
}

export async function opexAgentChecks(): Promise<AiAgentCheck[]> {
    return Promise.all(FEATURES.map((check) => check()))
}

export const testAgentsHub = aiAgentsTester(opexAgentChecks)
