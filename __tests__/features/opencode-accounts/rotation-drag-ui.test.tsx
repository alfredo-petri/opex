/** @vitest-environment happy-dom */
import React from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { framerMotionMock } from "../../helpers/framer-motion"
import type { OpencodeAuthProviderDto } from "@/features/opencode-accounts/types"

const mocks = vi.hoisted(() => ({ reorder: vi.fn(), toggle: vi.fn(), activate: vi.fn() }))
vi.mock("framer-motion", () => framerMotionMock())
vi.mock("@/features/opencode-accounts/hooks/useOpencodeAccounts", () => {
    const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }
    return {
        useActivateOpencodeAccount: () => ({ ...idle, mutate: mocks.activate }),
        useToggleOpencodeAccount: () => ({ ...idle, mutate: mocks.toggle }),
        useReorderOpencodeAccounts: () => ({ ...idle, mutate: mocks.reorder }),
        useRemoveOpencodeAccount: () => idle,
        useRenameOpencodeAccount: () => idle,
    }
})

import { AccountRotationList } from "@/features/opencode-accounts/components/AccountRotationList"

const NOW = Date.UTC(2026, 10, 28, 18, 0, 0)
const row: OpencodeAuthProviderDto = {
    id: "anthropic",
    name: "Anthropic",
    providers: [],
    methods: [],
    envNames: [],
    accounts: [
        { id: "cred_a", label: "Pessoal", method: "key", active: true, needsAuth: null, inRotation: true, cooldown: null },
        { id: "cred_c", label: "Reserva", method: "oauth", active: false, needsAuth: null, inRotation: true, cooldown: null },
        { id: "cred_b", label: "Trabalho", method: "oauth", active: false, needsAuth: null, inRotation: false, cooldown: null },
    ],
    envConnections: [],
    activeAccountId: "cred_a",
    connected: true,
    rotation: { available: true, reason: null },
}

const ROW_HEIGHT = 70
const rect = (top: number, height: number, width = 400) => ({ top, bottom: top + height, left: 0, right: width, width, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect
const item = (id: string) => document.querySelector<HTMLLIElement>(`li[data-account-id="${id}"]`)!
const order = () => [...document.querySelectorAll<HTMLLIElement>("li[data-account-id]")].map((li) => li.dataset.accountId)

beforeEach(() => {
    vi.clearAllMocks()
    // Leiaute simulado: cada conta numa faixa de 70 px; a lista cobre as três.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        const id = this.dataset.accountId
        if (id) return rect(order().indexOf(id) * ROW_HEIGHT, ROW_HEIGHT - 8)
        if (this.tagName === "UL") return rect(0, ROW_HEIGHT * 3)
        return rect(0, 0, 0)
    })
})
afterEach(async () => {
    cleanup()
    vi.restoreAllMocks()
    vi.useRealTimers()
    // O dnd-kit tira o ouvinte do documento que barra o clique de soltar 50 ms depois do fim do arraste.
    await new Promise((resolve) => setTimeout(resolve, 60))
})

/** Arrasta a conta pelo card (mouse) até a faixa de `targetIndex`, sem soltar. */
function dragCard(id: string, targetIndex: number) {
    const start = order().indexOf(id) * ROW_HEIGHT + 20
    fireEvent.mouseDown(item(id).querySelector("[data-slot='account-card'] span")!, { button: 0, clientX: 100, clientY: start })
    fireEvent.mouseMove(document, { clientX: 100, clientY: start + 10 })
    fireEvent.mouseMove(document, { clientX: 100, clientY: targetIndex * ROW_HEIGHT + 20 })
}

