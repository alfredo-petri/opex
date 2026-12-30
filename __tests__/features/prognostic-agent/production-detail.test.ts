import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { EngineInput, EngineSession } from "@/features/prognostic-agent/server/engines/types"

/**
 * Do lote recebido ao relatório (OPE-294): os lotes entram pela rota real, a análise lê cada versão e o agente usa
 * `read_operation_details` pelos dois caminhos (motor Opex e MCP do host). Só o modelo de IA e o GitHub são simulados.
 */

const mocks = vi.hoisted(() => ({ audit: vi.fn(async (_entry: Record<string, unknown>) => undefined), read: vi.fn(), openOpex: vi.fn(), pending: [] as Promise<unknown>[], scope: { deliveries: [] as unknown[] } }))
const host = vi.hoisted(() => ({ servers: [] as { server: string; config: { url: string; headers: Record<string, string> } }[], session: null as unknown, instructions: [] as string[], turn: null as null | (() => Promise<string>) }))

vi.mock("@/lib/logger", () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
    return { logger: log, loggerFor: () => log, logApiError: vi.fn(), logApiOccurrence: vi.fn() }
})
vi.mock("@/lib/db", () => ({ dbConnect: vi.fn(async () => undefined), recordAudit: mocks.audit, AcaoAuditoria: { CRIAR: "CRIAR", ATUALIZAR: "ATUALIZAR", EXCLUIR: "EXCLUIR", EXECUTAR: "EXECUTAR", ABORTAR: "ABORTAR" } }))
vi.mock("@/lib/audit/record", () => ({ recordAudit: mocks.audit }))
vi.mock("@/lib/pusher/channels", () => ({ publishAppEvent: async () => undefined }))
vi.mock("@/lib/after-response", () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task()) }))
vi.mock("@/lib/db/models/Prognostic", async () => (await import("../../helpers/prognostic")).prognosticModels())
vi.mock("@/lib/db/models/ProductionTelemetry", async () => (await import("../../helpers/production-telemetry")).productionModels())
vi.mock("@/lib/db/models/Observability", async () => (await import("../../helpers/observability")).observabilityModels())
vi.mock("@/lib/db/models/DevTask", async () => ({ DevTask: (await import("../../helpers/memory-model")).memoryModel() }))
vi.mock("@/lib/db/models/Epic", async () => {
    const { memoryModel } = await import("../../helpers/memory-model")
    return { Epic: memoryModel(), TaskDependency: memoryModel(), TaskDelivery: memoryModel() }
})
vi.mock("@/features/environments/server/models", async () => {
    const { db } = await import("../../helpers/observability")
    return { Environment: db.environments, EnvironmentDeploy: db.deploys }
})
vi.mock("@/features/github/client", async () => {
    class GithubError extends Error {}
    const { github } = await import("../../helpers/observability")
    return { GithubError, githubGetWithPublicFallback: github.get }
})
vi.mock("@/features/epics/server/states", () => ({ loadNodeStates: async () => new Map() }))
vi.mock("@/features/observability/server/contract", () => ({ runObservabilityRead: mocks.read }))
vi.mock("@/features/prognostic-agent/server/scope", async (original) => ({
    ...(await original<typeof import("@/features/prognostic-agent/server/scope")>()),
    loadEpicRef: async (id: string) => ({ id, code: "OPE-9", title: "Épico", color: "#fff", icon: "layers", status: "active" }),
    epicRefs: async () => new Map(),
    loadEpicScope: async () => ({ deliveries: mocks.scope.deliveries, projects: new Map(), observed: 1 }),
    loadLinks: async () => [],
    loadDependents: async () => ({}),
}))
vi.mock("@/features/prognostic-agent/server/consumption", () => ({
    engineStatus: async () => ({ ok: true, reason: null, providerLabel: "Gemini", modelLabel: "Modelo", consumption: { origin: "Chave", quota: { state: "ok", message: "", windows: [] }, pricing: { known: true, message: "" } } }),
}))
vi.mock("@/features/prognostic-agent/server/costs", () => ({ opexRunCost: async () => ({ tableUsd: 0.2, effectiveUsd: 0.2, estimatedUsd: null, note: null }), hostRunCost: (usd: number) => ({ tableUsd: null, effectiveUsd: null, estimatedUsd: usd, note: null }) }))
vi.mock("@/features/prognostic-agent/server/engines/opex", () => ({ openOpexEngine: mocks.openOpex }))
vi.mock("@/features/ai/server/self-memory/mcp", () => ({ opexPublicBaseUrl: async () => "https://opex.exemplo" }))
vi.mock("@/features/opencode-resources/server/host", () => ({ openHost: async () => ({ home: "/home/dono/" }), runOrFail: async () => undefined }))
vi.mock("@/lib/ai/opencode-run", () => ({
    runAgentTurn: async (_client: unknown, _input: unknown, hooks: { onStep: (step: unknown) => Promise<void> }) => {
        const text = await host.turn!()
        await hooks.onStep({ costUsd: 0.01, tokens: { input: 100, output: 20, reasoning: 0 } })
        return { outcome: "succeeded", text, message: null }
    },
}))
vi.mock("@nandobfer/integracoes/modules/integrations/ia/ai/opencode-client", () => ({
    getOpencodeClient: async () => ({
        mcp: { list: async () => ({ data: host.servers.map(({ server }) => ({ name: server, status: { status: "connected" } })) }), add: async (input: (typeof host.servers)[number]) => void host.servers.push(input), remove: async () => undefined },
        session: {
            create: async (input: unknown) => {
                host.session = input
                return { id: "ses_1" }
            },
            get: async () => host.session,
            interrupt: async () => undefined,
            remove: async () => undefined,
            instructions: { entry: { put: async ({ value }: { value: string }) => void host.instructions.push(value) } },
        },
    }),
}))

