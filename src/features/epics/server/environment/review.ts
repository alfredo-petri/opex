import { createHash } from "node:crypto"
import { DevTask } from "@/lib/db/models/DevTask"
import { EpicEnvironment, type IEpicEnvironment, type IEpicEnvironmentDelivery } from "@/lib/db/models/EpicBranches"
import { TaskDelivery } from "@/lib/db/models/Epic"
import { DomainError } from "@/lib/api/route"
import { loggerFor } from "@/lib/logger"
import { toGithubDomainError } from "@/features/github/server/errors"
import { isEnvironmentBusy } from "../../branches/rules"
import type { PublishReviewDto, PublishReviewRepoDto } from "../../branches/types"
import { activeIntegration } from "../../integration/rules"
import { taskKey } from "../../keys"
import { loadActiveEpic } from "../children"
import { isolationBlocker } from "../integration/compatibility"
import { branchHead, containsCommit } from "../integration/github"
import { getEpicIntegrations, loadRepo } from "../integration/service"
import { fetchBranchCommand } from "./commands"
import { reviewVariables, telemetryBlocker } from "../../telemetry/server/credential"
import { hostBlocker, hostContext, inspectIsolation, openHost, planOf } from "./host"

/** Revisão da publicação do ambiente de teste (OPE-290): fixa os commits e confere o isolamento, sem gravar nada. */

const NO_VARIABLES = { variables: [], databaseKeys: [], noDatabase: false, noProduction: false } as const

export const TELEMETRY_EXPOSED = "O Compose leva a credencial da telemetria para a imagem (build.args) ou para o navegador (NEXT_PUBLIC_). Entregue OPEX_TELEMETRY_* só ao serviço que roda no servidor, como em env_file."

const log = loggerFor({ module: "epics-branches" })

/** Lê uma parte da revisão. Uma falha vira impedimento só deste repositório: os outros continuam na revisão. */
async function readPart<T>(blockers: string[], failure: string, read: () => Promise<T>): Promise<T | null> {
    try {
        return await read()
    } catch (error) {
        log.warn({ reason: error instanceof Error ? error.name : "unknown" }, "[epics] Parte da revisão do ambiente de teste indisponível")
        blockers.push(error instanceof DomainError ? `${failure} ${error.message}` : failure)
        return null
    }
}

/** Entregas comprovadas no commit e as que ainda faltam. */
export async function deliveriesAt(epicId: string, projectId: string, repo: string, sha: string): Promise<{ deliveries: IEpicEnvironmentDelivery[]; pending: IEpicEnvironmentDelivery[] }> {
    const tasks = await DevTask.find({ epicId, projectId, archived: { $ne: true } }).select({ code: 1, title: 1, epicOrder: 1 }).lean()
    const facts = new Map((await TaskDelivery.find({ key: { $in: tasks.map((task) => taskKey(String(task._id))) } }).lean()).map((item) => [item.key, item]))
    const checked = await Promise.all(
        [...tasks].sort((a, b) => a.epicOrder - b.epicOrder).map(async (task) => {
            const taskId = String(task._id)
            const shas = (facts.get(taskKey(taskId))?.prs ?? []).flatMap((pr) => (pr.state === "merged" && pr.mergeSha && pr.repo.toLowerCase() === repo.toLowerCase() ? [pr.mergeSha] : []))
            const found = await Promise.all(shas.map((commit) => containsCommit(repo, commit, sha)))
            return { delivery: { taskId, code: task.code, title: task.title }, included: found.includes(true) }
        }),
    )
    return { deliveries: checked.filter((item) => item.included).map((item) => item.delivery), pending: checked.filter((item) => !item.included).map((item) => item.delivery) }
}

/** O que a confirmação precisa além do que a tela recebe. */
export interface ReviewedRepo extends PublishReviewRepoDto {
    env: IEpicEnvironment | null
}

async function reviewIsolation(env: IEpicEnvironment | null, epicCode: string, projectId: string, branch: string, sha: string): Promise<Awaited<ReturnType<typeof inspectIsolation>>> {
    const { run } = await openHost(env?.destination ?? null)
    const context = await hostContext(projectId, run)
    if (!context.config.environment.previewHost) return { blockers: ["A central não tem o endereço da prévia configurado."], shared: [] }
    const plan = planOf(context, epicCode, projectId, env?.port ?? context.ports.max, sha, env)
    const fetched = await run(fetchBranchCommand(plan.directory, branch, sha), 120_000)
    if (fetched.exitCode !== 0) return { blockers: ["O servidor não conseguiu buscar a branch do épico no GitHub."], shared: [] }
    return inspectIsolation({ ...NO_VARIABLES, variables: [], databaseKeys: [], ...(env ?? {}), projectId }, plan, context, sha, run, telemetryBlocker() ? [] : reviewVariables())
}

