import { beforeEach, describe, expect, it, vi } from "vitest"
import type { CredentialEntry } from "@opencode/client"

const mocks = vi.hoisted(() => ({
    client: {
        integration: {
            list: vi.fn(),
            get: vi.fn(),
            connect: { key: vi.fn() },
            oauth: { connect: vi.fn(), status: vi.fn(), complete: vi.fn(), cancel: vi.fn() },
            command: { connect: vi.fn(), status: vi.fn(), cancel: vi.fn() },
        },
        credential: { list: vi.fn(), activate: vi.fn(), update: vi.fn(), remove: vi.fn() },
        provider: { list: vi.fn() },
        rpc: { call: vi.fn() },
    },
    audit: vi.fn(),
    publish: vi.fn(),
    clearCache: vi.fn(),
    connection: vi.fn(),
}))

vi.mock("@nandobfer/integracoes/modules/integrations/ia/ai/opencode", () => ({ getOpencodeConnection: mocks.connection }))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/ai/opencode-client", () => ({ getOpencodeClient: vi.fn(async () => mocks.client) }))
vi.mock("@/lib/audit/record", () => ({ recordAudit: mocks.audit, AcaoAuditoria: { CRIAR: "CRIAR", ATUALIZAR: "ATUALIZAR", EXCLUIR: "EXCLUIR" } }))
vi.mock("@/lib/pusher/channels", () => ({ publishAppEvent: mocks.publish }))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/ai/catalog", () => ({ clearAiCatalogCache: mocks.clearCache }))
vi.mock("@/lib/db", () => ({ dbConnect: vi.fn(async () => undefined) }))

import { DomainError } from "@/lib/api/route"
import { OPENCODE_ACCOUNTS_UPDATED_EVENT } from "@/features/opencode-accounts/constants"
import { activateAccount, connectWithKey, listAuthProviders, oauthStatus, removeAccount, runOpencodeAccountsRefresh, setAccountOrder, setAccountSelected, startOauth, toDomainError } from "@/features/opencode-accounts/server/service"

const KEY = "sk-ant-NAO-PODE-VAZAR"
const anthropic = { id: "anthropic", name: "Anthropic", methods: [{ type: "key" }, { id: "claude-max", type: "oauth", label: "Claude Pro/Max" }, { id: "device", type: "oauth", label: "Dispositivo" }], connections: [] }
const existing: CredentialEntry = { id: "cred_old", integrationID: "anthropic", label: "Antiga", active: true, value: { type: "key", key: "sk-OLD" } }
const created: CredentialEntry = { id: "cred_new", integrationID: "anthropic", label: "Nova", active: false, value: { type: "key", key: KEY } }

beforeEach(() => {
    vi.clearAllMocks()
    mocks.connection.mockResolvedValue({ baseUrl: "http://oc", headers: {}, directory: "/repo" })
    mocks.client.integration.get.mockResolvedValue({ data: anthropic })
    mocks.client.integration.list.mockResolvedValue({ data: [anthropic] })
    mocks.client.provider.list.mockResolvedValue({ data: [] })
    mocks.client.credential.list.mockResolvedValue([existing])
    // Por padrão o opencode-multiaccount não está instalado (método RPC inexistente).
    mocks.client.rpc.call.mockRejectedValue({ _tag: "RpcError", type: "rpc.unavailable", message: "RPC not found" })
})

const NOW = 1_800_000_000_000
const rotationState = (overrides: Record<string, unknown> = {}) => ({ integrationID: "anthropic", configured: true, order: ["cred_new", "cred_old"], excluded: ["cred_new"], activeID: "cred_old", cooldowns: [], ...overrides })
const rpcReturns = (handlers: Record<string, (input: Record<string, unknown>) => unknown>) =>
    mocks.client.rpc.call.mockImplementation(async ({ method, input }: { method: string; input: Record<string, unknown> }) => {
        const handler = handlers[method]
        if (!handler) throw { _tag: "RpcError", type: "rpc.method_not_found", message: method }
        return { output: handler(input) }
    })