import { POST as MCP } from "@/app/api/prognostic-agent/mcp/[runId]/route"
import { POST } from "@/app/api/v1/production-telemetry/batches/route"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic } from "@/lib/db/models/Epic"
import type { IPrognosticRun } from "@/lib/db/models/Prognostic"
import { issueCredential } from "@/features/production-telemetry/server/credential"
import { factPath } from "@/features/prognostic-agent/format"
import type { StartRunData } from "@/features/prognostic-agent/schemas"
import { collectDetail } from "@/features/prognostic-agent/server/detail"
import { previewDetail } from "@/features/prognostic-agent/server/plan"
import { getRun, startRun } from "@/features/prognostic-agent/server/runs"
import { saveAgentSettings } from "@/features/prognostic-agent/server/settings"
import { runPrognosticTool, toolNames } from "@/features/prognostic-agent/server/tools"
import type { MemoryModel } from "../../helpers/memory-model"
import { db, github, resetObservability } from "../../helpers/observability"
import { addRelease, batchAt, COMMIT, duration, OLD, PROJECT, resetProduction, runs, store } from "../../helpers/production-telemetry"
import { DAY, delivery, EPIC, findingInput, HOUR, prognosticDb, proposalInput, readsOf, reportText, resetPrognostic, settings } from "../../helpers/prognostic"

const NOW = Date.parse("2026-12-29T18:00:00Z")
const [OLD_LIVE, LIVE] = [NOW - 4 * DAY, NOW - 2 * DAY]
const [OLD_ID, ID] = [OLD.slice(0, 12), COMMIT.slice(0, 12)]
const owner = { id: "dono", name: "Dono" } as Parameters<typeof startRun>[1]

let clicks = 0
let token = ""
const request = (change: Partial<StartRunData> = {}): StartRunData => ({ key: `clique-detalhe-${++clicks}`, epicId: EPIC, taskIds: [], period: "7d", ...change })
const doc = (id: string) => prognosticDb.runs.docs.find(({ _id }) => _id === id) as unknown as IPrognosticRun
const settled = (id: string) => vi.waitFor(() => expect(doc(id).applied).toBe(true))

/** Um lote de cada motor na versão, recebido logo depois da janela. */
async function send(at: number, commit: string, sides: Record<string, [count: number, average: number]>) {
    const batch = batchAt(at, (copy) => Object.assign(copy, { release: { commit }, measurements: Object.entries(sides).map(([engine, [count, average]]) => duration(engine, count, { sum: count * average, min: average, max: average, buckets: [4, 8, 16, Infinity].map((limit, index, all) => (average <= limit && average > (all[index - 1] ?? 0) ? count : 0)) })) }))
    vi.setSystemTime(Date.parse(batch.window.to) + 1_000)
    const response = await POST(new Request("https://opex.exemplo/api", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(batch) }) as never, { params: Promise.resolve({}) } as never)
    await Promise.all(mocks.pending.splice(0))
    vi.setSystemTime(NOW)
    expect(await response.json()).toMatchObject({ success: true })
}

