import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * OPE-230 (decisão D4 do dono, 30/11/2026): a exclusão de um provedor customizado lista onde ele é usado no Opex —
 * principal, subconfigurações e reservas das features/agentes, agentes rotineiros e o modelo do provisionamento.
 */

const mocks = vi.hoisted(() => ({
    features: [] as { feature: string; settings: Record<string, unknown> }[],
    routines: [] as Record<string, unknown>[],
    provisioning: [] as { _id: string; provider: string | null }[],
}))

const query = <T,>(rows: () => T) => ({ lean: async () => rows() })
vi.mock("@/lib/db", () => ({ dbConnect: vi.fn() }))
vi.mock("@/lib/db/models/Ai", () => ({ AiFeatureSetting: { find: () => query(() => mocks.features) } }))
vi.mock("@/lib/db/models/RoutineAgent", () => ({ RoutineAgent: { find: () => query(() => mocks.routines) }, RoutineAgentSettings: { find: () => query(() => mocks.provisioning) } }))

import { customProviderUsages, providerPaths } from "@/features/ai/server/custom-provider-usages"

beforeEach(() => {
    mocks.features = []
    mocks.routines = []
    mocks.provisioning = []
})

describe("usos de um provedor customizado", () => {
    it("acha o provedor no principal, nas subconfigurações e nas reservas", () => {
        const settings = { provider: "custom-groq", main: { provider: "gemini" }, media: { provider: "custom-groq" }, fallbacks: [{ provider: "custom-groq", model: "x" }] }
        expect(providerPaths(settings, "custom-groq")).toEqual([[], ["media"], ["fallbacks"]])
        expect(providerPaths(settings, "custom-outro")).toEqual([])
    })

    it("lista feature, agente, rotineiro e provisionamento com o link da configuração", async () => {
        mocks.features = [
            { feature: "task-summary", settings: { enabled: true, provider: "custom-groq", model: "llama" } },
            { feature: "secretary-agent", settings: { main: { provider: "custom-groq" }, analysis: { provider: "gemini" } } },
            { feature: "opex-agent", settings: { main: { provider: "openai" } } },
        ]
        mocks.routines = [{ _id: "r1", name: "Diário", opex: { provider: "custom-groq", model: "llama" }, opencode: {} }]
        mocks.provisioning = [{ _id: "provisioning", provider: "custom-groq" }]
        expect(await customProviderUsages("custom-groq")).toEqual([
            { label: "Catalogador › Resumos de tarefas", href: "/integracoes/ia?aba=catalogador" },
            { label: "Secretário › modelo principal", href: "/integracoes/ia?aba=agente-secretario" },
            { label: "Agente rotineiro “Diário” › motor Opex", href: "/integracoes/ia?aba=rotineiros&agente=r1" },
            { label: "Rotineiros › modelo do subagente de provisionamento", href: "/integracoes/ia?aba=rotineiros" },
        ])
    })

    it("sem uso, lista vazia", async () => {
        mocks.features = [{ feature: "task-tags", settings: { provider: "jev" } }]
        expect(await customProviderUsages("custom-groq")).toEqual([])
    })
})
