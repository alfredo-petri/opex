import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { EngineInput, EngineSession } from "@/features/prognostic-agent/server/engines/types"
import type { MemoryModel } from "../../helpers/memory-model"
import valid from "../../fixtures/test-telemetry/v1/valid.json"

/**
 * Do lote recebido ao relatório (OPE-293): a credencial sai da publicação, os lotes entram pela rota real, a análise lê a
 * publicação e o agente usa a ferramenta pelos dois caminhos (motor Opex e MCP do host). Só o modelo de IA é simulado: no host, o
 * adaptador é o real, e o agente lê com a configuração de MCP que ele registrou no cliente do OpenCode.
 */

const mocks = vi.hoisted(() => ({ audit: vi.fn(async (_entry: Record<string, unknown>) => undefined), publish: vi.fn(async (..._args: unknown[]) => undefined), read: vi.fn(), openOpex: vi.fn(), pending: [] as Promise<unknown>[] }))
const host = vi.hoisted(() => ({
    servers: [] as { server: string; config: { url: string; headers: Record<string, string>; codemode: boolean } }[],
    session: null as null | { permissions: unknown[]; location: { directory: string } },
    instructions: [] as string[],
    removed: [] as string[],
    turn: null as null | (() => Promise<string>),
}))

vi.mock("@/lib/logger", () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }
    return { logger: log, loggerFor: () => log, logApiError: vi.fn(), logApiOccurrence: vi.fn() }
})
vi.mock("@/lib/db", () => ({ dbConnect: vi.fn(async () => undefined), recordAudit: mocks.audit, AcaoAuditoria: { CRIAR: "CRIAR", ATUALIZAR: "ATUALIZAR", EXCLUIR: "EXCLUIR", EXECUTAR: "EXECUTAR", ABORTAR: "ABORTAR" } }))
vi.mock("@/lib/pusher/channels", () => ({ publishAppEvent: mocks.publish }))
vi.mock("@/lib/after-response", () => ({ runAfterResponse: (_: string, task: () => Promise<unknown>) => void mocks.pending.push(task()) }))
vi.mock("@/lib/db/models/DevTask", async () => ({ DevTask: (await import("../../helpers/memory-model")).memoryModel() }))
vi.mock("@/lib/db/models/Project", async () => ({ Project: (await import("../../helpers/memory-model")).memoryModel() }))
vi.mock("@/lib/db/models/Observability", async () => {
    const { memoryModel } = await import("../../helpers/memory-model")
    return { ObservabilityGrant: memoryModel(), OperationLink: memoryModel() }
})
vi.mock("@/features/epics/server/states", () => ({ loadNodeStates: async () => new Map() }))
vi.mock("@/features/observability/server/contract", () => ({ runObservabilityRead: mocks.read }))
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
        mcp: {
            list: async () => ({ data: host.servers.map(({ server }) => ({ name: server, status: { status: "connected" } })) }),
            add: async (input: (typeof host.servers)[number]) => void host.servers.push(input),
            remove: async ({ server }: { server: string }) => void host.removed.push(server),
        },
        session: {
            create: async (input: NonNullable<typeof host.session>) => {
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
import { POST } from "@/app/api/v1/test-telemetry/batches/route"
import { DevTask } from "@/lib/db/models/DevTask"
import { Epic } from "@/lib/db/models/Epic"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentVersion } from "@/lib/db/models/EpicBranches"
import { EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour } from "@/lib/db/models/EpicTelemetry"
import { ObservabilityGrant } from "@/lib/db/models/Observability"
import { Project } from "@/lib/db/models/Project"
import type { IPrognosticRun } from "@/lib/db/models/Prognostic"
import { TEST_TELEMETRY_PATH } from "@/features/epics/telemetry/contract"
import { issueCredential, settlePublications } from "@/features/epics/telemetry/server/credential"
import { scopeOfAuthorization } from "@/features/observability/server/grants"
import type { StartRunData } from "@/features/prognostic-agent/schemas"
import { previewRun } from "@/features/prognostic-agent/server/plan"
import { getRun, startRun } from "@/features/prognostic-agent/server/runs"
import { saveAgentSettings } from "@/features/prognostic-agent/server/settings"
import { runPrognosticTool } from "@/features/prognostic-agent/server/tools"
import { EPIC, findingInput, objectId, prognosticDb, proposalInput, reportText, resetPrognostic, settings, T1 } from "../../helpers/prognostic"

const memory = (model: unknown) => model as MemoryModel
const PROJECT = objectId(30)
const STARTED = new Date("2026-12-29T18:00:00Z")
const NOW = new Date("2026-12-29T18:10:00Z")
const owner = { id: "dono", name: "Dono" } as Parameters<typeof startRun>[1]

// Lote alterado no teste: o tipo do contrato não ajuda aqui.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>

let clicks = 0
let token = ""
let publicationId = ""
const request = (change: Partial<StartRunData> = {}): StartRunData => ({ key: `clique-teste-${++clicks}`, epicId: EPIC, taskIds: [], publicationId, period: "all", ...change })
const doc = (id: string) => prognosticDb.runs.docs.find(({ _id }) => _id === id) as unknown as IPrognosticRun
const settled = (id: string) => vi.waitFor(() => expect(doc(id).applied).toBe(true))

/** Cinco minutos de coleta: um motor por lote, com a duração média pedida. */
async function send(sequence: number, engine: string, average: number, count = 120) {
    const from = STARTED.getTime() + (sequence - 1) * 300_000
    const batch = structuredClone(valid) as Json
    Object.assign(batch, { batch: `00000000-0000-4000-8000-${String(sequence).padStart(12, "0")}`, sequence, window: { from: new Date(from).toISOString(), to: new Date(from + 300_000).toISOString() } })
    for (const item of batch.measurements) item.dimensions.engine = engine
    const bucket = [4, 8, 16, 33].filter((limit) => average > limit).length
    Object.assign(batch.measurements[0], { count, sum: count * average, min: average, max: average, buckets: [0, 1, 2, 3, 4].map((index) => (index === bucket ? count : 0)), outcomes: { ok: count, error: 0, cancelled: 0 } })
    const response = await POST(new Request(`https://opex.exemplo${TEST_TELEMETRY_PATH}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(batch) }) as never, { params: Promise.resolve({}) } as never)
    await Promise.all(mocks.pending.splice(0))
    expect(response.status).toBe(200)
}

const comparison = () => prognosticDb.evidence.docs.find(({ metric, query, operation }) => metric === "average" && query === "compare" && operation === "campaigns.table.compose.light") as unknown as { seq: number }
const goodReport = () =>
    reportText({
        summary: "Um dos motores responde mais devagar.",
        findings: [findingInput({ title: "Luz e sombras mais lentas em um motor", category: "performance", delivery: null, impact: "A mesa demora mais para responder.", facts: [{ id: `F${comparison().seq}`, reading: "up" }] })],
        proposals: [proposalInput({ title: "Reduzir o tempo de luz e sombras", expectedResult: "Tempo igual nos dois motores." })],
    })

/** Motor que chama `consult` antes de responder o relatório. */
const engine =
    (consult: (input: EngineInput) => Promise<void>) =>
    async (input: EngineInput): Promise<EngineSession> => ({
        ask: async () => {
            await input.beginCall()
            await consult(input)
            await input.onUsage({ inputTokens: 100, outputTokens: 20, cachedTokens: 0, reasoningTokens: 0, totalTokens: 120, reportedUsd: 0 })
            await input.endCall()
            return goodReport()
        },
        close: async () => undefined,
    })

beforeEach(async () => {
    vi.useFakeTimers({ now: STARTED, toFake: ["Date"] })
    vi.clearAllMocks()
    vi.stubEnv("APP_URL", "https://opex.exemplo")
    resetPrognostic()
    Object.assign(host, { servers: [], session: null, instructions: [], removed: [], turn: null })
    for (const model of [DevTask, Epic, EpicEnvironment, EpicTestPublication, EpicTestTelemetryBatch, EpicTestTelemetryHour, ObservabilityGrant, Project]) memory(model).docs.length = 0
    await memory(DevTask).create({ _id: EPIC, code: "OPE-9", title: "Épico" })
    await memory(DevTask).create({ _id: T1, code: "OPE-1", title: "Luz da mesa" })
    await memory(Epic).create({ taskId: EPIC, color: "#fff", icon: "layers", status: "active" })
    await memory(Project).create({ _id: PROJECT, name: "Dndicas" })
    await memory(EpicEnvironment).create({ epicId: EPIC, projectId: PROJECT, repo: "o/app", status: "idle", attempt: null, target: null, published: null, offline: false, telemetry: true })
    const env = memory(EpicEnvironment).docs[0] as unknown as IEpicEnvironment
    const version = { publicationId: "pub", sha: "abc1234".padEnd(40, "0"), branch: "epic/x", deliveries: [{ taskId: T1, code: "OPE-1" }], pending: [], by: "dono", at: new Date() } as unknown as IEpicEnvironmentVersion
    const issued = await issueCredential(env, "a1", version)
    Object.assign(env, { attempt: "a1", status: "running", published: { ...version, telemetry: issued.id }, target: null })
    await settlePublications(String(env._id))
    publicationId = issued.id
    token = issued.variables.find(({ key }) => key === "OPEX_TELEMETRY_TOKEN")!.value
    vi.setSystemTime(NOW)
    await saveAgentSettings(settings(), owner)
})
afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
})

describe("motor Opex", () => {
    it("vai dos lotes recebidos ao relatório, sem tocar na saúde nem nas propostas do épico", async () => {
        await send(1, "rust", 7)
        await send(2, "ts", 14)
        const preview = await previewRun({ epicId: EPIC, taskIds: [], publicationId, period: "all" })
        expect(preview).toMatchObject({ origin: { projectName: "Dndicas" }, testData: { ready: true, batches: 2 }, deliveries: [{ taskId: T1, code: "OPE-1", title: "Luz da mesa" }], blocked: null })

        const answers: string[] = []
        mocks.openOpex.mockImplementation(engine(async ({ context }) => void answers.push((await runPrognosticTool("read_observability", { query: "compare" }, context)).text)))
        const { id } = await startRun(request(), owner)
        await settled(id)
        const run = await getRun(id)
        expect(run.message).toBeNull()
        expect(run).toMatchObject({ status: "completed", origin: { kind: "test", publicationId }, testData: { ready: true } })
        const cited = run.report!.findings[0]!
        expect(cited).toMatchObject({ taskId: null })
        expect(run.facts.find(({ id: fact }) => fact === cited.facts[0])).toMatchObject({ value: 14, reference: { label: "Motor: rust", value: 7 }, environment: "preview", test: { publicationId } })
        expect(answers[0]).toContain("Luz e sombras")
        // Nada passa pela observabilidade de produção nem muda o que ela decide.
        expect(mocks.read).not.toHaveBeenCalled()
        expect(prognosticDb.health.docs).toHaveLength(0)
        expect(prognosticDb.proposals.docs.filter(({ status }) => status === "approved")).toHaveLength(0)
    })

    it("sem medições suficientes termina sem usar IA", async () => {
        await send(1, "rust", 7, 5)
        const { id } = await startRun(request(), owner)
        await settled(id)
        expect(await getRun(id)).toMatchObject({ status: "no_evidence", report: null, usage: { totalTokens: 0 } })
        expect(mocks.openOpex).not.toHaveBeenCalled()
    })

    it("lote que cruza as bordas do período fica de fora e não paga uma análise", async () => {
        vi.setSystemTime(new Date("2026-12-29T18:20:00Z"))
        for (const [sequence, engine] of [[1, "rust"], [2, "ts"], [3, "rust"], [4, "ts"]] as const) await send(sequence, engine, 7)
        const { id } = await startRun(request({ period: undefined, from: "2026-12-29T18:07:00Z", to: "2026-12-29T18:13:00Z" }), owner)
        await settled(id)
        const run = await getRun(id)
        expect(run).toMatchObject({ status: "no_evidence", report: null, testData: { ready: false, batches: 0 }, usage: { totalTokens: 0 } })
        expect(JSON.stringify(run.testData)).toContain("2 lotes cruzam")
        expect(mocks.openOpex).not.toHaveBeenCalled()
    })

    /** A versão criada às 18h só passou no teste de saúde em `at`. */
    const activate = async (at: Date) => {
        const env = memory(EpicEnvironment).docs[0] as unknown as IEpicEnvironment
        Object.assign(env.published!, { liveAt: at })
        Object.assign(memory(EpicTestPublication).docs[0]!, { activatedAt: null })
        await settlePublications(String(env._id))
    }
    const at = (time: string) => `2026-12-29T18:${time}Z`

    it.each<[string, Partial<StartRunData>]>([
        ["desde a entrada no ar", { period: undefined, from: at("12:00"), to: at("20:00") }],
        ["de toda a publicação", {}],
    ])("período %s não conta o que chegou antes dela", async (_label, period) => {
        await activate(new Date(at("12:00")))
        vi.setSystemTime(new Date(at("20:00")))
        // Só o último lote cabe no período, com menos medições do que o mínimo.
        for (const [sequence, count] of [[1, 120], [2, 120], [3, 120], [4, 5]] as const) await send(sequence, "rust", 7, count)
        const { id } = await startRun(request(period), owner)
        await settled(id)
        const run = await getRun(id)
        expect(run).toMatchObject({ status: "no_evidence", report: null, usage: { totalTokens: 0 }, testData: { ready: false, batches: 1, period: { from: new Date(at("12:00")).toISOString() } } })
        // Os lotes de antes chegaram: não são perda.
        expect(run.testData!.losses.missingBatches).toBe(0)
        expect(mocks.openOpex).not.toHaveBeenCalled()
    })

    it.each<[string, Partial<StartRunData>]>([
        ["até o encerramento", { period: undefined, from: at("05:00"), to: at("14:45") }],
        ["de toda a publicação", {}],
    ])("período %s não conta o lote que passa dele", async (_label, period) => {
        await activate(new Date(at("05:00")))
        vi.setSystemTime(new Date(at("14:30")))
        for (const [sequence, count] of [[1, 120], [2, 5], [3, 120]] as const) await send(sequence, "rust", 7, count)
        const env = memory(EpicEnvironment).docs[0] as unknown as IEpicEnvironment
        Object.assign(env, { status: "stopping", airChangedAt: new Date(at("14:45")) })
        await settlePublications(String(env._id))
        vi.setSystemTime(new Date(at("30:00")))
        const { id } = await startRun(request(period), owner)
        await settled(id)
        const run = await getRun(id)
        expect(run).toMatchObject({ status: "no_evidence", testData: { ready: false, batches: 1 }, usage: { totalTokens: 0 } })
        expect(JSON.stringify(run.testData)).toMatch(/1 lote cruza/)
        expect(mocks.openOpex).not.toHaveBeenCalled()
    })

    it.each([
        ["na preparação não é do período", "15:00", [1, 3, 4, 5], 2, 0],
        ["logo antes da entrada no ar não é do período", "15:00", [1, 2, 4, 5], 2, 0],
        ["nenhum: a versão entrou no ar no meio de um lote", "12:00", [1, 2, 3, 4, 5], 2, 0],
        ["depois da entrada no ar é do período", "15:00", [1, 2, 3, 4, 6], 2, 1],
        ["logo depois do lote que cruza a entrada no ar é do período", "12:00", [1, 2, 3, 5, 6], 2, 1],
    ])("lote perdido %s", async (_label, start, sequences, batches, missing) => {
        await activate(new Date(at(start)))
        vi.setSystemTime(new Date(at("30:00")))
        for (const sequence of sequences) await send(sequence, "rust", 7, 5)
        // Passada a tolerância, um reenvio já não completa o salto.
        vi.setSystemTime(new Date(at("45:00")))
        const { id } = await startRun(request({ period: undefined, from: at(start), to: at("30:00") }), owner)
        await settled(id)
        const { testData } = await getRun(id)
        expect(testData).toMatchObject({ batches, losses: { missingBatches: missing } })
        expect(JSON.stringify(testData!.gaps).includes("1 lote não chegou")).toBe(missing === 1)
    })

    it.each([
        ["17:00", [1, 5, 6], 2, 0, "3 lotes não chegaram em torno do começo do período: não dá para dizer quantos eram dele."],
        // Pode ter havido uma pausa: o mínimo que caberia no período é só uma condição.
        ["12:00", [1, 2, 6], 1, 0, "3 lotes não chegaram em torno do começo do período: não dá para dizer quantos eram dele. Se a coleta não parou, pelo menos 2 eram."],
        ["12:00", [1, 4, 6], 2, 1, "2 lotes não chegaram em torno do começo do período: não dá para dizer quantos eram dele."],
    ])("salto que cruza a entrada no ar às %s, com os lotes %j, não é somado inteiro", async (start, sequences, batches, missing, gap) => {
        await activate(new Date(at(start)))
        vi.setSystemTime(new Date(at("30:00")))
        for (const sequence of sequences) await send(sequence, "rust", 7, 5)
        vi.setSystemTime(new Date(at("45:00")))
        const { id } = await startRun(request({ period: undefined, from: at(start), to: at("30:00") }), owner)
        await settled(id)
        const { testData } = await getRun(id)
        expect(testData).toMatchObject({ batches, losses: { missingBatches: missing } })
        expect(testData!.gaps).toContain(gap)
    })

    it("a ferramenta recusa outra publicação e outro projeto", async () => {
        await send(1, "rust", 7)
        await send(2, "ts", 14)
        const refused: boolean[] = []
        mocks.openOpex.mockImplementation(
            engine(async ({ context }) => {
                for (const extra of [{ publicationId: objectId(77) }, { project: "opex" }, { environment: "production" }]) refused.push((await runPrognosticTool("read_observability", { query: "operations", ...extra }, context)).isError)
            }),
        )
        const { id } = await startRun(request(), owner)
        await settled(id)
        expect(refused).toEqual([true, true, true])
        expect(mocks.read).not.toHaveBeenCalled()
    })
})

describe("OpenCode no host", () => {
    const call = async (url: string, headers: Record<string, string>, args: Record<string, unknown> = { query: "compare" }) => {
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "read_observability", arguments: args } })
        return MCP(new Request(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body }) as never, { params: Promise.resolve({ runId: url.split("/").at(-1)! }) } as never)
    }

    it("lê pelo MCP que o adaptador registrou, só o período pedido e só esta publicação", async () => {
        vi.setSystemTime(new Date("2026-12-29T18:20:00Z"))
        // As duas pontas têm outra duração: se entrassem, mudariam a média de cada motor.
        for (const [sequence, engine, average] of [[1, "rust", 30], [2, "ts", 14], [3, "rust", 7], [4, "ts", 30]] as const) await send(sequence, engine, average)
        await saveAgentSettings(settings({ engine: "opencode", limits: { ...settings().limits, maxCostUsd: null } }), owner)
        const seen = { status: [] as number[], text: "", scope: undefined as unknown, refused: "" }
        host.turn = async () => {
            const { url, headers } = host.servers[0]!.config
            const response = await call(url, headers)
            seen.text = JSON.stringify(await response.json())
            seen.status = [response.status, (await call(url.replace(/[^/]+$/, objectId(88)), headers)).status, (await call(url, { Authorization: `${headers.Authorization}x` })).status]
            seen.refused = JSON.stringify(await (await call(url, headers, { query: "compare", publicationId: objectId(77) })).json())
            seen.scope = await scopeOfAuthorization(headers.Authorization!)
            return goodReport()
        }
        const { id } = await startRun(request({ period: undefined, from: "2026-12-29T18:05:00Z", to: "2026-12-29T18:15:00Z" }), owner)
        await settled(id)
        const run = await getRun(id)
        expect(run.message).toBeNull()
        expect(run).toMatchObject({ status: "completed", testData: { batches: 2 } })
        expect(run.facts.find(({ id: fact }) => fact === run.report!.findings[0]!.facts[0])).toMatchObject({ value: 14, reference: { value: 7 } })

        expect(host.servers).toEqual([expect.objectContaining({ server: `opex_prognostico_${id}`, config: expect.objectContaining({ url: `https://opex.exemplo/api/prognostic-agent/mcp/${id}`, codemode: false }) })])
        expect(memory(ObservabilityGrant).docs).toEqual([expect.objectContaining({ publicationId, issuedBy: `prognostic:${id}` })])
        expect(host.instructions).toHaveLength(1)
        expect(host.instructions[0]).toContain(`opex_prognostico_${id}`)
        expect(host.instructions[0]!.toLowerCase()).toContain("ambiente de teste")

        expect(seen.status).toEqual([200, 401, 401])
        expect(seen.text).toContain("Luz e sombras")
        expect(seen.refused).toContain('"isError":true')
        // A concessão não abre a Observabilidade de produção.
        expect(seen.scope).toBeNull()
        expect(mocks.read).not.toHaveBeenCalled()
        // Depois do fim, o segredo não abre mais nada.
        const { url, headers } = host.servers[0]!.config
        expect((await call(url, headers)).status).toBe(401)
        expect(host.removed).toEqual([`opex_prognostico_${id}`])
    })
})

describe("publicação de outro épico", () => {
    it("não é encontrada", async () => {
        memory(EpicTestPublication).docs[0]!.epicId = objectId(50)
        await expect(startRun(request(), owner)).rejects.toMatchObject({ code: "PUBLICATION_NOT_FOUND" })
    })
})
