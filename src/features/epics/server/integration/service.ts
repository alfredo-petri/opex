import { assertIsolationSupported, isolationBlocker } from "./compatibility"
import { createHash, randomUUID } from "node:crypto"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { DomainError } from "@/lib/api/route"
import { AgenticCentral, AgenticWorkbench } from "@/lib/db/models/Agentic"
import { DevTask, type IDevTask } from "@/lib/db/models/DevTask"
import { Epic, TaskDelivery, type IEpic, type IEpicIntegration } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"
import { Project } from "@/lib/db/models/Project"
import { telemetry } from "@/lib/telemetry/server"
import { toRouteDto } from "@/features/agentic/git-route"
import { parseCentralConfig } from "@/features/agentic/logic"
import { slugify } from "@/features/agentic/prompts"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { proofOf } from "../../delivery-proof"
import { CREATION_GRACE_MS, INTEGRATION_ERROR } from "../../integration/constants"
import { activeIntegration, currentIntegration, integrationConflict, integrationRecordOf, routeOf } from "../../integration/rules"
import type { ConfigureIntegrationInput, IntegrationChoice, PreviewIntegrationInput } from "../../integration/schemas"
import type { BranchListDto, EpicIntegrationsDto, EpicRepoIntegrationDto, IntegrationDto, IntegrationPreviewDto } from "../../integration/types"
import { taskKey } from "../../keys"
import { loadActiveEpic, loadEpic } from "../children"
import { refreshEpicDeliveriesLater } from "../deliveries"
import { publishEpicUpdated, wakeQueues } from "../events"
import { withLinksLock } from "../lock"
import { checkIntegration } from "./check"
import { BRANCH_PAGES, branchHead, containsCommit, createBranch, isNotFound, listBranches, readBranch, readRepository, type RepositoryInfo } from "./github"
import { savedImpediment } from "./route"
import { recoverIntegrationWrite, withIntegrationWrite } from "./write"

/**
 * Branch de integração por repositório do épico (OPE-289): consulta, prévia e mudança. A gravação é feita sob a trava dos
 * vínculos, a mesma da abertura das mesas, e nenhuma consulta ao GitHub roda dentro dela.
 */

type CentralGit = { baseBranch: string; prTargetBranch: string; autoMerge: boolean }

export interface RepoContext {
    epic: IEpic
    root: Pick<IDevTask, "code" | "title"> & { _id: unknown }
    projectId: string
    projectName: string
    repo: string
    git: CentralGit
    current: IEpicIntegration | null
}

async function centralGits(projectIds: readonly string[]): Promise<Map<string, CentralGit>> {
    const centrals = projectIds.length ? await AgenticCentral.find({ projectId: { $in: [...projectIds] } }).select({ projectId: 1, config: 1 }).lean() : []
    return new Map(
        centrals.map((central) => {
            const { baseBranch, prTargetBranch, autoMerge } = parseCentralConfig(central.config).git
            return [central.projectId, { baseBranch, prTargetBranch, autoMerge }]
        }),
    )
}

const toDto = (epic: IEpic, item: IEpicIntegration, now = Date.now()): IntegrationDto => {
    const check = epic.integrationChecks?.[item.id]
    return {
        id: item.id,
        branch: item.branch,
        finalBranch: item.finalBranch,
        origin: item.origin,
        createdFrom: item.createdFrom,
        state: item.state === "creating" ? "creating" : "active",
        by: item.by,
        at: new Date(item.at).toISOString(),
        check: check ? { status: check.status, message: check.message, checkedAt: new Date(check.checkedAt).toISOString() } : null,
        unresolved: item.state === "creating" && now - new Date(item.at).getTime() >= CREATION_GRACE_MS,
    }
}

/** `epic/ope-271-branches-de-integracao`. */
export const suggestBranch = (code: string, title: string) => `epic/${[code.toLowerCase(), slugify(title)].filter(Boolean).join("-")}`

