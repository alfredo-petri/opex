/** @vitest-environment happy-dom */
import '../../helpers/integrations-render'


import React from "react"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { IntegrationListItemDto } from "@nandobfer/integracoes/modules/core/dto"
import { framerMotionMock } from "../../helpers/framer-motion"

const mocks = vi.hoisted(() => ({ useIntegrations: vi.fn(), testDialog: vi.fn(), debugDialog: vi.fn() }))

vi.mock("@nandobfer/integracoes/modules/react/hooks/useIntegrationStatusLive", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...((await (() => ({ useIntegrationStatusLive: vi.fn() }))(importOriginal)) as Record<string, unknown>), }))
vi.mock("next/link", () => ({ default: ({ children, ...props }: { children: React.ReactNode }) => <a {...props}>{children}</a> }))
vi.mock("@nandobfer/integracoes/modules/react/hooks/useIntegrations", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...((await (() => ({ useIntegrations: mocks.useIntegrations }))(importOriginal)) as Record<string, unknown>), }))
vi.mock("@nandobfer/integracoes/modules/react/central/IntegrationTestDialog", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...((await (() => ({
    IntegrationTestDialog: (props: { integrationId: string | null }) => {
        mocks.testDialog(props.integrationId)
        return null
    },
}))(importOriginal)) as Record<string, unknown>), }))
vi.mock("@nandobfer/integracoes/modules/react/central/IntegrationDebugDialog", async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), ...((await (() => ({
    IntegrationDebugDialog: (props: { integrationId: string | null }) => {
        mocks.debugDialog(props.integrationId)
        return null
    },
}))(importOriginal)) as Record<string, unknown>), }))
vi.mock("framer-motion", () => framerMotionMock())

import { IntegrationList } from "@nandobfer/integracoes/modules/react/central/IntegrationList"

const item = (overrides: Partial<IntegrationListItemDto>): IntegrationListItemDto => ({
    id: "pusher",
    name: "Pusher",
    description: "Eventos em tempo real para as telas do app",
    source: "library",
    health: { status: "ok" },
    configured: true,
    ...overrides,
})

beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState(null, "", "/integracoes")
})

describe("IntegrationList", () => {
    it("mostra nome, descrição e a origem do adaptador (Biblioteca ou Próprio)", () => {
        mocks.useIntegrations.mockReturnValue({
            data: [item({}), item({ id: "engramind", name: "Engramind", description: "Memórias", source: "app" })],
            isLoading: false,
        })
        render(<IntegrationList />)
        const row = screen.getByText("Pusher").closest("li")!
        expect(within(row).getByText("Eventos em tempo real para as telas do app")).toBeTruthy()
        expect(within(row).getByText("Biblioteca")).toBeTruthy()
        expect(within(screen.getByText("Engramind").closest("li")!).getByText("Próprio")).toBeTruthy()
        expect(screen.queryByText("Interno")).toBeNull()
        expect(screen.queryByText("Externo")).toBeNull()
    })

    it("Debug está sempre disponível (o debug é sempre ativo)", () => {
        mocks.useIntegrations.mockReturnValue({ data: [item({})], isLoading: false })
        render(<IntegrationList />)
        const debug = screen.getByRole("button", { name: "Debug" })
        expect(debug.hasAttribute("disabled")).toBe(false)
    })

    it("o card inteiro é um link para a página da integração; testar e debug abrem os modais", () => {
        mocks.useIntegrations.mockReturnValue({ data: [item({})], isLoading: false })
        render(<IntegrationList />)

        expect(screen.getByText("Pusher").closest("a")!.getAttribute("href")).toBe("/integracoes/pusher")

        fireEvent.click(screen.getByRole("button", { name: "Testar conexão" }))
        expect(mocks.testDialog).toHaveBeenLastCalledWith("pusher")

        fireEvent.click(screen.getByRole("button", { name: "Debug" }))
        expect(mocks.debugDialog).toHaveBeenLastCalledWith("pusher")
    })

    it("OPE-230: provedores de IA (integrações-filhas) ficam fora da lista; Provedores de IA e Agentes aparecem, sem Inteligência Artificial", () => {
        mocks.useIntegrations.mockReturnValue({
            data: [
                item({ id: "ai_providers", name: "Provedores de IA" }),
                item({ id: "ai", name: "Agentes" }),
                item({ id: "ai_opencode", name: "OpenCode", parent: "ai_providers" }),
                item({ id: "ai_gemini", name: "Gemini", parent: "ai_providers" }),
            ],
            isLoading: false,
        })
        render(<IntegrationList />)
        expect(screen.queryByText("OpenCode")).toBeNull()
        expect(screen.queryByText("Gemini")).toBeNull()
        expect(screen.queryByText("Inteligência Artificial")).toBeNull()
        expect(screen.getByText("Provedores de IA").closest("a")!.getAttribute("href")).toBe("/integracoes/provedores-ia")
        expect(screen.getByText("Agentes").closest("a")!.getAttribute("href")).toBe("/integracoes/ia")
    })

    it("Google Drive aparece como Em desenvolvimento (fonte de tarefas do Google Sheets), sem ações nem link", () => {
        mocks.useIntegrations.mockReturnValue({ data: [], isLoading: false })
        render(<IntegrationList />)
        const row = screen.getByText("Google Drive").closest("li")!
        expect(within(row).getByText("Em desenvolvimento")).toBeTruthy()
        expect(within(row).getByText("Fonte de tarefas a partir de planilhas do Google Sheets")).toBeTruthy()
        expect(within(row).queryAllByRole("button")).toHaveLength(0)
        expect(within(row).queryByRole("link")).toBeNull()
        expect(screen.queryByText("Archflow")).toBeNull()
    })

    it("erro ao carregar mostra mensagem em pt-BR", () => {
        mocks.useIntegrations.mockReturnValue({ data: undefined, isLoading: false, isError: true })
        render(<IntegrationList />)
        expect(screen.getByText("Não foi possível carregar as integrações.")).toBeTruthy()
    })
})

