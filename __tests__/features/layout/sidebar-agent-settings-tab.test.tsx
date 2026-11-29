/** @vitest-environment happy-dom */

import React, { useState } from "react"
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { Bot, Orbit } from "lucide-react"
import { framerMotionMock } from "../../helpers/framer-motion"

const mocks = vi.hoisted(() => ({ push: vi.fn(), basePath: "" }))

vi.mock("framer-motion", () => framerMotionMock())
vi.mock("next/navigation", () => ({ usePathname: () => window.location.pathname, useRouter: () => ({ push: mocks.push }) }))
vi.mock("@/lib/base-path", async (importOriginal) => {
    const actual = (await importOriginal()) as Record<string, unknown>
    return {
        ...actual,
        get BASE_PATH() {
            return mocks.basePath
        },
    }
})
vi.mock("next/link", () => ({
    default: ({ children, href, ...props }: { children: React.ReactNode; href: string } & Record<string, unknown>) => (
        <a href={href} {...props}>
            {children}
        </a>
    ),
}))

import { IntegrationTabs, useIntegrationTab } from "@nandobfer/integracoes/react"
import { SidebarNavGroup } from "@/features/layout/components/sidebar/SidebarNavGroup"
import type { NavGroupDef } from "@/features/layout/types"

const AGENTS: NavGroupDef = {
    kind: "group",
    id: "agentes",
    label: "Agentes",
    icon: Bot,
    items: [
        { href: "/agente-opex", label: "Opex", title: "Agente Opex", icon: Bot, settings: { href: "/integracoes/ia?aba=agente-opex", label: "Configurações do agente Opex" } },
        { href: "/agente-maddox", label: "Maddox", title: "Agente Maddox", icon: Orbit, settings: { href: "/integracoes/ia?aba=agente-maddox", label: "Configurações do agente Maddox" } },
    ],
}

const TABS = [
    { id: "provedores", label: "Provedores", icon: Bot },
    { id: "agente-opex", label: "Opex", icon: Bot },
    { id: "agente-maddox", label: "Maddox", icon: Orbit },
] as const
type Tab = (typeof TABS)[number]["id"]

/** Página da IA reduzida: as abas reais da lib (com "Descartar alterações?") e um rascunho por aba. */
function AiPage() {
    const [draft, setDraft] = useState("")
    const { tab, requestTab, pendingTab, confirmDiscard, cancelDiscard } = useIntegrationTab<Tab>(
        TABS.map((item) => item.id),
        "provedores",
        draft !== "",
        () => setDraft(""),
    )
    return (
        <main>
            <IntegrationTabs tabs={TABS} active={tab} onSelect={requestTab} pendingTab={pendingTab} onConfirmDiscard={confirmDiscard} onCancelDiscard={cancelDiscard} label="Seções de Inteligência Artificial">
                <textarea aria-label={`Instruções ${tab}`} value={draft} onChange={(event) => setDraft(event.target.value)} />
            </IntegrationTabs>
        </main>
    )
}

function renderApp() {
    return render(
        <>
            <nav aria-label="Menu principal">
                <ul>
                    <SidebarNavGroup group={AGENTS} activeHref={null} collapsed reduceMotion />
                </ul>
            </nav>
            <AiPage />
        </>,
    )
}

function clickSettings(name: string) {
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Agentes" }), { pointerType: "mouse" })
    fireEvent.click(screen.getByRole("button", { name }))
}

const search = () => new URLSearchParams(window.location.search).get("aba")

beforeEach(() => {
    mocks.push.mockReset()
    mocks.basePath = ""
    window.history.replaceState(null, "", "/integracoes/ia?aba=agente-opex")
})
afterEach(() => {
    cleanup()
    window.history.replaceState(null, "", "/")
})