/** Repositórios das filhas (e os que já têm branch própria), com a rota das próximas mesas. */
export async function getEpicIntegrations(epicId: string): Promise<EpicIntegrationsDto> {
    const { epic, root } = await loadEpic(epicId)
    const children = await DevTask.find({ epicId, taskType: { $ne: "plugin" } }).select({ projectId: 1 }).lean()
    const configured = (epic.integrations ?? []).filter((item) => item.state !== "retired").map((item) => item.projectId)
    const ids = [...new Set([...children.map((child) => child.projectId), ...configured])]
    const [projects, gits] = await Promise.all([Project.find({ _id: { $in: ids } }).select({ name: 1, repo: 1 }).lean(), centralGits(ids)])
    const suggestion = suggestBranch(root.code, root.title)
    const repos = projects.map((project): EpicRepoIntegrationDto => {
        const projectId = String(project._id)
        const git = gits.get(projectId) ?? null
        const integration = currentIntegration(epic.integrations, projectId)
        const conflict = git && integration ? integrationConflict(integration, project.repo, git) : null
        return {
            projectId,
            projectName: project.name,
            repo: project.repo,
            central: git ? { base: git.baseBranch, target: git.prTargetBranch } : null,
            integration: integration ? toDto(epic, integration) : null,
            route: git ? toRouteDto(routeOf({ epicId, repo: project.repo, git, integration, at: new Date() })) : null,
            impediment: git ? (conflict ?? savedImpediment(epic, projectId)) : "O projeto não tem central de desenvolvimento",
            notice: git && integration && !conflict && integration.finalBranch !== git.prTargetBranch ? `O destino final mudou de ${integration.finalBranch} para ${git.prTargetBranch} na central.` : null,
            suggestion,
            tasks: children.filter((child) => child.projectId === projectId).length,
        }
    })
    return { epicId, editable: epic.status === "active", repos: repos.sort((a, b) => a.projectName.localeCompare(b.projectName)) }
}

export async function loadRepo(epicId: string, projectId: string): Promise<RepoContext> {
    const { epic, root } = await loadActiveEpic(epicId)
    const project = /^[a-f0-9]{24}$/i.test(projectId) ? await Project.findById(projectId).select({ name: 1, repo: 1 }).lean() : null
    const current = currentIntegration(epic.integrations, projectId)
    if (!project || !(current || (await DevTask.exists({ epicId, projectId })))) throw new DomainError(404, "Este repositório não faz parte do épico", INTEGRATION_ERROR.notFound)
    const git = (await centralGits([projectId])).get(projectId)
    if (!git) throw new DomainError(409, `O projeto ${project.name} não tem central de desenvolvimento: crie a central antes de escolher a branch`, INTEGRATION_ERROR.blocked)
    return { epic, root, projectId, projectName: project.name, repo: project.repo, git, current }
}

const assertUnchanged = (context: Pick<RepoContext, "current">, seen: string | null) => {
    if ((context.current?.id ?? null) !== seen) throw new DomainError(409, "A configuração desta branch mudou em outra tela. Confira e tente de novo.", INTEGRATION_ERROR.changed)
}

/** Por que a branch não pode ser a de integração; lê o banco (mesas e épicos) e a central. */
async function branchConflict({ repo, git }: Pick<RepoContext, "repo" | "git">, branch: string, defaultBranch: string | null): Promise<string | null> {
    if (branch === git.baseBranch || branch === git.prTargetBranch) return "É a base ou o destino da central"
    if (branch === defaultBranch) return "É a branch padrão do repositório"
    const workbench = await AgenticWorkbench.findOne({ branch, "gitRoute.repo": repo }).select({ taskCode: 1 }).lean()
    if (workbench) return `É a branch de trabalho de ${workbench.taskCode}`
    // Mesas abertas antes da OPE-289 não guardam o repositório: a central diz qual é.
    const projects = (await Project.find({ repo }).select({ _id: 1 }).lean()).map((project) => String(project._id))
    const centrals = projects.length ? (await AgenticCentral.find({ projectId: { $in: projects } }).select({ _id: 1 }).lean()).map((central) => String(central._id)) : []
    const older = centrals.length ? await AgenticWorkbench.findOne({ branch, centralId: { $in: centrals } }).select({ taskCode: 1 }).lean() : null
    return older ? `É a branch de trabalho de ${older.taskCode}` : null
}

/** Outros épicos que usam a mesma branch no mesmo repositório. */
async function sharedWith(epicId: string, repo: string, branch: string): Promise<string[]> {
    const others = await Epic.find({ taskId: { $ne: epicId }, integrations: { $elemMatch: { repo, branch, state: { $in: ["creating", "active"] } } } }).select({ taskId: 1 }).lean()
    return others.length ? (await DevTask.find({ _id: { $in: others.map((epic) => epic.taskId) } }).select({ code: 1 }).lean()).map((task) => task.code) : []
}

const sharedNotice = (branch: string, epics: readonly string[]) => (epics.length ? `${branch} já é usada por ${[...epics].sort().join(", ")}: as entregas dos épicos vão se misturar nela.` : null)