// Filtros da lista (lib ≥ 0.7.2): vêm prontos da biblioteca, com o estado na URL.
describe("IntegrationList — filtros da biblioteca", () => {
    const list = [
        item({}),
        item({ id: "engramind", name: "Engramind", description: "Memórias", source: "app" }),
        item({ id: "ai_providers", name: "Provedores de IA", description: "Gemini, Anthropic, OpenAI e outros" }),
    ]

    it("mostra o cartão Filtros na lista principal", () => {
        mocks.useIntegrations.mockReturnValue({ data: list, isLoading: false })
        render(<IntegrationList />)
        expect(screen.getByText("Filtros")).toBeTruthy()
        expect(screen.getByText("Pusher")).toBeTruthy()
        expect(screen.getByText("Engramind")).toBeTruthy()
    })

    it("a busca da URL ignora acentos e recorta a lista", () => {
        window.history.replaceState(null, "", "/integracoes?busca=provedores")
        mocks.useIntegrations.mockReturnValue({ data: list, isLoading: false })
        render(<IntegrationList />)
        expect(screen.getByText("Provedores de IA")).toBeTruthy()
        expect(screen.queryByText("Pusher")).toBeNull()
        expect(screen.queryByText("Engramind")).toBeNull()
    })

    it("a origem da URL filtra Biblioteca ou Próprio", () => {
        window.history.replaceState(null, "", "/integracoes?origem=app")
        mocks.useIntegrations.mockReturnValue({ data: list, isLoading: false })
        render(<IntegrationList />)
        expect(screen.getByText("Engramind")).toBeTruthy()
        expect(screen.queryByText("Pusher")).toBeNull()
    })

    it("sem resultado mostra o estado vazio e Limpar filtros volta a lista inteira", () => {
        window.history.replaceState(null, "", "/integracoes?busca=zzzzqqqq")
        mocks.useIntegrations.mockReturnValue({ data: list, isLoading: false })
        render(<IntegrationList />)
        expect(screen.getByText("Nenhuma integração encontrada com esses filtros")).toBeTruthy()
        expect(screen.queryByText("Pusher")).toBeNull()
        const clear = screen.getAllByRole("button", { name: "Limpar filtros" })
        fireEvent.click(clear[clear.length - 1]!)
        expect(screen.getByText("Pusher")).toBeTruthy()
        expect(window.location.search).toBe("")
    })

    it("a lista das filhas (parentId) não tem filtros", () => {
        window.history.replaceState(null, "", "/integracoes/provedores-ia?busca=zzzzqqqq")
        mocks.useIntegrations.mockReturnValue({
            data: [item({ id: "ai_providers", name: "Provedores de IA" }), item({ id: "ai_gemini", name: "Gemini", parent: "ai_providers" })],
            isLoading: false,
        })
        render(<IntegrationList parentId="ai_providers" />)
        expect(screen.queryByText("Filtros")).toBeNull()
        expect(screen.getByText("Gemini")).toBeTruthy()
    })
})
