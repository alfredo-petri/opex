/** @vitest-environment happy-dom */
import React from "react"
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { DetailDataDto, EngineStatusDto, HealthDto, PreviewDto, RunDetailDto } from "@/features/prognostic-agent/types"

/** Dados detalhados de produção nas telas do Prognóstico (OPE-294): etapa Dados, resumo congelado e o link da medição. */

const mocks = vi.hoisted(() => ({
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
    handlers: new Map<string, (event: unknown) => void>(),
}))

vi.mock("framer-motion", async () => (await import("../../helpers/framer-motion")).framerMotionMock())
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }), usePathname: () => window.location.pathname }))
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock("@/lib/api", async (original) => ({ ...(await original<typeof import("@/lib/api")>()), api: { get: mocks.get, post: mocks.post, put: mocks.put } }))
vi.mock("@/lib/pusher/client", () => ({
    isPusherClientAvailable: () => true,
    acquireChannel: () => ({ bind: (event: string, handler: (event: unknown) => void) => void mocks.handlers.set(event, handler), unbind: (event: string) => void mocks.handlers.delete(event) }),
    releaseChannel: () => undefined,
}))
vi.mock("@/components/list/VirtualStack", () => ({ VirtualStack: ({ count, renderItem }: { count: number; renderItem: (index: number) => React.ReactNode }) => <>{Array.from({ length: count }, (_, index) => <div key={index}>{renderItem(index)}</div>)}</> }))
vi.mock("@/features/epics/hooks/useEpicGraph", () => ({ useEpicGallery: () => ({ data: { items: [{ id: "a".repeat(23) + "9", code: "OPE-9", title: "Épico", color: "#fff" }] }, isLoading: false, isError: false }) }))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/features/ai/hooks/useAi", () => ({ useAiProviderStatuses: () => ({ providers: [] }) }))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/features/ai/components/shared/ProviderModelCard", () => ({ ProviderModelCard: ({ idPrefix }: { idPrefix: string }) => <div data-testid={idPrefix} /> }))

import { OBSERVABILITY_UPDATED_EVENT } from "@/features/observability/constants"
import { NewRunDialog } from "@/features/prognostic-agent/components/new-run/NewRunDialog"
import { FactItem } from "@/features/prognostic-agent/components/run/FactItem"
import { RunPage } from "@/features/prognostic-agent/components/run/RunPage"
import { usePrognosticRealtime } from "@/features/prognostic-agent/hooks/usePrognostic"
import { lightDuration, releaseDetail } from "../../helpers/production-detail"
import { check, delivery, EPIC, fact, finding, link, report, settings, T1, T2 } from "../../helpers/prognostic"

const RUN = "b".repeat(24)
const epic = { id: EPIC, code: "OPE-9", title: "Épico", color: "#fff", icon: "layers", status: "active" } as unknown as PreviewDto["epic"]
const consumption = { origin: "Chave da API: Gemini", quota: { state: "unknown" as const, message: "Não há como medir a cota.", windows: [] }, pricing: { known: false, message: "Preço desconhecido" } }

const preview = (change: Partial<PreviewDto> = {}): PreviewDto => ({
    epic,
    window: { from: "2026-12-17T12:00:00.000Z", to: "2026-12-24T12:00:00.000Z", previousFrom: "2026-12-10T12:00:00.000Z" },
    deliveries: [delivery(), delivery({ taskId: T2, code: "OPE-2", title: "Filtros" }), delivery({ taskId: "c".repeat(24), code: "OPE-3", title: "Rascunho", selectable: false, publishedAt: null, reason: "Ainda não foi publicada." })],
    dependents: { [T1]: [T2] },
    links: [link({ state: "hypothesis" })],
    settings: { source: "agent", settings: settings() },
    activeRun: null,
    blocked: null,
    ...change,
})
const engine = (change: Partial<EngineStatusDto> = {}): EngineStatusDto => ({ ok: true, reason: null, providerLabel: "Gemini", modelLabel: "Gemini Pro", consumption, limits: settings().limits, ...change })