const comparison = () => prognosticDb.evidence.docs.find(({ metric, query, detail }) => metric === "average" && query === "compare" && (detail as { releaseId: string } | null)?.releaseId === ID) as unknown as { seq: number }
const goodReport = () => reportText({ findings: [findingInput({ title: "Luz mais lenta em um motor", category: "performance", delivery: null, facts: [{ id: `F${comparison().seq}`, reading: "up" }] })], proposals: [proposalInput({ title: "Reduzir o tempo de luz" })] })
const engine =
    (consult: (input: EngineInput) => Promise<void>) =>
    async (input: EngineInput): Promise<EngineSession> => ({
        ask: async (text) => {
            asked.push(text)
            await input.beginCall()
            await consult(input)
            await input.onUsage({ inputTokens: 100, outputTokens: 20, cachedTokens: 0, reasoningTokens: 0, totalTokens: 120, reportedUsd: 0 })
            await input.endCall()
            return goodReport()
        },
        close: async () => undefined,
    })
let asked: string[] = []

beforeEach(async () => {
    vi.useFakeTimers({ now: OLD_LIVE, toFake: ["Date"] })
    vi.clearAllMocks()
    vi.stubEnv("APP_URL", "https://opex.exemplo")
    asked = []
    Object.assign(host, { servers: [], session: null, instructions: [], turn: null })
    resetPrognostic()
    resetObservability()
    resetProduction(OLD_LIVE - DAY)
    addRelease(OLD, [OLD_LIVE])
    addRelease(COMMIT, [LIVE])
    token = (await issueCredential(PROJECT, 0, "dono")).variables[1]!.value
    const memory = (model: unknown) => model as MemoryModel
    for (const model of [DevTask, Epic]) memory(model).docs.length = 0
    await memory(DevTask).create({ _id: EPIC, code: "OPE-9", title: "Épico" })
    await memory(Epic).create({ taskId: EPIC, color: "#fff", icon: "layers", status: "active" })
    vi.setSystemTime(NOW)
    mocks.scope.deliveries = [delivery({ project: { id: PROJECT, name: "Dndicas" }, publishedAt: new Date(OLD_LIVE).toISOString() })]
    // O Prometheus não mediu nada: só os dados detalhados sustentam a análise.
    mocks.read.mockImplementation(readsOf([]))
    await saveAgentSettings(settings(), owner)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
})

describe("motor Opex", () => {
    it("vai dos lotes ao relatório só com os dados detalhados, sem misturar as versões", async () => {
        await send(OLD_LIVE + HOUR, OLD, { classic: [40, 5], rust: [40, 5] })
        await send(LIVE + HOUR, COMMIT, { classic: [120, 7], rust: [120, 14] })
        const answers: string[] = []
        mocks.openOpex.mockImplementation(engine(async ({ context }) => void answers.push((await runPrognosticTool("read_operation_details", { query: "compare", project: PROJECT, release: ID }, context)).text)))
        const { id } = await startRun(request(), owner)
        await settled(id)
        const run = await getRun(id)
        expect(run.message).toBeNull()
        expect(run).toMatchObject({ status: "completed", origin: null, detailData: { ready: true, projects: [{ id: PROJECT, state: "data", releases: [{ release: { id: ID }, pairs: [{ sides: [{ value: "Clássico", sample: 120 }, { value: "Rust", sample: 120 }] }] }, { release: { id: OLD_ID } }] }] } })
        const [cited] = run.report!.findings
        const fact = run.facts.find((item) => item.id === cited!.facts[0])!
        expect(fact).toMatchObject({ value: 14, denominator: 120, reference: { label: "Motor: Clássico", value: 7, denominator: 120 }, taskId: null, environment: "production", detail: { releaseId: ID } })
        expect(fact.gaps.join()).toContain("observacional")
        expect(cited!.taskId).toBeNull()
        expect(answers[0]).toContain("Luz e sombras")
        expect(asked[0]).toContain(`Versão ${ID}`)
        // O link abre a versão, não o detalhe de uma operação.
        const url = new URL(factPath(fact), "https://opex.exemplo")
        expect([url.pathname, url.searchParams.get("aba"), url.searchParams.get("versao"), url.searchParams.get("detalhe")]).toEqual([`/observabilidade/${PROJECT}`, "telemetria", ID, null])
    })

    it("com 29 medições em cada etapa termina sem usar IA", async () => {
        await send(LIVE + HOUR, COMMIT, { classic: [29, 7], rust: [29, 14] })
        const { id } = await startRun(request(), owner)
        await settled(id)
        expect(await getRun(id)).toMatchObject({ status: "no_evidence", report: null, usage: { totalTokens: 0 }, detailData: { ready: false, projects: [{ releases: [{ missing: [{ need: 30 }] }] }] } })
        expect(mocks.openOpex).not.toHaveBeenCalled()
    })

    it("a ferramenta recusa outro projeto, outra versão e outro período", async () => {
        await send(LIVE + HOUR, COMMIT, { classic: [40, 7], rust: [40, 14] })
        const refused: string[] = []
        mocks.openOpex.mockImplementation(
            engine(async ({ context }) => {
                const base = { query: "operations", project: PROJECT, release: ID }
                const old = { from: new Date(NOW - 60 * DAY).toISOString(), to: new Date(NOW - 50 * DAY).toISOString() }
                const before = { from: new Date(OLD_LIVE).toISOString(), to: new Date(OLD_LIVE + HOUR).toISOString() }
                for (const extra of [{ project: "opex" }, { release: "naoexiste" }, old, before, { environment: "preview" }]) {
                    const { text, isError } = await runPrognosticTool("read_operation_details", { ...base, ...extra }, context)
                    refused.push(isError ? text.split(":")[0]! : "aceita")
                }
            }),
        )
        const { id } = await startRun(request(), owner)
        await settled(id)
        expect(refused).toEqual(["OUT_OF_SCOPE", "OUT_OF_SCOPE", "OUT_OF_SCOPE", "OUT_OF_SCOPE", "Entrada inválida"])
    })
})

