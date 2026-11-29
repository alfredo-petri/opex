import { describe, expect, it } from "vitest"
import { reorderedIds } from "@/features/opencode-accounts/components/AccountRotationList"
import { nextCooldownEnd } from "@/features/opencode-accounts/hooks/useCooldownExpiry"
import { withAccountOrder, withAccountSelection, withActiveAccount } from "@/features/opencode-accounts/hooks/useOpencodeAccounts"
import type { OpencodeAccountDto, OpencodeAuthProviderDto } from "@/features/opencode-accounts/types"

const NOW = 1_800_000_000_000
const account = (id: string, overrides: Partial<OpencodeAccountDto> = {}): OpencodeAccountDto => ({ id, label: id, method: "oauth", active: false, needsAuth: null, inRotation: true, cooldown: null, ...overrides })
const row = (accounts: OpencodeAccountDto[], available = true): OpencodeAuthProviderDto => ({
    id: "anthropic",
    name: "Anthropic",
    providers: [],
    methods: [],
    envNames: [],
    accounts,
    envConnections: [],
    activeAccountId: accounts.find((item) => item.active)?.id ?? null,
    connected: true,
    rotation: { available, reason: available ? null : "sem plugin" },
})

describe("respostas otimistas da rotação", () => {
    const rows = [row([account("a", { active: true }), account("b"), account("c", { inRotation: false })])]

    it("reordena as contas do provider pela ordem pedida", () => {
        expect(withAccountOrder(rows, "anthropic", ["c", "a", "b"])[0]!.accounts.map((item) => item.id)).toEqual(["c", "a", "b"])
        expect(withAccountOrder(rows, "outro", ["c"])).toEqual(rows)
    })

    it("marca e desmarca a conta em uso", () => {
        expect(withAccountSelection(rows, "anthropic", "c", true)[0]!.accounts.map((item) => item.inRotation)).toEqual([true, true, true])
        expect(withAccountSelection(rows, "anthropic", "b", false)[0]!.accounts.map((item) => item.inRotation)).toEqual([true, false, false])
    })

    it("ativar mantém as em uso com a rotação e, sem ela, deixa só a ativa", () => {
        expect(withActiveAccount(rows, "anthropic", "c")[0]!.accounts.map((item) => [item.active, item.inRotation])).toEqual([
            [false, true],
            [false, true],
            [true, true],
        ])
        const single = [row([account("a", { active: true }), account("b", { inRotation: false })], false)]
        expect(withActiveAccount(single, "anthropic", "b")[0]!.accounts.map((item) => item.inRotation)).toEqual([false, true])
    })

    it("soltar sobre outra conta gera a nova ordem; no mesmo lugar, nada muda", () => {
        expect(reorderedIds(["a", "b", "c"], "c", "a")).toEqual(["c", "a", "b"])
        expect(reorderedIds(["a", "b", "c"], "a", "a")).toBeNull()
        expect(reorderedIds(["a", "b", "c"], "a", null)).toBeNull()
    })

    it("o próximo fim de cooldown ignora os vencidos", () => {
        const withCooldowns = [row([account("a", { cooldown: { until: NOW - 1, source: "default" } }), account("b", { cooldown: { until: NOW + 5_000, source: "default" } }), account("c", { cooldown: { until: NOW + 1_000, source: "default" } })])]
        expect(nextCooldownEnd(withCooldowns, NOW)).toBe(NOW + 1_000)
        expect(nextCooldownEnd(rows, NOW)).toBeNull()
    })
})