const run = (change: Partial<RunDetailDto> = {}): RunDetailDto => ({
    id: RUN,
    epic,
    status: "completed",
    stage: "validating",
    message: null,
    engine: "opex",
    model: "gemini-pro",
    window: { from: "2026-12-17T12:00:00.000Z", to: "2026-12-24T12:00:00.000Z" },
    previousFrom: "2026-12-10T12:00:00.000Z",
    deliveries: 1,
    findings: 1,
    proposals: 1,
    usage: { inputTokens: 100, outputTokens: 20, cachedTokens: 0, reasoningTokens: 0, totalTokens: 120, steps: 3 },
    cost: { tableUsd: null, effectiveUsd: null, estimatedUsd: null, note: "Sem preço conhecido." },
    author: "Dono",
    createdAt: "2026-12-24T12:00:00.000Z",
    startedAt: "2026-12-24T12:00:00.000Z",
    finishedAt: "2026-12-24T12:02:00.000Z",
    retryOf: null,
    trigger: "manual",
    comparisons: [],
    appVersion: "1.2.3 (abc)",
    scope: { whole: false, deliveries: [delivery()], excluded: [] },
    config: { source: "epic", settings: settings(), provider: "gemini", providerLabel: "Gemini", model: "gemini-pro", modelLabel: "Gemini Pro", variant: null },
    consumption,
    stages: (["collecting", "analyzing", "validating"] as const).map((id) => ({ id, startedAt: "2026-12-24T12:00:00.000Z", finishedAt: "2026-12-24T12:01:00.000Z", outcome: "ok" as const })),
    steps: [{ at: "2026-12-24T12:00:00.000Z", stage: "analyzing", kind: "model", label: "Passo 1 do agente" }],
    checks: [check()],
    report: report([finding({ hypotheses: ["Consulta lenta no banco."], counterEvidence: [{ text: "O uso não caiu.", facts: ["F1"] }] })]),
    facts: [fact()],
    proposalsList: [{ id: "p1", runId: RUN, epicId: EPIC, taskId: T1, code: "OPE-1", title: "Corrigir a falha", type: "fix", findings: ["A1"], impact: "Menos falhas", risk: "Baixo", effort: "small", expectedResult: "Sem falhas", reassessment: "Repetir em 7 dias", status: "open", createdAt: "2026-12-24T12:02:00.000Z", seenIn: [], brief: null, version: "v1", edited: null, decision: null, operationKey: null, task: null }],
    health: [{ taskId: T1, state: "problem", reason: "Erros ao abrir a lista" }],
    failedStage: null,
    retriedBy: null,
    canCancel: false,
    canRetry: false,
    expiredFacts: {},
    ...change,
})
const health: HealthDto = { taskId: T1, code: "OPE-1", title: "Lista de tarefas", state: "stable", reason: "Sem piora.", result: { state: "stable", reason: "Sem piora.", runId: RUN, at: "2026-12-20T12:00:00.000Z", windowTo: "2026-12-20T12:00:00.000Z", expired: false }, lastAttempt: { runId: "d".repeat(24), status: "failed", at: "2026-12-23T12:00:00.000Z" } }

const reply = (data: unknown) => ({ data: { success: true, data } })
const routes = { get: {} as Record<string, unknown>, post: {} as Record<string, unknown> }
const mount = (node: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>)
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement
const refused = (button: HTMLButtonElement) => button.disabled || button.getAttribute("aria-disabled") === "true"

beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    window.history.replaceState(null, "", "/agente-prognostico")
    routes.get = { [`/runs/${RUN}`]: run(), [`/epics/${EPIC}/health`]: [health] }
    routes.post = { "/preview": preview(), "/preview/data": { projects: [], ready: false }, "/check": engine(), "/runs": { id: RUN } }
    const serve = (method: "get" | "post") => async (path: string) => {
        const data = routes[method][path.replace("/prognostic-agent", "")]
        if (data instanceof Error) throw data
        return reply(data)
    }
    mocks.get.mockImplementation(serve("get"))
    mocks.post.mockImplementation(serve("post"))
})
afterEach(cleanup)

const { reading: _reading, ...release } = releaseDetail(lightDuration("classic", 30), lightDuration("rust", 210))
const detailData: DetailDataDto = {
    projects: [
        { id: "dndicas", name: "Dndicas", state: "data", releases: [release], omitted: 0, warning: "Deploys conferidos até 29/12 às 15:00.", excluded: [], reception: { status: "receiving", hint: "", reason: null, lastReceivedAt: "2026-12-29T18:00:00.000Z", checkedAt: "2026-12-29T18:01:00.000Z" } },
        { id: "site", name: "Site", state: "off", releases: [], omitted: 0, warning: null, excluded: [], reception: null },
    ],
    ready: true,
}