it("OpenCode no host lê a mesma ferramenta pelo MCP da análise", async () => {
    await send(LIVE + HOUR, COMMIT, { classic: [120, 7], rust: [120, 14] })
    await saveAgentSettings(settings({ engine: "opencode", limits: { ...settings().limits, maxCostUsd: null } }), owner)
    const seen = { tools: [] as string[], answer: "", refused: "" }
    host.turn = async () => {
        const { url, headers } = host.servers[0]!.config
        const rpc = async (method: string, params: unknown) => (await MCP(new Request(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }) as never, { params: Promise.resolve({ runId: url.split("/").at(-1)! }) } as never)).json()
        const call = (args: object) => rpc("tools/call", { name: "read_operation_details", arguments: { query: "compare", project: PROJECT, release: ID, ...args } })
        seen.tools = (await rpc("tools/list", {})).result.tools.map(({ name }: { name: string }) => name)
        seen.answer = JSON.stringify(await call({}))
        seen.refused = JSON.stringify(await call({ project: "opex" }))
        return goodReport()
    }
    const { id } = await startRun(request(), owner)
    await settled(id)
    const run = await getRun(id)
    expect(run.message).toBeNull()
    expect(run.status).toBe("completed")
    expect(seen.tools).toContain("read_operation_details")
    expect(seen.answer).toContain("Luz e sombras")
    expect(seen.refused).toContain("OUT_OF_SCOPE")
    expect(host.instructions[0]).toContain("read_operation_details")
})