describe("arrastar o card das contas (OPE-224)", () => {
    it("mostra a posição na rotação e marca a conta fora de uso", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        expect([...document.querySelectorAll("[data-slot='rotation-position']")].map((node) => node.textContent)).toEqual(["1º", "2º", "–"])
        expect(screen.getAllByText("Fora da rotação")).toHaveLength(1)
        expect(item("cred_b").querySelector("[data-slot='account-card']")!.textContent).toContain("Fora da rotação")
    })

    it("durante o arraste, o card levanta num overlay e o lugar de origem vira um tracejado", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        act(() => dragCard("cred_b", 0))
        expect(item("cred_b").dataset.dragging).toBe("true")
        expect(item("cred_b").querySelector("[data-slot='drag-placeholder']")).toBeTruthy()
        expect(item("cred_b").querySelector("[data-slot='account-card']")!.classList.contains("invisible")).toBe(true)
        // O overlay fica em portal no body, fora do painel que corta o conteúdo.
        const preview = document.body.querySelector("[data-slot='account-drag-preview']")
        expect(preview).toBeTruthy()
        expect(preview!.closest("ul[aria-label='Contas de Anthropic']")).toBeNull()
        expect(preview!.textContent).toContain("Trabalho")
    })

    it("ao soltar, a nova ordem vale na hora e é gravada; o clique de soltar não alterna o uso", async () => {
        vi.useFakeTimers()
        render(<AccountRotationList row={row} now={NOW} />)
        act(() => dragCard("cred_b", 0))
        act(() => {
            fireEvent.mouseUp(document, { clientX: 100, clientY: 20 })
        })
        expect(mocks.reorder).toHaveBeenCalledWith({ integrationId: "anthropic", order: ["cred_b", "cred_a", "cred_c"] }, expect.objectContaining({ onSettled: expect.any(Function) }))
        // Regressão: o item não volta ao lugar antigo enquanto o otimista (assíncrono) não chega ao cache.
        expect(order()).toEqual(["cred_b", "cred_a", "cred_c"])
        fireEvent.click(screen.getByRole("button", { name: "Pôr a conta Trabalho em uso" }))
        expect(mocks.toggle).not.toHaveBeenCalled()
        await act(async () => {
            vi.runAllTimers()
        })
        expect(document.body.querySelector("[data-slot='account-drag-preview']")).toBeNull()
        fireEvent.click(screen.getByRole("button", { name: "Pôr a conta Trabalho em uso" }))
        expect(mocks.toggle).toHaveBeenCalledWith({ integrationId: "anthropic", accountId: "cred_b", selected: true })
    })

    it("se a gravação falhar, a ordem volta à do servidor", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        act(() => dragCard("cred_b", 0))
        act(() => {
            fireEvent.mouseUp(document, { clientX: 100, clientY: 20 })
        })
        expect(order()).toEqual(["cred_b", "cred_a", "cred_c"])
        const [, options] = mocks.reorder.mock.calls[0] as [unknown, { onSettled: () => void }]
        act(() => options.onSettled())
        expect(order()).toEqual(["cred_a", "cred_c", "cred_b"])
    })

    it("Esc cancela o arraste sem gravar", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        act(() => dragCard("cred_b", 0))
        act(() => {
            fireEvent.keyDown(document, { key: "Escape", code: "Escape" })
        })
        expect(mocks.reorder).not.toHaveBeenCalled()
        expect(order()).toEqual(["cred_a", "cred_c", "cred_b"])
        expect(item("cred_b").dataset.dragging).toBeUndefined()
    })

    it("um clique curto no card continua pondo a conta em uso", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        fireEvent.click(screen.getByRole("button", { name: "Pôr a conta Trabalho em uso" }))
        expect(mocks.toggle).toHaveBeenCalledWith({ integrationId: "anthropic", accountId: "cred_b", selected: true })
    })

    it("sem a rotação, não há arraste, puxador nem posição", () => {
        render(<AccountRotationList row={{ ...row, rotation: { available: false, reason: "sem plugin" } }} now={NOW} />)
        expect(screen.queryByRole("button", { name: /Arrastar a conta/ })).toBeNull()
        expect(document.querySelector("[data-slot='rotation-position']")).toBeNull()
        act(() => dragCard("cred_b", 0))
        expect(document.body.querySelector("[data-slot='account-drag-preview']")).toBeNull()
    })

    it("soltar com o ponteiro fora da lista cancela sem gravar", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        // Regressão: com a cópia presa na lista, o `closestCenter` puro caía sobre a última conta e gravava.
        act(() => dragCard("cred_a", 2))
        act(() => {
            // Abaixo da última conta (a lista vai até ~202 px).
            fireEvent.mouseMove(document, { clientX: 100, clientY: 400 })
        })
        act(() => {
            fireEvent.mouseUp(document, { clientX: 100, clientY: 400 })
        })
        expect(mocks.reorder).not.toHaveBeenCalled()
        expect(order()).toEqual(["cred_a", "cred_c", "cred_b"])
        // Ao lado da lista também é fora.
        act(() => dragCard("cred_b", 0))
        act(() => {
            fireEvent.mouseMove(document, { clientX: 900, clientY: 20 })
        })
        act(() => {
            fireEvent.mouseUp(document, { clientX: 900, clientY: 20 })
        })
        expect(mocks.reorder).not.toHaveBeenCalled()
        expect(order()).toEqual(["cred_a", "cred_c", "cred_b"])
    })

    it("duas reordenações seguidas: o fim da primeira gravação não desfaz a ordem local da segunda", () => {
        render(<AccountRotationList row={row} now={NOW} />)
        act(() => dragCard("cred_b", 0))
        act(() => {
            fireEvent.mouseUp(document, { clientX: 100, clientY: 20 })
        })
        expect(order()).toEqual(["cred_b", "cred_a", "cred_c"])
        act(() => dragCard("cred_c", 0))
        act(() => {
            fireEvent.mouseUp(document, { clientX: 100, clientY: 20 })
        })
        expect(mocks.reorder).toHaveBeenLastCalledWith({ integrationId: "anthropic", order: ["cred_c", "cred_b", "cred_a"] }, expect.anything())
        expect(order()).toEqual(["cred_c", "cred_b", "cred_a"])
        const settle = (call: number) => (mocks.reorder.mock.calls[call] as [unknown, { onSettled: () => void }])[1].onSettled()
        act(() => settle(0))
        expect(order()).toEqual(["cred_c", "cred_b", "cred_a"])
        act(() => settle(1))
        expect(order()).toEqual(["cred_a", "cred_c", "cred_b"])
    })

    it("reordena pelo toque: segurar o card levanta e soltar grava a ordem", async () => {
        vi.useFakeTimers()
        render(<AccountRotationList row={row} now={NOW} />)
        const target = item("cred_b").querySelector("[data-slot='account-card'] span")!
        const start = 2 * ROW_HEIGHT + 20
        fireEvent.touchStart(target, { touches: [{ clientX: 100, clientY: start }] })
        // Antes do atraso de 180 ms, nada levanta (a página pode rolar).
        await act(async () => {
            vi.advanceTimersByTime(100)
        })
        expect(item("cred_b").dataset.dragging).toBeUndefined()
        await act(async () => {
            vi.advanceTimersByTime(100)
        })
        expect(item("cred_b").dataset.dragging).toBe("true")
        act(() => {
            fireEvent.touchMove(document, { touches: [{ clientX: 100, clientY: 20 }] })
            fireEvent.touchEnd(document, { touches: [], changedTouches: [{ clientX: 100, clientY: 20 }] })
        })
        expect(mocks.reorder).toHaveBeenCalledWith({ integrationId: "anthropic", order: ["cred_b", "cred_a", "cred_c"] }, expect.anything())
        expect(order()).toEqual(["cred_b", "cred_a", "cred_c"])
    })

    it("reordena pelo teclado no puxador: Espaço levanta, seta move e Espaço solta", async () => {
        vi.useFakeTimers()
        render(<AccountRotationList row={row} now={NOW} />)
        const handle = screen.getByRole("button", { name: "Arrastar a conta Trabalho" })
        handle.focus()
        fireEvent.keyDown(handle, { key: " ", code: "Space" })
        // O sensor de teclado passa a ouvir as teclas no tick seguinte.
        await act(async () => {
            vi.advanceTimersByTime(0)
        })
        expect(item("cred_b").dataset.dragging).toBe("true")
        act(() => {
            fireEvent.keyDown(document, { key: "ArrowUp", code: "ArrowUp" })
        })
        act(() => {
            fireEvent.keyDown(document, { key: "ArrowUp", code: "ArrowUp" })
        })
        act(() => {
            fireEvent.keyDown(document, { key: " ", code: "Space" })
        })
        expect(mocks.reorder).toHaveBeenCalledWith({ integrationId: "anthropic", order: ["cred_b", "cred_a", "cred_c"] }, expect.anything())
        expect(order()).toEqual(["cred_b", "cred_a", "cred_c"])
    })
})