describe("etapa Dados", () => {
    const Dialog = () => {
        usePrognosticRealtime()
        return <NewRunDialog open epicId={EPIC} onClose={vi.fn()} />
    }
    const openData = async () => {
        mount(<Dialog />)
        await screen.findByRole("checkbox", { name: /OPE-1/ })
        for (let step = 0; step < 3; step++) fireEvent.click(button("Continuar"))
    }
    const calls = (path: string) => mocks.post.mock.calls.filter(([url]) => url === `/prognostic-agent${path}`)

    it("mostra projeto, versão, período e operações antes de conferir o motor", async () => {
        routes.post["/preview/data"] = detailData
        await openData()
        fireEvent.click(await screen.findByRole("button", { name: /Versão c1bb1fa.*240 medições.*100%/ }))
        expect(screen.getByRole("group", { name: "Operações medidas" }).textContent).toContain("Luz e sombras")
        expect(screen.getByText("Deploys conferidos até 29/12 às 15:00.")).toBeTruthy()
        expect(screen.getByRole("region", { name: "Dados detalhados de Site" }).textContent).toContain("não envia telemetria detalhada")
        expect(calls("/preview/data")).toEqual([[expect.any(String), { epicId: EPIC, taskIds: [], period: expect.any(String) }]])
        expect([calls("/check"), calls("/runs")]).toEqual([[], []])
    })

    it("sem dados no período, mostra a recusa, o último recebimento e o que fazer", async () => {
        routes.post["/preview/data"] = {
            ready: false,
            projects: [{ id: "dndicas", name: "Dndicas", state: "empty", releases: [], omitted: 0, warning: null, excluded: ["Versão aaaaaaa: 2 lotes ficaram de fora."], reception: { status: "refused", hint: "Corrija o envio.", reason: "Última recusa: Lote fora do contrato em measurements.0.", lastReceivedAt: "2026-12-29T18:00:00.000Z", checkedAt: "2026-12-29T18:01:00.000Z" } }],
        } satisfies DetailDataDto
        await openData()
        const text = (await screen.findByRole("region", { name: "Dados detalhados de Dndicas" })).textContent
        for (const part of ["Nenhum lote que possa ser usado no período escolhido", "Lotes recusados", "último recebimento em", "Lote fora do contrato em measurements.0", "Corrija o envio.", "2 lotes ficaram de fora"]) expect(text).toContain(part)
        expect(refused(button("Continuar"))).toBe(false)
    })

    it("falha mostra o motivo, tenta de novo e não impede de seguir", async () => {
        routes.post["/preview/data"] = new Error("caiu")
        await openData()
        await screen.findByText("Não foi possível carregar os dados detalhados")
        expect(refused(button("Continuar"))).toBe(false)
        routes.post["/preview/data"] = detailData
        fireEvent.click(button("Tentar novamente"))
        expect(await screen.findByText("Dndicas")).toBeTruthy()
    })

    it("sem dados suficientes avisa e segue até o motor", async () => {
        await openData()
        expect(await screen.findByText(/A análise segue com as outras fontes/)).toBeTruthy()
        fireEvent.click(button("Continuar"))
        expect(await screen.findByText("Chave da API: Gemini")).toBeTruthy()
    })

    it("lote novo relê os dados da etapa", async () => {
        await openData()
        await screen.findByText(/A análise segue com as outras fontes/)
        routes.post["/preview/data"] = detailData
        act(() => mocks.handlers.get(OBSERVABILITY_UPDATED_EVENT)?.({ project: "dndicas", part: "telemetry" }))
        expect(await screen.findByText("Dndicas")).toBeTruthy()
    })
})

describe("página da análise", () => {
    const openRun = (tab: string) => {
        window.history.replaceState(null, "", `/agente-prognostico/analises/${RUN}?aba=${tab}`)
        mount(<RunPage id={RUN} />)
    }

    it("mostra o resumo guardado sem consultar os dados de agora", async () => {
        routes.get[`/runs/${RUN}`] = run({ detailData })
        openRun("geral")
        fireEvent.click(await screen.findByRole("button", { name: /Versão c1bb1fa/ }))
        expect(screen.getByRole("list", { name: "Comparações da versão" }).textContent).toMatch(/Clássico.*30.*Rust.*210/)
        expect(mocks.post).not.toHaveBeenCalled()
    })

    it("análise antiga, sem os dados detalhados, continua abrindo", async () => {
        openRun("geral")
        expect(await screen.findByText("Escopo e dados encontrados")).toBeTruthy()
        expect(screen.queryByText("Dados detalhados de produção")).toBeNull()
    })
})

it("a medição detalhada abre a versão dela na aba Telemetria", () => {
    mount(<FactItem fact={fact({ projectId: "dndicas", label: "Luz: tempo médio", detail: { releaseId: "v1", releaseLabel: "c1bb1fa", metric: "duration", dimensions: [] } })} />)
    const target = new URL(screen.getByRole("link", { name: "Luz: tempo médio" }).getAttribute("href")!, "http://opex.test")
    expect([target.pathname, target.searchParams.get("aba"), target.searchParams.get("versao"), target.searchParams.get("detalhe")]).toEqual(["/observabilidade/dndicas", "telemetria", "v1", null])
    expect(screen.getByText(/versão c1bb1fa/)).toBeTruthy()
})