describe("rotação do opencode-multiaccount", () => {
    beforeEach(() => mocks.client.credential.list.mockResolvedValue([existing, created]))

    it("sem o plugin, a lista continua e a rotação fica indisponível", async () => {
        const rows = await listAuthProviders()
        expect(rows[0]!.rotation.available).toBe(false)
        expect(rows[0]!.accounts.map((account) => account.id)).toEqual(["cred_old", "cred_new"])
    })

    it("com o plugin, a lista segue a ordem e as contas em uso, sem location", async () => {
        rpcReturns({ state: () => ({ version: "0.3.0", integrations: [rotationState()] }) })
        const rows = await listAuthProviders()
        expect(mocks.client.rpc.call).toHaveBeenCalledWith({ rpcID: "nandobfer.opencode-multiaccount", method: "state", input: {} }, expect.anything())
        expect(rows[0]!.rotation.available).toBe(true)
        expect(rows[0]!.accounts.map((account) => [account.id, account.inRotation])).toEqual([
            ["cred_new", false],
            ["cred_old", true],
        ])
    })

    it("grava a ordem, audita os nomes e avisa a tela", async () => {
        rpcReturns({ state: () => ({ version: "0.3.0", integrations: [rotationState()] }), setOrder: (input) => rotationState({ order: input.order }) })
        await setAccountOrder("anthropic", ["cred_old", "cred_new"])
        expect(mocks.client.rpc.call).toHaveBeenCalledWith(expect.objectContaining({ method: "setOrder", input: { integrationID: "anthropic", order: ["cred_old", "cred_new"] } }), expect.anything())
        expect(mocks.audit.mock.calls[0]![0]).toMatchObject({ antes: { ordem: ["Nova", "Antiga"] }, depois: { ordem: ["Antiga", "Nova"] } })
        expect(mocks.publish).toHaveBeenCalledWith(OPENCODE_ACCOUNTS_UPDATED_EVENT, { integrationId: "anthropic" })
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(KEY)
    })

    it("ordem com conta de outro provider responde 404 sem chamar o plugin", async () => {
        await expect(setAccountOrder("anthropic", ["cred_zzz"])).rejects.toMatchObject({ status: 404 })
        expect(mocks.client.rpc.call).not.toHaveBeenCalledWith(expect.objectContaining({ method: "setOrder" }), expect.anything())
    })

    it("tirar a ativa de uso vira 409 em pt-BR, sem auditoria nem evento", async () => {
        mocks.client.rpc.call.mockRejectedValue({ _tag: "RpcError", type: "active_credential", message: "x", data: { credentialID: "cred_old" } })
        await expect(setAccountSelected("cred_old", false)).rejects.toMatchObject({ status: 409, code: "OPENCODE_ROTATION_ACTIVE", message: expect.stringMatching(/conta ativa/) })
        expect(mocks.audit).not.toHaveBeenCalled()
        expect(mocks.publish).not.toHaveBeenCalled()
    })

    it("sem o plugin, gravar a rotação responde 409 com o aviso", async () => {
        await expect(setAccountSelected("cred_new", true)).rejects.toMatchObject({ status: 409, code: "OPENCODE_ROTATION_UNAVAILABLE" })
    })

    it("usar agora uma conta fora da rotação a põe em uso antes de ativar", async () => {
        const calls: string[] = []
        rpcReturns({
            state: () => ({ version: "0.3.0", integrations: [rotationState()] }),
            setSelected: (input) => {
                calls.push(`setSelected:${String(input.credentialID)}:${String(input.selected)}`)
                return rotationState({ excluded: [] })
            },
        })
        mocks.client.credential.activate.mockImplementation(async () => calls.push("activate"))
        await activateAccount("cred_new")
        expect(calls).toEqual(["setSelected:cred_new:true", "activate"])
    })

    it("usar agora que falha no OpenCode devolve a conta para fora da rotação", async () => {
        let excluded = ["cred_new"]
        rpcReturns({
            state: () => ({ version: "0.3.0", integrations: [rotationState({ excluded })] }),
            setSelected: (input) => {
                excluded = input.selected ? excluded.filter((id) => id !== input.credentialID) : [...excluded, String(input.credentialID)]
                return rotationState({ excluded })
            },
        })
        mocks.client.credential.activate.mockRejectedValueOnce({ _tag: "InvalidRequestError", message: "recusada" })
        await expect(activateAccount("cred_new")).rejects.toMatchObject({ status: 400 })
        expect(excluded).toEqual(["cred_new"])
        expect(mocks.audit).not.toHaveBeenCalled()
        expect(mocks.publish).not.toHaveBeenCalled()
    })

    it("audita o estado real da seleção e ignora pedidos repetidos", async () => {
        let excluded = ["cred_new"]
        rpcReturns({
            state: () => ({ version: "0.3.0", integrations: [rotationState({ excluded })] }),
            setSelected: (input) => {
                excluded = input.selected ? excluded.filter((id) => id !== input.credentialID) : [...new Set([...excluded, String(input.credentialID)])]
                return rotationState({ excluded })
            },
        })
        await setAccountSelected("cred_new", true)
        expect(mocks.audit).toHaveBeenCalledTimes(1)
        expect(mocks.audit.mock.calls[0]![0]).toMatchObject({ antes: { emUso: false }, depois: { emUso: true } })
        // Repetido (timeout ou aba desatualizada): nada mudou, nada é auditado.
        await setAccountSelected("cred_new", true)
        expect(mocks.audit).toHaveBeenCalledTimes(1)
        expect(mocks.publish).toHaveBeenCalledTimes(1)
    })

    it("a rotina só avisa os providers cuja rotação mudou", async () => {
        let state = rotationState()
        rpcReturns({ state: () => ({ version: "0.3.0", integrations: [state] }) })
        await runOpencodeAccountsRefresh(NOW)
        await runOpencodeAccountsRefresh(NOW)
        expect(mocks.publish).not.toHaveBeenCalled()
        state = rotationState({ cooldowns: [{ credentialID: "cred_old", until: NOW + 60_000, source: "default" }] })
        expect(await runOpencodeAccountsRefresh(NOW)).toMatch(/1 provider/)
        expect(mocks.publish).toHaveBeenCalledTimes(1)
        expect(mocks.publish).toHaveBeenCalledWith(OPENCODE_ACCOUNTS_UPDATED_EVENT, { integrationId: "anthropic" })
    })
})