/** Impedimentos que dependem só do banco: valem na prévia e, de novo, na gravação sob a trava. */
async function changeBlockers(context: RepoContext): Promise<string[]> {
    const { epic, projectId, current } = context
    if (!current) return []
    const blockers: string[] = []
    // Numa troca pendente há duas entradas: a que está sendo criada e a que ela vai substituir.
    const live = (epic.integrations ?? []).filter((item) => item.projectId === projectId && item.state !== "retired")
    const open = await AgenticWorkbench.find({ "gitRoute.integrationId": { $in: live.map((item) => item.id) }, stage: { $ne: "done" } }).select({ taskCode: 1 }).lean()
    if (open.length) blockers.push(`Há mesas abertas usando ${(activeIntegration(live, projectId) ?? current).branch}: ${open.map((doc) => doc.taskCode).join(", ")}. Conclua ou exclua essas mesas antes.`)
    if (current.state === "creating" && Date.now() - new Date(current.at).getTime() < CREATION_GRACE_MS) blockers.push(`A branch ${current.branch} está sendo criada agora. Aguarde um minuto.`)
    const final = await EpicPromotion.findOne({ integrationId: { $in: live.map((item) => item.id) }, status: "open", "pull.state": "open" }).select({ prNumber: 1, branch: 1 }).lean()
    if (final) blockers.push(`O PR final #${final.prNumber} de ${final.branch} está aberto. Faça o merge ou feche-o antes de trocar a branch.`)
    if (!(await AgenticCentral.exists({ projectId }))) blockers.push(`O projeto não tem central`)
    return epic.status === "active" ? blockers : [...blockers, "O épico não está ativo"]
}

/** Entregas que só existem na integração atual e ficariam de fora da próxima rota. */
async function strandedDeliveries(context: RepoContext, nextHead: string | null): Promise<string[]> {
    const { projectId, git, epic, repo } = context
    const active = activeIntegration(epic.integrations, projectId)
    if (!active) return []
    const children = await DevTask.find({ epicId: epic.taskId, projectId }).select({ code: 1 }).lean()
    const deliveries = new Map((await TaskDelivery.find({ key: { $in: children.map((child) => taskKey(String(child._id))) } }).lean()).map((delivery) => [delivery.key, delivery]))
    const stranded: string[] = []
    for (const child of children) {
        const delivery = deliveries.get(taskKey(String(child._id)))
        const record = integrationRecordOf(delivery, active)
        if (!record || proofOf(delivery, git.prTargetBranch, repo).delivered) continue
        const sha = record.mergeSha
        if (!nextHead || !sha || !(await containsCommit(repo, sha, nextHead))) stranded.push(child.code)
    }
    return stranded
}

interface Evaluation extends IntegrationPreviewDto {
    /** Ponta da branch escolhida (existente) ou de onde a nova sai. */
    sha: string | null
}

