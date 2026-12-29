/** @vitest-environment happy-dom */
import React from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { TestPublicationDto } from "@/features/epics/telemetry/types"
import type { PreviewDto, TestDataDto, TestOriginDto } from "@/features/prognostic-agent/types"

/** Nova análise sobre uma publicação de teste (OPE-293): escolha da publicação, dados recebidos e o pedido enviado. */

const mocks = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), replace: vi.fn() }))

vi.mock("framer-motion", async () => (await import("../../helpers/framer-motion")).framerMotionMock())
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: mocks.replace }), usePathname: () => "/agente-prognostico" }))
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get: mocks.get, post: mocks.post, put: vi.fn() } }))
vi.mock("@/lib/pusher/client", () => ({ isPusherClientAvailable: () => false, acquireChannel: () => ({ bind: vi.fn(), unbind: vi.fn() }), releaseChannel: vi.fn() }))
vi.mock("@/components/list/VirtualStack", () => ({ VirtualStack: ({ count, renderItem }: { count: number; renderItem: (index: number) => React.ReactNode }) => <>{Array.from({ length: count }, (_, index) => <div key={index}>{renderItem(index)}</div>)}</> }))
vi.mock("@/components/ui/search-picker", () => ({
    SearchPicker: ({ items, onPick, onSearchChange, renderItem, listLabel, trigger, footer }: { onSearchChange?: (value: string) => void; footer?: React.ReactNode; items: { id: string }[]; onPick: (item: { id: string }) => void; renderItem: (item: { id: string }) => React.ReactNode; listLabel: string; trigger: React.ReactNode }) => (
        <div role="group" aria-label={listLabel}>
            {trigger}
            <input aria-label={`Buscar em ${listLabel}`} onChange={(event) => onSearchChange?.(event.target.value)} />
            {footer}
            {items.map((item) => (
                <button key={item.id} type="button" data-testid={`escolher-${item.id}`} onClick={() => onPick(item)}>
                    {renderItem(item)}
                </button>
            ))}
        </div>
    ),
}))
vi.mock("@/features/epics/hooks/useEpicGraph", () => ({ useEpicGallery: () => ({ data: { items: [{ id: "a".repeat(23) + "9", code: "OPE-9", title: "Épico", color: "#fff" }] }, isLoading: false, isError: false }) }))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/features/ai/hooks/useAi", () => ({ useAiProviderStatuses: () => ({ providers: [] }) }))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/features/ai/components/shared/ProviderModelCard", () => ({ ProviderModelCard: () => <div /> }))

import { NewRunDialog } from "@/features/prognostic-agent/components/new-run/NewRunDialog"
import { delivery, EPIC, settings } from "../../helpers/prognostic"

const RUN = "b".repeat(24)
const PUBLICATION = "c".repeat(24)
const window_ = { from: "2026-12-29T18:00:00.000Z", to: "2026-12-29T18:10:00.000Z", previousFrom: "2026-12-29T18:00:00.000Z" }
const origin: TestOriginDto = { kind: "test", publicationId: PUBLICATION, projectId: "p1", projectName: "Dndicas", repo: "o/app", sha: "abc1234".padEnd(40, "0"), branch: "epic/x", activatedAt: window_.from, endedAt: window_.to }
const publication: TestPublicationDto = { id: PUBLICATION, projectId: "p1", projectName: "Dndicas", repo: "o/app", sha: origin.sha, branch: "epic/x", activatedAt: window_.from, endedAt: window_.to, lastReceivedAt: window_.to, live: false, batches: 2, deliveries: [] }
const testData = (change: Partial<TestDataDto> = {}): TestDataDto => ({
    period: window_,
    batches: 2,
    coverage: { ratio: 1, holes: [] },
    losses: { missingBatches: 0, discarded: { invalid: 0, limit: 0, expired: 0, transport: 0 }, sampling: 1 } as TestDataDto["losses"],
    operations: [{ id: "luz", label: "Luz e sombras", parent: null, count: 120, gap: null }],
    gaps: ['Motor: só há medições de "rust", sem outro lado para comparar.'],
    ready: true,
    ...change,
})
const preview = (change: Partial<PreviewDto> = {}): PreviewDto => ({
    epic: { id: EPIC, code: "OPE-9", title: "Épico", color: "#fff", icon: "layers", status: "active" } as unknown as PreviewDto["epic"],
    origin: null,
    testData: null,
    window: window_,
    deliveries: [delivery()],
    dependents: {},
    links: [],
    settings: { source: "agent", settings: settings() },
    activeRun: null,
    blocked: null,
    ...change,
})
const consumption = { origin: "Chave da API: Gemini", quota: { state: "unknown", message: "", windows: [] }, pricing: { known: false, message: "" } }

let publications: TestPublicationDto[]
/** Guardadas, mas fora da primeira página. */
let older: TestPublicationDto[]
let data: TestDataDto
const reply = (value: unknown) => ({ data: { success: true, data: value } })
const sent = (path: string) => mocks.post.mock.calls.filter(([url]) => url === `/prognostic-agent${path}`).map(([, body]) => body)
const next = () => fireEvent.click(screen.getByRole("button", { name: "Continuar" }))
const refused = (name: string | RegExp) => {
    const button = screen.getByRole("button", { name }) as HTMLButtonElement
    return button.disabled || button.getAttribute("aria-disabled") === "true"
}
const openTest = async () => {
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <NewRunDialog open epicId={EPIC} onClose={vi.fn()} />
        </QueryClientProvider>,
    )
    await screen.findByRole("checkbox", { name: /OPE-1/ })
    fireEvent.click(screen.getByText("Ambiente de teste"))
}