describe("coleta", () => {
    it("um deploy ainda não lido é descoberto antes da leitura", async () => {
        await send(LIVE + HOUR, COMMIT, { rust: [40, 7] })
        await send(LIVE + 5 * HOUR, COMMIT, { rust: [40, 7] })
        // Outro commit entrou no ar entre os dois lotes, e o Opex ainda não sabia.
        runs.push({ id: 1, sha: "c".repeat(40), at: LIVE + 3 * HOUR })
        const { projects } = await previewDetail({ epicId: EPIC, taskIds: [], period: "7d" }, NOW)
        expect(projects[0]!.releases[0]).toMatchObject({ batches: 1, operations: [{ count: 40 }] })
        expect(projects[0]!.releases[0]!.gaps.join()).toContain("não comprovam esta versão no ar")
    })

    it("a falha dos dados detalhados vira aviso e não derruba a análise", async () => {
        const find = vi.spyOn(store.sources, "findById").mockImplementation(() => {
            throw new Error("mongodb://usuario:senha@host")
        })
        expect(await previewDetail({ epicId: EPIC, taskIds: [], period: "7d" }, NOW)).toEqual({ ready: false, projects: [{ id: PROJECT, name: "Dndicas", state: "failed", releases: [], omitted: 0, warning: null, excluded: [], reception: null }] })
        find.mockRestore()
    })

    it("versões sem lote que possa ser usado não ocupam o lugar das que têm", async () => {
        db.releases.docs.length = 0
        const commits = [COMMIT, ..."12345".split("").map((digit) => digit.repeat(40))]
        for (const [index, commit] of commits.entries()) addRelease(commit, [LIVE + index * 5 * HOUR])
        for (const [index, commit] of commits.entries()) await send(LIVE + (index * 5 + 2) * HOUR, commit, { rust: [40, 7] })
        // Descobertos depois: nas cinco mais novas, outra versão já estava no ar quando os lotes chegaram.
        addRelease("e".repeat(40), commits.slice(1).map((_, index) => LIVE + ((index + 1) * 5 + 1) * HOUR))
        const { ready, projects } = await previewDetail({ epicId: EPIC, taskIds: [], period: "7d" }, NOW)
        expect(ready).toBe(true)
        expect(projects[0]).toMatchObject({ state: "data", omitted: 0, releases: [{ release: { id: ID } }] })
        expect(projects[0]!.excluded).toHaveLength(5)
    })

    it("conta como omitidas só as versões com dados além do limite", async () => {
        db.releases.docs.length = 0
        const commits = "1234567".split("").map((digit) => digit.repeat(40))
        for (const [index, commit] of commits.entries()) addRelease(commit, [LIVE + index * 5 * HOUR])
        for (const [index, commit] of commits.entries()) await send(LIVE + (index * 5 + 2) * HOUR, commit, { rust: [40, 7] })
        addRelease("e".repeat(40), [LIVE + HOUR])
        const { projects } = await previewDetail({ epicId: EPIC, taskIds: [], period: "7d" }, NOW)
        expect(projects[0]).toMatchObject({ omitted: 1 })
        expect(projects[0]!.releases).toHaveLength(5)
    })

    it("versão além do limite cuja hora não dá mais para refazer não conta como omitida", async () => {
        db.releases.docs.length = 0
        // O trecho começa no meio de uma hora: um lote dela fica antes e o outro dentro. A tela arredonda o começo; a coleta não depende disso.
        const first = NOW - 7 * DAY
        addRelease(OLD, [first - DAY])
        for (const minutes of [10, 45]) await send(first + minutes * 60_000, OLD, { rust: [40, 7] })
        const commits = "12345".split("").map((digit) => digit.repeat(40))
        for (const [index, commit] of commits.entries()) addRelease(commit, [LIVE + index * 5 * HOUR])
        for (const [index, commit] of commits.entries()) await send(LIVE + (index * 5 + 2) * HOUR, commit, { rust: [40, 7] })
        const read = async () => (await collectDetail([{ id: PROJECT, name: "Dndicas" }], { from: first + HOUR / 2, to: NOW }, new Date(NOW))).data.projects[0]!
        expect(await read()).toMatchObject({ omitted: 1, excluded: [] })
        store.batches.docs.splice(0, Infinity, ...store.batches.docs.filter(({ releaseId }) => releaseId !== OLD_ID))
        const { omitted, releases, excluded } = await read()
        expect([omitted, releases.length]).toEqual([0, 5])
        expect(excluded.join()).toContain("precisava ser refeita")
    })

    it("sem dados no período, diz a situação da recepção, o último recebimento e o que fazer", async () => {
        const reception = async () => (await previewDetail({ epicId: EPIC, taskIds: [], period: "7d" }, NOW)).projects[0]
        expect(await reception()).toMatchObject({ state: "empty", reception: { status: "waiting", lastReceivedAt: null, checkedAt: new Date(NOW).toISOString() } })
        const at = new Date(NOW - 60_000)
        Object.assign(store.sources.docs[0]!, { unproven: { at, commit: "f".repeat(40) } })
        expect(await reception()).toMatchObject({ reception: { status: "unproven", reason: expect.stringContaining("fffffff"), hint: expect.stringMatching(/deploy/i) } })
        await send(LIVE + HOUR, COMMIT, { rust: [40, 7] })
        expect(await reception()).toMatchObject({ state: "data", reception: { lastReceivedAt: expect.any(String) } })
    })

    it("projeto que não envia telemetria não consulta o GitHub nem oferece a ferramenta", async () => {
        db.states.docs.length = 0
        store.sources.docs.length = 0
        const { calls } = github
        expect((await previewDetail({ epicId: EPIC, taskIds: [], period: "7d" }, NOW)).projects).toMatchObject([{ state: "off" }])
        expect(github.calls).toBe(calls)
        expect(toolNames({ readCode: false, detail: null })).not.toContain("read_operation_details")
    })
})
