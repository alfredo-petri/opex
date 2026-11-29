/** @vitest-environment happy-dom */

import React from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, renderHook, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OpencodeAccountDto, OpencodeAuthProviderDto } from "@/features/opencode-accounts/types"

/** Mutações otimistas da rotação (OPE-224): estado imediato, reversão com toast na falha. */
const mocks = vi.hoisted(() => ({ put: vi.fn(), patch: vi.fn(), toastError: vi.fn(), toastSuccess: vi.fn() }))
vi.mock("@/lib/api", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), api: { put: mocks.put, patch: mocks.patch, get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))
vi.mock("sonner", () => ({ toast: { error: mocks.toastError, success: mocks.toastSuccess } }))

import { OPENCODE_ACCOUNTS_QUERY_KEY, useReorderOpencodeAccounts, useToggleOpencodeAccount } from "@/features/opencode-accounts/hooks/useOpencodeAccounts"

const account = (id: string, inRotation = true): OpencodeAccountDto => ({ id, label: id, method: "oauth", active: id === "a", needsAuth: null, inRotation, cooldown: null })
const rows: OpencodeAuthProviderDto[] = [
    { id: "anthropic", name: "Anthropic", providers: [], methods: [], envNames: [], accounts: [account("a"), account("b"), account("c", false)], envConnections: [], activeAccountId: "a", connected: true, rotation: { available: true, reason: null } },
]

function setup() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } })
    client.setQueryData(OPENCODE_ACCOUNTS_QUERY_KEY, rows)
    // Sem queryFn real: a invalidação do onSettled não pode sobrescrever o cache durante o teste.
    vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined)
    const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const cached = () => client.getQueryData<OpencodeAuthProviderDto[]>(OPENCODE_ACCOUNTS_QUERY_KEY)![0]!.accounts
    return { client, wrapper, cached }
}

const deferred = () => {
    let resolve!: (value: unknown) => void
    let reject!: (error: unknown) => void
    const promise = new Promise((res, rej) => {
        resolve = res
        reject = rej
    })
    return { promise, resolve, reject }
}

beforeEach(() => vi.clearAllMocks())

describe("useReorderOpencodeAccounts", () => {
    it("aplica a ordem na hora e mantém depois do sucesso", async () => {
        const { wrapper, cached } = setup()
        const request = deferred()
        mocks.put.mockReturnValue(request.promise)
        const { result } = renderHook(() => useReorderOpencodeAccounts(), { wrapper })
        act(() => result.current.mutate({ integrationId: "anthropic", order: ["c", "a", "b"] }))
        await waitFor(() => expect(cached().map((item) => item.id)).toEqual(["c", "a", "b"]))
        expect(mocks.put).toHaveBeenCalledWith("/ai/providers/opencode/accounts/anthropic/order", { order: ["c", "a", "b"] })
        await act(async () => request.resolve({ data: { success: true, data: { order: ["c", "a", "b"] } } }))
        await waitFor(() => expect(result.current.isSuccess).toBe(true))
        expect(cached().map((item) => item.id)).toEqual(["c", "a", "b"])
        expect(mocks.toastError).not.toHaveBeenCalled()
    })

    it("falha na gravação restaura a ordem anterior e avisa com toast", async () => {
        const { wrapper, cached } = setup()
        const request = deferred()
        mocks.put.mockReturnValue(request.promise)
        const { result } = renderHook(() => useReorderOpencodeAccounts(), { wrapper })
        act(() => result.current.mutate({ integrationId: "anthropic", order: ["c", "a", "b"] }))
        await waitFor(() => expect(cached().map((item) => item.id)).toEqual(["c", "a", "b"]))
        await act(async () => request.reject(new Error("rede")))
        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(cached().map((item) => item.id)).toEqual(["a", "b", "c"])
        expect(mocks.toastError).toHaveBeenCalledTimes(1)
    })

    it("duas reordenações seguidas rodam em fila: a segunda só sai depois da primeira e é a que fica", async () => {
        const { wrapper, cached } = setup()
        const first = deferred()
        const second = deferred()
        mocks.put.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
        const { result } = renderHook(() => useReorderOpencodeAccounts(), { wrapper })
        act(() => result.current.mutate({ integrationId: "anthropic", order: ["b", "a", "c"] }))
        act(() => result.current.mutate({ integrationId: "anthropic", order: ["c", "b", "a"] }))
        await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(1))
        // A segunda espera a primeira terminar: nunca correm em paralelo (a mais lenta não sobrescreve a mais nova).
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(mocks.put).toHaveBeenCalledTimes(1)
        await act(async () => first.resolve({ data: { success: true, data: {} } }))
        await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(2))
        expect(mocks.put).toHaveBeenLastCalledWith("/ai/providers/opencode/accounts/anthropic/order", { order: ["c", "b", "a"] })
        await act(async () => second.resolve({ data: { success: true, data: {} } }))
        await waitFor(() => expect(result.current.isSuccess).toBe(true))
        expect(cached().map((item) => item.id)).toEqual(["c", "b", "a"])
    })
})

describe("useToggleOpencodeAccount", () => {
    it("marca em uso na hora e confirma com toast de sucesso", async () => {
        const { wrapper, cached } = setup()
        mocks.patch.mockResolvedValue({ data: { success: true, data: { selected: true } } })
        const { result } = renderHook(() => useToggleOpencodeAccount(), { wrapper })
        act(() => result.current.mutate({ integrationId: "anthropic", accountId: "c", selected: true }))
        await waitFor(() => expect(result.current.isSuccess).toBe(true))
        expect(cached().find((item) => item.id === "c")?.inRotation).toBe(true)
        expect(mocks.patch).toHaveBeenCalledWith("/ai/providers/opencode/accounts/credentials/c/selection", { selected: true })
        expect(mocks.toastSuccess).toHaveBeenCalledWith("Conta posta em uso")
    })

    it("recusa do servidor restaura a seleção anterior e avisa com toast", async () => {
        const { wrapper, cached } = setup()
        const request = deferred()
        mocks.patch.mockReturnValue(request.promise)
        const { result } = renderHook(() => useToggleOpencodeAccount(), { wrapper })
        act(() => result.current.mutate({ integrationId: "anthropic", accountId: "b", selected: false }))
        await waitFor(() => expect(cached().find((item) => item.id === "b")?.inRotation).toBe(false))
        await act(async () => request.reject(new Error("409")))
        await waitFor(() => expect(result.current.isError).toBe(true))
        expect(cached().find((item) => item.id === "b")?.inRotation).toBe(true)
        expect(mocks.toastError).toHaveBeenCalledTimes(1)
        expect(mocks.toastSuccess).not.toHaveBeenCalled()
    })
})
