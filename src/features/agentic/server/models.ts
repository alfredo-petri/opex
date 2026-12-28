import type { IAgenticFork, IAgenticWorkbench } from "@/lib/db/models/Agentic"
import { WORKBENCH_MODEL_ROLE_LABELS, WORKBENCH_MODEL_ROLES, type TurnAgentRole, type WorkbenchModelRole } from "../constants"
import { loadTaskRefinementSettings } from "@/features/ai/server/settings"
import { taskEpicModels } from "@/features/epics/server/model-overrides"
import { applyModelOverride, asModelOverride, inheritedRoleAgent, modelOverridesOf, resolveAgent, toModelChoice, type AdversaryAgent, type ModelOverride, type ModelOverrides, type RefinerAgent } from "../logic"
import type { AgentConfig, AgenticSettings, CentralConfig, ModelOverrideInput } from "../schemas"
import type { ModelChoiceDto, ModelSourceDto, WorkbenchModelsDto } from "../types"
import { loadCentral } from "./centrals"
import { assertAgentConfigs, loadAgenticSettings } from "./settings"

/**
 * Troca do modelo na mesa e no fork (SOMENTE servidor): resolve o modelo efetivo de cada papel
 * (configuração do papel + troca gravada) e valida a troca no OpenCode.
 */

/** A escolha da tela (`toModelChoice`) também é usada pelo cliente na etapa inicial da mesa; mantida aqui por compatibilidade. */
export { toModelChoice }

/** Trocas da mesa, por papel, já validadas. */
export function workbenchOverrides(doc: Pick<IAgenticWorkbench, "modelOverrides">): ModelOverrides {
    return modelOverridesOf(doc.modelOverrides)
}

/** Agente do turno de um papel da conversa principal: mesa > épico > central > global. */
export function workbenchTurnAgent(settings: AgenticSettings, config: Pick<CentralConfig, "agents">, doc: Pick<IAgenticWorkbench, "modelOverrides">, role: TurnAgentRole, epic: ModelOverrides): AgentConfig {
    if (role === "fork") return resolveAgent(settings, config, role)
    return applyModelOverride(inheritedRoleAgent(settings, config, role, epic).agent, workbenchOverrides(doc)[role] ?? null)
}

/** Modelo de um papel da mesa para a tela (épico, central/global, Agente Refinador ou Agente Adversário + troca da mesa). */
export function workbenchModelChoice(
    settings: AgenticSettings,
    config: Pick<CentralConfig, "agents">,
    doc: Pick<IAgenticWorkbench, "modelOverrides">,
    role: WorkbenchModelRole,
    epic: ModelOverrides,
    refiner: RefinerAgent | null = null,
    adversary: AdversaryAgent | null = null,
): ModelChoiceDto {
    const inherited = inheritedRoleAgent(settings, config, role, epic, refiner, adversary)
    return toModelChoice(inherited.agent, workbenchOverrides(doc)[role] ?? null, inherited.source)
}

/** Modelo configurado no Agente Refinador (base do papel "Refinamento"); `null` se não puder ser lido. */
export async function refinerAgent(): Promise<RefinerAgent | null> {
    try {
        const { settings } = await loadTaskRefinementSettings()
        return { agent: settings.agent ?? null, model: settings.model ?? null, variant: settings.variant ?? null, fallbacks: settings.fallbacks ?? [] }
    } catch {
        return null
    }
}

/** Agente do turno do refinamento na mesa: mesa > épico > Agente Refinador. */
export async function refinementTurnAgent(doc: Pick<IAgenticWorkbench, "modelOverrides">, epic: ModelOverrides): Promise<AgentConfig> {
    const refiner = await refinerAgent()
    const base: AgentConfig = { agent: refiner?.agent ?? null, model: refiner?.model ?? null, variant: refiner?.variant ?? null, fallbacks: refiner?.fallbacks ?? [] }
    return applyModelOverride(base, workbenchOverrides(doc).refinement ?? epic.refinement ?? null)
}

/**
 * Modelos efetivos dos papéis da mesa (`null` se a central não puder ser lida). O "Refinamento" só entra
 * enquanto a mesa está no refinamento (OPE-137): depois dele não há mais turno do Agente Refinador. O
 * "Agente Adversário" (OPE-187) só entra quando a revisão adversária se aplica à mesa: quem chama passa o
 * agente da aba (`adversary`) nesse caso e `undefined` quando ele não se aplica (`null` = aba ilegível).
 */