async function evaluate(context: RepoContext, choice: IntegrationChoice): Promise<Evaluation> {
    const { epic, repo, git, current } = context
    const epicId = epic.taskId
    const branch = choice.mode === "inherit" ? null : choice.branch
    const [blockers, repository] = await Promise.all([changeBlockers(context), readRepository(repo)])
    const environment = branch && isolationBlocker()
    if (environment) blockers.unshift(environment)
    const confirmations: IntegrationPreviewDto["confirmations"] = []
    const consequences: string[] = []
    let sha: string | null = null
    if (branch) {
        const conflict = await branchConflict(context, branch, repository.default_branch)
        if (conflict) blockers.push(`${branch} não pode ser usada: ${conflict.charAt(0).toLowerCase()}${conflict.slice(1)}.`)
        const head = await branchHead(repo, branch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
        if (choice.mode === "existing") {
            sha = head
            if (!head) blockers.push(`A branch ${branch} não existe em ${repo}.`)
            else if ((await readBranch(repo, branch)).protected) confirmations.push({ id: "protected", message: `${branch} é protegida no GitHub: as regras dela valem para os PRs das entregas.` })
        } else {
            if (head) blockers.push(`A branch ${branch} já existe em ${repo}. Escolha "Usar branch existente" ou outro nome.`)
            if (noPush(repository)) blockers.push(`O token do GitHub não pode criar branches em ${repo}.`)
            // Sai do destino final, não da base: a base pode ter commits que ainda não deviam entrar no épico.
            sha = await branchHead(repo, git.prTargetBranch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
            if (sha) consequences.push(`${branch} será criada no GitHub a partir de ${git.prTargetBranch} (${sha.slice(0, 7)}).`)
            else blockers.push(`O destino final da central (${git.prTargetBranch}) não existe em ${repo}.`)
        }
        const shared = sharedNotice(branch, await sharedWith(epicId, repo, branch))
        if (shared) confirmations.push({ id: "shared", message: shared })
        consequences.push(`As próximas mesas saem de ${branch} e abrem o PR para ${branch}.`, `O código só chega a ${git.prTargetBranch} quando a branch do épico for levada para lá.`)
    } else {
        consequences.push(`As próximas mesas saem de ${git.baseBranch} e abrem o PR para ${git.prTargetBranch}.`)
        if (current) consequences.push(`A branch ${current.branch} continua no GitHub.`)
    }
    if (branch) consequences.push(git.autoMerge ? `O merge automático das filhas usa o commit verificado e grava somente em ${branch}.` : `Confira o destino ${branch} e faça o merge dos PRs das filhas manualmente no GitHub.`)
    if (!current && branch) {
        const open = await openInherited(epicId, context.projectId)
        if (open.length) consequences.push(`As mesas já abertas (${open.join(", ")}) continuam com o destino que tinham.`)
        consequences.push("Uma entrega feita antes só libera as próximas quando o código dela estiver na branch do épico.")
    }
    const stranded = await strandedDeliveries(context, choice.mode === "inherit" ? null : sha)
    if (stranded.length) blockers.push(`Entregas que só estão em ${activeIntegration(epic.integrations, context.projectId)!.branch}: ${stranded.join(", ")}. Leve-as para ${git.prTargetBranch}${branch ? ` ou para ${branch}` : ""} antes de mudar.`)
    const route = toRouteDto(routeOf({ epicId, repo, git, integration: branch ? { id: "", branch } : null, at: new Date() }))!
    const from = choice.mode === "create" && sha ? { ref: git.prTargetBranch, sha } : null
    return {
        repo,
        current: { id: current?.id ?? null, label: describe(current) },
        token: previewToken([epicId, context.projectId, repo, current?.id ?? null, choice, route, from?.ref ?? null, confirmations, git.autoMerge]),
        route,
        from,
        consequences,
        confirmations,
        blockers,
        sha,
    }
}

/** Identifica o que a prévia mostrou: repositório, configuração anterior, rota e avisos. O commit de origem pode avançar sem invalidar. */
const previewToken = (shown: unknown[]) => createHash("sha256").update(JSON.stringify(shown)).digest("hex").slice(0, 32)

const noPush = (repository: RepositoryInfo) => repository.permissions?.push === false

async function openInherited(epicId: string, projectId: string): Promise<string[]> {
    const children = (await DevTask.find({ epicId, projectId }).select({ _id: 1 }).lean()).map((child) => String(child._id))
    return children.length ? (await AgenticWorkbench.find({ taskId: { $in: children }, stage: { $ne: "done" } }).select({ taskCode: 1 }).lean()).map((doc) => doc.taskCode) : []
}

/** O que muda, sem gravar nada nem criar branch. */
export async function previewIntegration(epicId: string, projectId: string, input: PreviewIntegrationInput): Promise<IntegrationPreviewDto> {
    const context = await loadRepo(epicId, projectId)
    assertUnchanged(context, input.current)
    const { sha: _sha, ...preview } = await evaluate(context, input.choice).catch(toGithubDomainError)
    return preview
}

/** Troca a entrada em vigor do repositório. Uma reserva (`creating`) não aposenta a ativa: isso só acontece quando a branch existir. Rode sob a trava. */
async function replaceCurrent(epicId: string, projectId: string, next: IEpicIntegration | null, integrationWriteId: string, stillHeld: () => Promise<boolean>): Promise<void> {
    const { epic } = await loadActiveEpic(epicId)
    const now = new Date()
    const kept = (epic.integrations ?? []).map((item) => (item.projectId === projectId && (item.state === "creating" || (item.state === "active" && next?.state !== "creating")) ? { ...item, state: "retired" as const, retiredAt: now } : item))
    if (!await stillHeld()) throw new DomainError(409, "A confirmação expirou. Atualize e confirme novamente.", INTEGRATION_ERROR.changed)
    const saved = await Epic.updateOne({ taskId: epicId, integrationWriteId }, { $set: { integrations: next ? [...kept, next] : kept, integrationWriteId: null } })
    if (!saved.matchedCount) throw new DomainError(409, "A confirmação expirou. Atualize e confirme novamente.", INTEGRATION_ERROR.changed)
}

/** Encerra a reserva: promovida, aposenta a anterior na mesma gravação; desfeita, a anterior continua valendo. */
const settleReserved = async (epicId: string, id: string, state: "active" | "retired"): Promise<boolean> =>
    withLinksLock(async () => {
        const { epic } = await loadEpic(epicId)
        const item = epic.integrations?.find((entry) => entry.id === id)
        if (item?.state !== "creating") return item?.state === state
        const now = new Date()
        const integrations = epic.integrations!.map((entry) => {
            if (entry.id === id) return { ...entry, state, retiredAt: state === "retired" ? now : null }
            return state === "active" && entry.projectId === item.projectId && entry.state === "active" ? { ...entry, state: "retired" as const, retiredAt: now } : entry
        })
        await Epic.updateOne({ taskId: epicId }, { $set: { integrations } })
        return true
    })

/**
 * Cria a branch reservada. O GitHub nunca sobrescreve uma branch existente nesta chamada. Sem resposta, a reserva fica:
 * a branch pode ter sido criada, e só a pessoa sabe se a encontrada é a dela.
 */
async function createReserved(epicId: string, item: IEpicIntegration): Promise<void> {
    try {
        await createBranch(item.repo, item.branch, item.createdFrom!.sha)
    } catch (error) {
        if (error instanceof GithubError && error.code === "UNAVAILABLE") {
            throw new DomainError(502, `O GitHub não confirmou a criação de ${item.branch}. Confira em instantes: se a branch existir, escolha "Usar branch existente"; se não, crie de novo.`, INTEGRATION_ERROR.uncertain)
        }
        await settleReserved(epicId, item.id, "retired")
        if (error instanceof GithubError && error.status === 422) throw new DomainError(409, `O GitHub não criou ${item.branch}: ${error.message}`, INTEGRATION_ERROR.exists)
        toGithubDomainError(error)
    }
    if (!(await settleReserved(epicId, item.id, "active"))) throw new DomainError(409, `A branch ${item.branch} foi criada, mas a configuração do épico mudou no caminho. Confira e escolha a branch de novo.`, INTEGRATION_ERROR.changed)
}

const describe = (item: IEpicIntegration | null) => (item ? `${item.branch} (destino final: ${item.finalBranch})` : "herda da central")

async function applyChoice(epicId: string, projectId: string, input: ConfigureIntegrationInput, actorId: string): Promise<void> {
    if (input.choice.mode !== "inherit") assertIsolationSupported()
    const context = await loadRepo(epicId, projectId)
    assertUnchanged(context, input.current)
    const { choice } = input
    const { current, repo, git, root } = context
    if (choice.mode === "inherit" && !current) return
    const { blockers, confirmations, sha, token } = await evaluate(context, choice).catch(toGithubDomainError)
    if (input.preview && input.preview !== token) throw new DomainError(409, "O que a prévia mostrou mudou (rota, configuração ou avisos). Veja a prévia de novo antes de confirmar.", INTEGRATION_ERROR.changed)
    if (blockers.length) throw new DomainError(409, blockers.join(" "), INTEGRATION_ERROR.blocked, { blockers })
    const pending = confirmations.filter((item) => !input.confirmations.includes(item.id))
    if (pending.length) throw new DomainError(409, pending.map((item) => item.message).join(" "), INTEGRATION_ERROR.confirm, { confirmations: pending })

    const next: IEpicIntegration | null =
        choice.mode === "inherit"
            ? null
            : {
                  id: randomUUID(),
                  projectId,
                  repo,
                  branch: choice.branch,
                  finalBranch: git.prTargetBranch,
                  origin: choice.mode === "create" ? "created" : "existing",
                  createdFrom: choice.mode === "create" ? { ref: git.prTargetBranch, sha: sha! } : null,
                  state: choice.mode === "create" ? "creating" : "active",
                  by: actorId,
                  at: new Date(),
                  retiredAt: null,
              }
    await withLinksLock(async stillHeld => {
        // Entre a conferência e a gravação pode ter aberto uma mesa ou mudado a central, o épico ou a branch.
        const revision = await recoverIntegrationWrite(projectId)
        const fresh = await loadRepo(epicId, projectId)
        assertUnchanged(fresh, input.current)
        const late = await changeBlockers(fresh)
        // O aceite vale para os épicos que a conferência citou, não para outro que chegou depois.
        const shared = next ? sharedNotice(next.branch, await sharedWith(epicId, repo, next.branch)) : null
        if (shared && !confirmations.some((item) => item.message === shared)) late.push(`${next!.branch} acabou de ser escolhida por outro épico.`)
        if (late.length) throw new DomainError(409, late.join(" "), INTEGRATION_ERROR.blocked, { blockers: late })
        const currentGit = (await centralGits([projectId])).get(projectId)
        if (fresh.repo !== repo || currentGit?.baseBranch !== git.baseBranch || currentGit.prTargetBranch !== git.prTargetBranch || currentGit.autoMerge !== git.autoMerge) throw new DomainError(409, "A central mudou enquanto a branch era conferida. Tente de novo.", INTEGRATION_ERROR.changed)
        await withIntegrationWrite(epicId, projectId, revision, id => replaceCurrent(epicId, projectId, next, id, stillHeld))
    })
    await recordAudit({
        userId: actorId,
        entidade: EPIC_AUDIT_ENTITY,
        entidadeId: epicId,
        acao: AcaoAuditoria.ATUALIZAR,
        antes: { codigo: root.code, repositorio: repo, branch: describe(current) },
        depois: { codigo: root.code, repositorio: repo, branch: describe(next), ...(next?.createdFrom ? { criadaDe: `${next.createdFrom.ref} (${next.createdFrom.sha.slice(0, 7)})` } : {}) },
    })
    try {
        if (next?.state === "creating") {
            await createReserved(epicId, next).catch(async (error: unknown) => {
                const { epic } = await loadEpic(epicId)
                if (epic.integrations?.find((item) => item.id === next.id)?.state === "retired") {
                    const kept = describe(currentIntegration(epic.integrations, projectId))
                    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: epicId, acao: AcaoAuditoria.ATUALIZAR, antes: { codigo: root.code, repositorio: repo, branch: describe(next) }, depois: { codigo: root.code, repositorio: repo, branch: kept, motivo: "A branch não foi criada no GitHub" } })
                }
                throw error
            })
        }
        if (next) await checkIntegration(epicId, next, { status: "ok", message: null, headSha: sha, checkedAt: new Date() })
    } finally {
        await publishEpicUpdated(epicId, "updated")
        refreshEpicDeliveriesLater(epicId)
        wakeQueues((await DevTask.find({ epicId, projectId }).select({ _id: 1 }).lean()).map((child) => String(child._id)))
    }
}