describe("listAuthProviders", () => {
    it("consulta no diretório configurado e não devolve o valor das credenciais", async () => {
        const rows = await listAuthProviders()
        expect(mocks.client.integration.list).toHaveBeenCalledWith({ location: { directory: "/repo" } })
        expect(rows[0]).toMatchObject({ id: "anthropic", activeAccountId: "cred_old" })
        expect(JSON.stringify(rows)).not.toContain("sk-OLD")
    })
})

describe("connectWithKey", () => {
    it("adiciona a conta, seleciona a nova e audita sem a chave", async () => {
        mocks.client.credential.list.mockResolvedValueOnce([existing]).mockResolvedValueOnce([existing, created])
        await connectWithKey("anthropic", { key: KEY, label: "Nova" })
        expect(mocks.client.integration.connect.key).toHaveBeenCalledWith({ integrationID: "anthropic", location: { directory: "/repo" }, key: KEY, label: "Nova", answer: undefined })
        expect(mocks.client.credential.activate).toHaveBeenCalledWith({ credentialID: "cred_new" })
        expect(mocks.audit).toHaveBeenCalledOnce()
        expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(KEY)
        expect(mocks.clearCache).toHaveBeenCalled()
        expect(mocks.publish).toHaveBeenCalledWith(OPENCODE_ACCOUNTS_UPDATED_EVENT, { integrationId: "anthropic" })
    })

    it("recusa provider sem login por chave", async () => {
        mocks.client.integration.get.mockResolvedValue({ data: { ...anthropic, methods: [{ id: "x", type: "oauth", label: "X" }] } })
        await expect(connectWithKey("anthropic", { key: KEY })).rejects.toMatchObject({ status: 409 })
        expect(mocks.client.integration.connect.key).not.toHaveBeenCalled()
    })
})