export async function workbenchModels(
    doc: Pick<IAgenticWorkbench, "centralId" | "taskId" | "modelOverrides"> & Partial<Pick<IAgenticWorkbench, "stage">>,
    adversary?: { agent: AdversaryAgent | null },
): Promise<WorkbenchModelsDto | null> {
    try {
        const refining = doc.stage === "refining" || doc.stage === "spec_ready"
        const [{ settings }, { config }, epic, refiner] = await Promise.all([loadAgenticSettings(), loadCentral(doc.centralId), taskEpicModels(doc.taskId), refining ? refinerAgent() : Promise.resolve(null)])
        const roles = WORKBENCH_MODEL_ROLES.filter((role) => (role === "refinement" ? refining : role === "adversarial" ? Boolean(adversary) : true))
        return Object.fromEntries(roles.map((role) => [role, workbenchModelChoice(settings, config, doc, role, epic, refiner, adversary?.agent ?? null)])) as WorkbenchModelsDto
    } catch {
        return null
    }
}

/**
 * Agente base dos forks de uma mesa: o papel Fork herdado (épico/central/global) com a troca "Fork" da
 * mesa aplicada. A troca do próprio fork vai por cima (fork > mesa > épico > central > global).
 */
export function forkBaseAgent(settings: AgenticSettings, config: Pick<CentralConfig, "agents">, workbench: Pick<IAgenticWorkbench, "modelOverrides"> | null, epic: ModelOverrides): AgentConfig {
    return applyModelOverride(inheritedRoleAgent(settings, config, "fork", epic).agent, workbench ? (workbenchOverrides(workbench).fork ?? null) : null)
}

/** Modelo de um fork para a tela: herdado = Fork da mesa (ou épico/central/global), origem `fork` quando trocado nele. */
export function forkModelChoice(settings: AgenticSettings, config: Pick<CentralConfig, "agents">, workbench: Pick<IAgenticWorkbench, "modelOverrides"> | null, fork: Pick<IAgenticFork, "modelOverride">, epic: ModelOverrides): ModelChoiceDto {
    const baseSource: ModelSourceDto = workbench && workbenchOverrides(workbench).fork ? "workbench" : inheritedRoleAgent(settings, config, "fork", epic).source
    return toModelChoice(forkBaseAgent(settings, config, workbench, epic), asModelOverride(fork.modelOverride), baseSource, "fork")
}

/** Modelo efetivo de um fork (`null` se a central não puder ser lida). */
export async function forkModel(doc: Pick<IAgenticFork, "centralId" | "taskId" | "modelOverride">, workbench: Pick<IAgenticWorkbench, "modelOverrides"> | null): Promise<ModelChoiceDto | null> {
    try {
        const [{ settings }, { config }, epic] = await Promise.all([loadAgenticSettings(), loadCentral(doc.centralId), taskEpicModels(doc.taskId)])
        return forkModelChoice(settings, config, workbench, doc, epic)
    } catch {
        return null
    }
}

/** Troca pedida → troca a gravar (`null` = voltar ao modelo do papel), conferida no OpenCode. */
export async function validatedModelOverride(input: ModelOverrideInput, label: string, strict = false): Promise<ModelOverride | null> {
    if (!input.model) return null
    const override: ModelOverride = { model: input.model, variant: input.variant ?? null }
    await assertAgentConfigs([{ label, config: { agent: null, ...override } }], strict)
    return override
}

/**
 * Trocas escolhidas na etapa inicial da mesa (OPE-134): confere todos os modelos numa única chamada
 * ao OpenCode (modelo/variante inexistente → 400) e devolve o que será gravado em `modelOverrides`.
 */
export async function validatedStartOverrides(input: Partial<Record<WorkbenchModelRole, ModelOverrideInput>> | null | undefined): Promise<ModelOverrides> {
    const entries: { role: WorkbenchModelRole; model: string; variant: string | null }[] = []
    for (const role of WORKBENCH_MODEL_ROLES) {
        const value = input?.[role]
        if (value?.model) entries.push({ role, model: value.model, variant: value.variant ?? null })
    }
    if (!entries.length) return {}
    await assertAgentConfigs(
        entries.map((entry) => ({ label: WORKBENCH_MODEL_ROLE_LABELS[entry.role], config: { agent: null, model: entry.model, variant: entry.variant } })),
        false,
    )
    return Object.fromEntries(entries.map((entry) => [entry.role, { model: entry.model, variant: entry.variant }])) as ModelOverrides
}

/** Texto do modelo para avisos e auditoria ("anthropic/claude (high)" ou "modelo padrão do agente"). */
export function describeModel(choice: { model: string | null; variant: string | null }): string {
    if (!choice.model) return "modelo padrão do agente"
    return `${choice.model}${choice.variant ? ` (${choice.variant})` : ""}`
}
