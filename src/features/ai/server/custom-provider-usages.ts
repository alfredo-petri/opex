import type { AiCustomProviderUsage } from "@nandobfer/integracoes/ia"
import { dbConnect } from "@/lib/db"
import { AiFeatureSetting } from "@/lib/db/models/Ai"
import { RoutineAgent, RoutineAgentSettings } from "@/lib/db/models/RoutineAgent"
import { routineSettingsHref } from "@/features/routine-agents/constants"
import { agentTabHref, type AiTab } from "../constants"
import { OPEX_AI_AGENTS } from "../tabs"

/**
 * Onde um provedor customizado (`custom-<slug>`) é usado no Opex (OPE-230, decisão D4 do dono em 30/11/2026: a exclusão
 * avisa e permite). Varre as configurações das features e dos agentes (`ai_feature_settings`, inclusive subconfigurações
 * como `main`/`title`/`media` e as reservas), os agentes rotineiros e o modelo do provisionamento. Entregue à biblioteca
 * por `configureIaServer({ customProviderUsages })`; só rótulos e links, nunca valores das configurações.
 */

/** Nomes das features com configuração própria dentro de um agente (Orçamentista e Catalogador fundem várias). */
const FEATURE_LABELS: Record<string, string> = {
    "budget-preview": "Orçamentos",
    "estimate-hours": "Estimar prazos",
    "task-summary": "Resumos de tarefas",
    "task-tags": "Tags de tarefas",
    "plugin-version-summary": "Descritivo de versão de plugin",
}

/** Partes de uma configuração com modelo próprio. */
const PART_LABELS: Record<string, string> = {
    main: "modelo principal",
    title: "título",
    media: "mídia",
    analysis: "análise",
    decision: "decisão",
    digest: "resumo",
    decider: "decisor",
    router: "roteador",
    writer: "redator",
    opex: "motor Opex",
    fallbacks: "reserva",
}

/** Caminhos (chaves) dentro de `value` onde `provider` é o provedor procurado. */
export function providerPaths(value: unknown, providerId: string, path: string[] = []): string[][] {
    if (Array.isArray(value)) return value.flatMap((item) => providerPaths(item, providerId, path))
    if (!value || typeof value !== "object") return []
    const record = value as Record<string, unknown>
    const own = record.provider === providerId ? [path] : []
    return [...own, ...Object.entries(record).flatMap(([key, child]) => (key === "provider" ? [] : providerPaths(child, providerId, [...path, key])))]
}

function partLabel(path: string[]): string | null {
    const parts = path.map((key) => PART_LABELS[key]).filter((label): label is string => Boolean(label))
    return parts.length ? parts.join(" › ") : null
}

export async function customProviderUsages(providerId: `custom-${string}`): Promise<AiCustomProviderUsage[]> {
    await dbConnect()
    const usages: AiCustomProviderUsage[] = []
    const [features, routines, provisioning] = await Promise.all([
        AiFeatureSetting.find({}, { feature: 1, settings: 1 }).lean(),
        RoutineAgent.find({}, { name: 1, opex: 1, opencode: 1 }).lean(),
        RoutineAgentSettings.find({}).lean(),
    ])
    for (const doc of features) {
        const agent = OPEX_AI_AGENTS.bySettingsKey(doc.feature)
        for (const path of providerPaths(doc.settings, providerId)) {
            const name = [agent?.label ?? doc.feature, FEATURE_LABELS[doc.feature], partLabel(path)].filter(Boolean).join(" › ")
            usages.push({ label: name, href: agent ? agentTabHref(agent.id as AiTab) : null })
        }
    }
    for (const routine of routines) {
        for (const path of providerPaths({ opex: routine.opex, opencode: routine.opencode }, providerId)) {
            const part = partLabel(path)
            usages.push({ label: `Agente rotineiro “${routine.name || "sem nome"}”${part ? ` › ${part}` : ""}`, href: routineSettingsHref(String(routine._id)) })
        }
    }
    if (provisioning.some((doc) => doc.provider === providerId)) usages.push({ label: "Rotineiros › modelo do subagente de provisionamento", href: routineSettingsHref() })
    return usages
}