async function reviewRepo(epicId: string, epicCode: string, projectId: string, known: { projectName: string; repo: string } | undefined): Promise<ReviewedRepo | { projectId: string; projectName: string; reason: string }> {
    const failures: string[] = []
    const loaded = await readPart(failures, "Não foi possível ler este repositório.", () => loadRepo(epicId, projectId))
    if (!loaded) return { projectId, projectName: known?.projectName ?? "Repositório desconhecido", repo: known?.repo ?? "", branch: null, sha: null, current: null, deliveries: [], pending: [], blockers: failures, sharedVariables: [], telemetry: { enabled: false, blocked: null, delivered: null }, env: null }
    const { epic, projectName, repo } = loaded
    const integration = activeIntegration(epic.integrations, projectId)
    if (!integration) return { projectId, projectName, reason: "Sem branch do épico neste repositório" }
    const { branch } = integration
    const env = await EpicEnvironment.findOne({ epicId, projectId }).lean()
    const blockers: string[] = env && isEnvironmentBusy(env.status) ? ["Há uma operação em andamento neste ambiente."] : []
    const [sha, hostReason] = await Promise.all([readPart(blockers, `Não foi possível ler a branch ${branch} no GitHub.`, () => branchHead(repo, branch).catch(toGithubDomainError)), hostBlocker().catch(() => "Não foi possível conferir o Servidor do Opex.")])
    if (hostReason) blockers.push(hostReason)
    const isolation = sha && !blockers.length ? await readPart(blockers, "Não foi possível conferir o isolamento no servidor.", () => reviewIsolation(env, epicCode, projectId, branch, sha)) : null
    blockers.push(...(isolation?.blockers ?? []))
    const { deliveries, pending } = (sha ? await readPart(blockers, "Não foi possível conferir as entregas no GitHub.", () => deliveriesAt(epicId, projectId, repo, sha).catch(toGithubDomainError)) : null) ?? { deliveries: [], pending: [] }
    const current = env?.published && !env.offline ? { sha: env.published.sha, at: new Date(env.published.at).toISOString() } : null
    return { projectId, projectName, repo, branch, sha, current, deliveries, pending, blockers, sharedVariables: isolation?.shared ?? [], telemetry: { enabled: env?.telemetry ?? false, blocked: telemetryBlocker() ?? (isolation?.telemetry?.exposed ? TELEMETRY_EXPOSED : null), delivered: isolation?.telemetry?.delivered ?? null }, env }
}

/** Muda com qualquer coisa que a pessoa viu na revisão: commits, versão no ar, variáveis, impedimentos e avisos. */
const tokenOf = (epicId: string, repos: readonly ReviewedRepo[]) =>
    createHash("sha256")
        .update(JSON.stringify([epicId, repos.map((item) => [item.projectId, item.repo, item.branch, item.sha, item.current?.sha ?? null, item.env?.variablesRevision ?? null, item.blockers, item.sharedVariables, item.telemetry.blocked, item.telemetry.delivered])]))
        .digest("hex")
        .slice(0, 32)

export async function reviewEnvironments(epicId: string, projectIds: readonly string[]): Promise<{ code: string; token: string; repos: ReviewedRepo[]; excluded: PublishReviewDto["excluded"] }> {
    const { root } = await loadActiveEpic(epicId)
    const chosen = [...new Set(projectIds)].sort()
    const known = (await getEpicIntegrations(epicId)).repos
    const reviewed = await Promise.all(chosen.map((projectId) => reviewRepo(epicId, root.code, projectId, known.find((repo) => repo.projectId === projectId))))
    const locked = isolationBlocker()
    const repos = reviewed.filter((item): item is ReviewedRepo => "sha" in item).map((item) => (locked ? { ...item, blockers: [locked, ...item.blockers] } : item))
    const others = known.filter((repo) => !chosen.includes(repo.projectId))
    const excluded = [
        ...reviewed.filter((item): item is { projectId: string; projectName: string; reason: string } => "reason" in item),
        ...others.map(({ projectId, projectName, integration }) => ({ projectId, projectName, reason: integration ? "Não selecionado" : "Sem branch do épico neste repositório" })),
    ]
    return { code: root.code, token: tokenOf(epicId, repos), repos, excluded }
}

export async function reviewPublish(epicId: string, projectIds: readonly string[]): Promise<PublishReviewDto> {
    const { token, repos, excluded } = await reviewEnvironments(epicId, projectIds)
    return { token, excluded, repos: repos.map(({ env: _env, ...repo }) => repo) }
}
