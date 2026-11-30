import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * OPE-230: agentes do Opex declarados no core de agentes da biblioteca (aba, rótulo, configurações salvas e requisitos
 * de provedor) e o teste do hub "Agentes" (disponibilidade das features ligadas, molde do Zaturno).
 */

const mocks = vi.hoisted(() => ({ settings: {} as Record<string, { enabled: boolean }>, available: {} as Record<string, boolean> }))

vi.mock("@/features/ai/server/settings", () => {
    const load = (key: string) => async () => ({ settings: mocks.settings[key] ?? { enabled: false } })
    const check = (key: string) => async () => (mocks.available[key] ? { available: true, reason: null } : { available: false, reason: `${key} fora do ar` })
    return {
        loadTaskSummarySettings: load("task-summary"),
        loadTaskTagsSettings: load("task-tags"),
        loadBudgetPreviewSettings: load("budget-preview"),
        loadEstimateHoursSettings: load("estimate-hours"),
        loadPluginVersionSummarySettings: load("plugin-version-summary"),
        loadTaskRefinementSettings: load("task-refinement"),
        loadPrReviewSettings: load("pr-review"),
        availabilityOfTaskSummary: check("task-summary"),
        availabilityOfTaskTags: check("task-tags"),
        availabilityOfBudgetPreview: check("budget-preview"),
        availabilityOfEstimateHours: check("estimate-hours"),
        availabilityOfPluginVersionSummary: check("plugin-version-summary"),
        availabilityOfTaskRefinement: check("task-refinement"),
        availabilityOfPrReview: check("pr-review"),
    }
})

import { opexAgentChecks, testAgentsHub } from "@/features/ai/server/agents-hub"
import { OPEX_AI_AGENTS } from "@/features/ai/tabs"
import { AI_TABS } from "@/features/ai/constants"
import { isOpexProviderId, OPEX_PROVIDER_IDS } from "@/features/opex-agent/constants"
import { agentConfigSchema } from "@/features/agentic/schemas"
import { providersForAgent } from "@nandobfer/integracoes/ia/agents"

const run = (tester: typeof testAgentsHub) => tester({ emit: vi.fn(), signal: new AbortController().signal } as never)

beforeEach(() => {
    mocks.settings = {}
    mocks.available = {}
})

describe("agentes do Opex no core da biblioteca", () => {
    it("um agente por aba de Integrações › Agentes, com as configurações salvas de cada um", () => {
        expect(OPEX_AI_AGENTS.all().map((agent) => agent.id)).toEqual([...AI_TABS])
        expect(OPEX_AI_AGENTS.bySettingsKey("task-tags")?.label).toBe("Catalogador")
        expect(OPEX_AI_AGENTS.bySettingsKey("estimate-hours")?.id).toBe("orcamentista")
        expect(OPEX_AI_AGENTS.bySettingsKey("agentic-dev")?.id).toBe("desenvolvimento-agentico")
    })

    it("D3: Gateway e customizados entram no Agente Opex; agentes de sessão do OpenCode continuam só com o OpenCode", () => {
        expect(OPEX_PROVIDER_IDS).toContain("vercel-gateway")
        expect(isOpexProviderId("vercel-gateway")).toBe(true)
        expect(isOpexProviderId("custom-groq")).toBe(true)
        const all = ["opencode", "gemini", "vercel-gateway", "jev"] as const
        expect(providersForAgent(all, OPEX_AI_AGENTS.get("desenvolvimento-agentico")!.requirements)).toEqual(["opencode"])
        expect(providersForAgent(all, OPEX_AI_AGENTS.get("agente-opex")!.requirements)).toEqual(["gemini", "vercel-gateway"])
        // A mesa não escolhe provedor: o schema do papel não tem o campo (só modelo do OpenCode).
        expect(agentConfigSchema.parse({ agent: null, model: "openai/gpt-6", variant: null, provider: "vercel-gateway" })).not.toHaveProperty("provider")
    })
})

describe("teste do hub Agentes", () => {
    it("verde com as features ligadas disponíveis; desligadas não contam", async () => {
        mocks.settings = { "task-summary": { enabled: true }, "task-tags": { enabled: false } }
        mocks.available = { "task-summary": true }
        expect(await run(testAgentsHub)).toBe("1 agente(s) disponível(is)")
        const checks = await opexAgentChecks()
        expect(checks.map((check) => check.label)).toEqual(["Resumos de tarefas", "Tags de tarefas", "Orçamentos", "Estimar prazos", "Descritivo de versão de plugin", "Agente Refinador", "Agente Revisor"])
    })

    it("amarelo com parte indisponível; erro com nenhuma", async () => {
        mocks.settings = { "task-summary": { enabled: true }, "pr-review": { enabled: true } }
        mocks.available = { "task-summary": true }
        expect(await run(testAgentsHub)).toMatchObject({ status: "warn", message: "1 de 2 agente(s) disponível(is)" })
        mocks.available = {}
        await expect(run(testAgentsHub)).rejects.toThrow("Nenhum agente ligado está disponível")
    })
})
