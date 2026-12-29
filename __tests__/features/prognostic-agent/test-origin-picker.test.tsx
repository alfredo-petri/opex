/** @vitest-environment happy-dom */
import React from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { TestPublicationDto } from "@/features/epics/telemetry/types"

/** Seletor de publicações com muitas páginas (OPE-293): a lista é a real; só a API é simulada. */

const mocks = vi.hoisted(() => ({ get: vi.fn() }))

vi.mock("framer-motion", async () => (await import("../../helpers/framer-motion")).framerMotionMock())
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get: mocks.get } }))

import { OriginField } from "@/features/prognostic-agent/components/new-run/OriginField"
import type { NewRunState } from "@/features/prognostic-agent/hooks/useNewRun"

const [TOTAL, PAGE, ROW, LIST] = [120, 50, 48, 288]
const idOf = (index: number) => String(index).padStart(24, "0")
// Republicações do mesmo commit: só o horário muda, e a busca não separa uma da outra.
const publications = Array.from({ length: TOTAL }, (_, index): TestPublicationDto => ({ id: idOf(index), projectId: "p1", projectName: "Dndicas", repo: "o/app", sha: "abc1234".padEnd(40, "0"), branch: "epic/x", activatedAt: "2026-12-29T18:00:00.000Z", endedAt: "2026-12-29T18:10:00.000Z", lastReceivedAt: null, live: false, batches: index + 2, deliveries: [] }))

const choose = vi.fn()
const options = () => screen.getAllByRole("option")
const input = () => screen.getByLabelText("Buscar publicação")
const key = (name: string) => fireEvent.keyDown(input(), { key: name })
const active = () => document.getElementById(input().getAttribute("aria-activedescendant")!)
const more = async (loaded: number) => {
    fireEvent.click(screen.getByRole("button", { name: "Mostrar mais antigas" }))
    await waitFor(() => expect(options()[0]!.getAttribute("aria-setsize")).toBe(String(loaded)))
}

beforeEach(async () => {
    vi.clearAllMocks()
    // O happy-dom não calcula leiaute: a lista e as opções ganham a altura que têm na tela.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this.tagName === "UL" ? LIST : ROW
    })
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(LIST)
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
        return Number.parseFloat(this.querySelector<HTMLElement>("li[role=presentation]")?.style.height ?? "0")
    })
    mocks.get.mockImplementation(async (_path: string, { params }: { params: { after?: string } }) => {
        const start = Number(params.after ?? 0)
        return { data: { success: true, data: { publications: publications.slice(start, start + PAGE), next: start + PAGE < TOTAL ? String(start + PAGE) : null } } }
    })
    const state = { epicId: "e1", origin: "test", chooseOrigin: vi.fn(), publicationId: "", choosePublication: choose, preview: null } as unknown as NewRunState
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <OriginField state={state} />
        </QueryClientProvider>,
    )
    await waitFor(() => expect(document.getElementById("new-run-publication")).not.toBeNull())
    fireEvent.click(document.getElementById("new-run-publication")!)
    await waitFor(() => expect(options()).toHaveLength(PAGE))
})
afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
})

describe("seletor de publicações com várias páginas", () => {
    it("monta só as opções da área visível, por mais páginas que sejam carregadas", async () => {
        await more(100)
        expect(options().length).toBeLessThan(20)
        await more(TOTAL)
        expect(options().length).toBeLessThan(20)
        expect(screen.queryByRole("button", { name: "Mostrar mais antigas" })).toBeNull()
    })

    it("as setas percorrem todas, rolando até a ativa, e Enter escolhe a mais antiga", async () => {
        await more(100)
        await more(TOTAL)
        const list = screen.getByRole("listbox")
        for (let index = 0; index < TOTAL; index++) {
            key("ArrowDown")
            expect(active()?.getAttribute("aria-posinset")).toBe(String(index + 1))
        }
        expect(list.scrollTop).toBeGreaterThanOrEqual((TOTAL - 1) * ROW - LIST)
        expect(options().length).toBeLessThan(20)
        key("Enter")
        expect(choose).toHaveBeenCalledWith(idOf(TOTAL - 1))
    })

    it("rolando com o mouse, as antigas aparecem e podem ser escolhidas", async () => {
        await more(100)
        const list = screen.getByRole("listbox")
        list.scrollTop = 90 * ROW
        fireEvent.scroll(list)
        const old = await waitFor(() => options().find((option) => option.getAttribute("aria-posinset") === "92")!)
        // A opção que passa por baixo do mouse parado não vira a ativa; a apontada, sim.
        fireEvent.mouseEnter(old)
        expect(input().getAttribute("aria-activedescendant")).toBeNull()
        fireEvent.mouseMove(old)
        expect(active()).toBe(old)
        fireEvent.click(old)
        expect(choose).toHaveBeenCalledWith(idOf(91))
    })
})