/** Escolhe, cria, troca ou remove a branch de integração de um repositório. Nunca mexe nas mesas abertas nem apaga branch. */
export async function configureIntegration(epicId: string, projectId: string, input: ConfigureIntegrationInput, actorId: string): Promise<EpicIntegrationsDto> {
    await telemetry.measure("epics.integration.configure", () => applyChoice(epicId, projectId, input, actorId))
    return getEpicIntegrations(epicId)
}

/** "Conferir agora". */
export async function checkEpicIntegration(epicId: string, projectId: string): Promise<EpicIntegrationsDto> {
    const { epic } = await loadActiveEpic(epicId)
    const integration = currentIntegration(epic.integrations, projectId)
    if (!integration) throw new DomainError(404, "Este repositório herda a branch da central", INTEGRATION_ERROR.notFound)
    const check = await checkIntegration(epicId, integration, epic.integrationChecks?.[integration.id])
    await publishEpicUpdated(epicId, "updated")
    if (check.status === "ok") {
        refreshEpicDeliveriesLater(epicId)
        wakeQueues((await DevTask.find({ epicId, projectId }).select({ _id: 1 }).lean()).map((child) => String(child._id)))
    }
    return getEpicIntegrations(epicId)
}

const BRANCHES_SHOWN = 50

/** Branches do repositório para escolher, com o motivo das que não servem. */
export async function listIntegrationBranches(epicId: string, projectId: string, search: string): Promise<BranchListDto> {
    const context = await loadRepo(epicId, projectId)
    const [all, repository] = await Promise.all([listBranches(context.repo), readRepository(context.repo)]).catch(toGithubDomainError)
    const wanted = search.toLowerCase()
    const found = all.filter((branch) => branch.name.toLowerCase().includes(wanted))
    const branches = await Promise.all(found.slice(0, BRANCHES_SHOWN).map(async ({ name, protected: locked }) => ({ name, protected: locked, conflict: await branchConflict(context, name, repository.default_branch) })))
    return { branches, truncated: found.length > BRANCHES_SHOWN || all.length >= BRANCH_PAGES * 100 }
}