describe("OPE-229: atalho de configurações do agente estando já em /integracoes/ia", () => {
    it("com rascunho não salvo, pede \"Descartar alterações?\" e mantém a aba e a URL até confirmar; cancelar preserva o rascunho", async () => {
        renderApp()
        fireEvent.change(screen.getByRole("textbox", { name: "Instruções agente-opex" }), { target: { value: "rascunho" } })

        clickSettings("Configurações do agente Maddox")
        const dialog = await screen.findByRole("alertdialog")
        expect(within(dialog).getByText("Descartar alterações?")).toBeTruthy()
        expect(search()).toBe("agente-opex")
        expect(mocks.push).not.toHaveBeenCalled()

        fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }))
        await act(async () => undefined)
        expect(screen.queryByRole("alertdialog")).toBeNull()
        expect(search()).toBe("agente-opex")
        expect((screen.getByRole("textbox", { name: "Instruções agente-opex" }) as HTMLTextAreaElement).value).toBe("rascunho")
    })

    it("confirmar o descarte troca para a aba do agente pedido", async () => {
        renderApp()
        fireEvent.change(screen.getByRole("textbox", { name: "Instruções agente-opex" }), { target: { value: "rascunho" } })

        clickSettings("Configurações do agente Maddox")
        const dialog = await screen.findByRole("alertdialog")
        fireEvent.click(within(dialog).getByRole("button", { name: "Descartar" }))
        await act(async () => undefined)
        expect(search()).toBe("agente-maddox")
        expect(screen.getByRole("tab", { name: "Maddox" }).getAttribute("aria-selected")).toBe("true")
        expect(mocks.push).not.toHaveBeenCalled()
    })

    it("sem alterações, troca de aba direto, sem diálogo", () => {
        renderApp()
        clickSettings("Configurações do agente Maddox")
        expect(screen.queryByRole("alertdialog")).toBeNull()
        expect(search()).toBe("agente-maddox")
        expect(screen.getByRole("tab", { name: "Maddox" }).getAttribute("aria-selected")).toBe("true")
        expect(mocks.push).not.toHaveBeenCalled()
    })

    it("com basePath (app publicado em /opex), o rascunho também pede confirmação; cancelar preserva aba, URL e rascunho", async () => {
        mocks.basePath = "/opex"
        window.history.replaceState(null, "", "/opex/integracoes/ia?aba=agente-opex")
        renderApp()
        fireEvent.change(screen.getByRole("textbox", { name: "Instruções agente-opex" }), { target: { value: "rascunho" } })

        clickSettings("Configurações do agente Maddox")
        const dialog = await screen.findByRole("alertdialog")
        expect(within(dialog).getByText("Descartar alterações?")).toBeTruthy()
        expect(mocks.push).not.toHaveBeenCalled()

        fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }))
        await act(async () => undefined)
        expect(screen.queryByRole("alertdialog")).toBeNull()
        expect(window.location.pathname).toBe("/opex/integracoes/ia")
        expect(search()).toBe("agente-opex")
        expect(screen.getByRole("tab", { name: "Opex" }).getAttribute("aria-selected")).toBe("true")
        expect((screen.getByRole("textbox", { name: "Instruções agente-opex" }) as HTMLTextAreaElement).value).toBe("rascunho")
    })

    it("com basePath, em outra página, navega pelo router com o caminho lógico", () => {
        mocks.basePath = "/opex"
        window.history.replaceState(null, "", "/opex/agente-opex")
        render(
            <nav aria-label="Menu principal">
                <ul>
                    <SidebarNavGroup group={AGENTS} activeHref="/agente-opex" collapsed reduceMotion />
                </ul>
            </nav>,
        )
        clickSettings("Configurações do agente Maddox")
        expect(mocks.push).toHaveBeenCalledWith("/integracoes/ia?aba=agente-maddox")
    })

    it("em outra página, navega pelo router para a aba do agente", () => {
        window.history.replaceState(null, "", "/agente-opex")
        render(
            <nav aria-label="Menu principal">
                <ul>
                    <SidebarNavGroup group={AGENTS} activeHref="/agente-opex" collapsed reduceMotion />
                </ul>
            </nav>,
        )
        clickSettings("Configurações do agente Maddox")
        expect(mocks.push).toHaveBeenCalledWith("/integracoes/ia?aba=agente-maddox")
    })
})