describe("startOauth", () => {
    const attempt = (mode: "auto" | "code", url: string) => ({ data: { attemptID: "att_1", url, instructions: "Enter code: AB-12", mode, time: { created: 1, expires: 2 } } })

    it("devolve a tentativa do modo código", async () => {
        mocks.client.integration.oauth.connect.mockResolvedValue(attempt("code", "https://claude.ai/oauth/authorize?redirect_uri=https%3A%2F%2Fconsole.anthropic.com%2Fcallback"))
        await expect(startOauth("anthropic", { methodId: "claude-max" })).resolves.toMatchObject({ attemptId: "att_1", mode: "code" })
        expect(mocks.client.integration.oauth.cancel).not.toHaveBeenCalled()
    })

    it("libera o modo automático de código de dispositivo", async () => {
        mocks.client.integration.oauth.connect.mockResolvedValue(attempt("auto", "https://github.com/login/device"))
        await expect(startOauth("anthropic", { methodId: "device" })).resolves.toMatchObject({ mode: "auto", instructions: "Enter code: AB-12" })
    })

    it("cancela e recusa o login com retorno em localhost", async () => {
        mocks.client.integration.oauth.connect.mockResolvedValue(attempt("auto", "https://auth.openai.com/oauth/authorize?redirect_uri=http%3A%2F%2Flocalhost%3A1455%2Fauth%2Fcallback"))
        mocks.client.integration.oauth.cancel.mockResolvedValue(undefined)
        await expect(startOauth("anthropic", { methodId: "device" })).rejects.toMatchObject({ status: 409, code: "OPENCODE_OAUTH_LOCAL_CALLBACK" })
        expect(mocks.client.integration.oauth.cancel).toHaveBeenCalledWith({ integrationID: "anthropic", attemptID: "att_1", location: { directory: "/repo" } })
    })

    it("ao concluir pelo status, seleciona a conta nova uma única vez", async () => {
        mocks.client.integration.oauth.connect.mockResolvedValue(attempt("auto", "https://github.com/login/device"))
        await startOauth("anthropic", { methodId: "device" })
        mocks.client.integration.oauth.status.mockResolvedValue({ data: { status: "complete", time: { created: 1, expires: 2 } } })
        mocks.client.credential.list.mockResolvedValue([existing, created])
        await expect(oauthStatus("anthropic", "att_1")).resolves.toEqual({ status: "complete", message: null })
        await oauthStatus("anthropic", "att_1")
        expect(mocks.client.credential.activate).toHaveBeenCalledOnce()
        expect(mocks.audit).toHaveBeenCalledOnce()
    })
})

describe("selecionar e remover", () => {
    it("seleciona a conta e audita a troca", async () => {
        mocks.client.credential.list.mockResolvedValue([existing, created])
        await activateAccount("cred_new")
        expect(mocks.client.credential.activate).toHaveBeenCalledWith({ credentialID: "cred_new" })
        expect(mocks.audit.mock.calls[0]![0]).toMatchObject({ entidadeId: "cred_new", antes: { contaSelecionada: "Antiga" }, depois: { contaSelecionada: "Nova" } })
    })

    it("conta inexistente responde 404 sem chamar o OpenCode", async () => {
        await expect(removeAccount("cred_zzz")).rejects.toMatchObject({ status: 404 })
        expect(mocks.client.credential.remove).not.toHaveBeenCalled()
    })
})

describe("toDomainError", () => {
    it("traduz os erros do OpenCode para pt-BR", () => {
        expect(toDomainError({ _tag: "UnauthorizedError", message: "Authentication required" })).toMatchObject({ status: 502, code: "OPENCODE_UNAUTHORIZED" })
        expect(toDomainError({ _tag: "IntegrationNotFoundError", message: "x" })).toMatchObject({ status: 404 })
        expect(toDomainError({ name: "ClientError", reason: "Transport" })).toMatchObject({ code: "OPENCODE_UNREACHABLE" })
        expect(toDomainError(new Error("boom"))).toBeInstanceOf(DomainError)
    })
})