beforeEach(() => {
    vi.clearAllMocks()
    publications = [publication]
    older = []
    data = testData()
    mocks.get.mockImplementation(async (path: string, options?: { params?: { q?: string; after?: string } }) => {
        const { q, after } = options?.params ?? {}
        if (after) return reply({ publications: older, next: null })
        return reply(path === `/epics/${EPIC}/test-publications` ? { publications: q ? [...publications, ...older].filter(({ sha }) => sha.startsWith(q)) : publications, next: !q && older.length > 0 ? "pagina-2" : null } : [])
    })
    mocks.post.mockImplementation(async (path: string, body: { publicationId?: string }) => {
        if (path.endsWith("/preview")) return reply(body.publicationId ? preview({ origin, testData: data }) : preview())
        if (path.endsWith("/check")) return reply({ ok: true, reason: null, providerLabel: "Gemini", modelLabel: "Gemini Pro", consumption, limits: settings().limits })
        return reply({ id: RUN })
    })
})
afterEach(cleanup)

describe("nova análise do ambiente de teste", () => {
    it("escolhe a publicação encerrada, mostra os dados e envia a origem no pedido", async () => {
        await openTest()
        expect(refused("Continuar")).toBe(true)
        expect(screen.queryByRole("checkbox", { name: /OPE-1/ })).toBeNull()
        const option = await screen.findByTestId(`escolher-${PUBLICATION}`)
        expect(option.textContent).toContain("Dndicas · abc1234")
        fireEvent.click(option)
        await screen.findByText(/Entregas nesta versão/)
        next()
        expect(screen.getByText("Toda a publicação")).toBeTruthy()
        expect(screen.queryByText("Comparado com")).toBeNull()
        next()
        expect(await screen.findByText("Luz e sombras")).toBeTruthy()
        expect(screen.getByText(/só há medições de "rust"/)).toBeTruthy()
        next()
        await waitFor(() => expect(refused(/Iniciar análise/)).toBe(false))
        fireEvent.click(screen.getByRole("button", { name: /Iniciar análise/ }))
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith(`/agente-prognostico/analises/${RUN}`))
        expect(sent("/runs")).toEqual([{ key: expect.any(String), epicId: EPIC, publicationId: PUBLICATION, taskIds: [], period: "all" }])
    })

    it("acha pela busca uma publicação que não veio na primeira lista e a mantém escolhida", async () => {
        const OLD = "d".repeat(24)
        older = [{ ...publication, id: OLD, sha: "9876fed".padEnd(40, "0") }]
        await openTest()
        await screen.findByTestId(`escolher-${PUBLICATION}`)
        const search = screen.getByLabelText("Buscar em Publicações")
        fireEvent.change(search, { target: { value: "9876fed" } })
        fireEvent.click(await screen.findByTestId(`escolher-${OLD}`))
        fireEvent.change(search, { target: { value: "" } })
        await waitFor(() => expect(screen.queryByTestId(`escolher-${OLD}`)).toBeNull())
        expect(document.getElementById("new-run-publication")?.textContent).toContain("9876fed")
        await waitFor(() => expect(sent("/preview").at(-1)).toMatchObject({ publicationId: OLD }))
    })

    it("carrega as mais antigas, mesmo quando a busca não separa uma da outra", async () => {
        const OLD = "d".repeat(24)
        // Republicação do mesmo commit: tudo que se busca é igual.
        older = [{ ...publication, id: OLD }]
        await openTest()
        await screen.findByTestId(`escolher-${PUBLICATION}`)
        fireEvent.click(screen.getByRole("button", { name: "Mostrar mais antigas" }))
        fireEvent.click(await screen.findByTestId(`escolher-${OLD}`))
        expect(screen.getByTestId(`escolher-${PUBLICATION}`)).toBeTruthy()
        expect(screen.queryByRole("button", { name: "Mostrar mais antigas" })).toBeNull()
        await waitFor(() => expect(sent("/preview").at(-1)).toMatchObject({ publicationId: OLD }))
    })

    it("avisa antes do gasto quando a análise terminaria sem evidência", async () => {
        data = testData({ ready: false, operations: [{ id: "luz", label: "Luz e sombras", parent: null, count: 3, gap: "Poucas medições: são necessárias 30." }] })
        await openTest()
        fireEvent.click(await screen.findByTestId(`escolher-${PUBLICATION}`))
        await screen.findByText(/Entregas nesta versão/)
        next()
        next()
        expect(await screen.findByText(/Nenhuma operação tem medições suficientes/)).toBeTruthy()
    })

    it("sem publicação com telemetria, explica como ligar; voltar à produção traz as entregas", async () => {
        publications = []
        await openTest()
        expect(await screen.findByText(/ainda não tem publicação com telemetria/)).toBeTruthy()
        fireEvent.click(screen.getByText("Produção"))
        expect(await screen.findByRole("checkbox", { name: /OPE-1/ })).toBeTruthy()
    })
})
