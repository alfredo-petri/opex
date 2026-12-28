import { DomainError } from "@/lib/api/route"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { AgenticCentral, AgenticWorkbench } from "@/lib/db/models/Agentic"
import { Epic, type IEpicIntegration } from "@/lib/db/models/Epic"
import { EpicPromotion } from "@/lib/db/models/EpicPromotion"
import { Project } from "@/lib/db/models/Project"
import { countPromotionFailure } from "@/lib/telemetry/epic-promotion"
import { telemetry } from "@/lib/telemetry/server"
import { parseCentralConfig } from "@/features/agentic/logic"
import { GithubError } from "@/features/github/client"
import { errorMessage, toGithubDomainError } from "@/features/github/server/errors"
import { EPIC_AUDIT_ENTITY, EPIC_ERROR } from "../../constants"
import { currentIntegration } from "../../integration/rules"
import { PROMOTION_ERROR } from "../../promotion/constants"
import type { CleanupPromotionInput } from "../../promotion/schemas"
import { loadEpic } from "../children"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported } from "../integration/compatibility"
import { containsCommit, readBranch, readRepository } from "../integration/github"
import { recoverIntegrationWrite, withIntegrationWrite } from "../integration/write"
import { withLinksLock } from "../lock"
import { targetBranchesByProject } from "../states"
import { epicsSharing } from "./context"
import { ERASE_MS, isArchiving } from "./erasing"
import { compareBranches, deleteBranchAt, pullsFrom, pullsInto, repositoryNodeId } from "./github"
import { failureOf, headOf } from "./refresh"
import { withPromotion, type HeldPromotion, type PromotionDoc } from "./store"

/**
 * Limpeza opcional da branch do épico (OPE-291). A integração sai de cena antes de a branch ser apagada, para nenhuma mesa
 * nova depender dela, e o GitHub só apaga se a ponta ainda for a conferida. O merge nunca é refeito nem desfeito aqui.
 */

const refuse = (message: string) => new DomainError(409, message, PROMOTION_ERROR.blocked)

/** Épico arquivado é só leitura. Relido antes de cada passo: ele pode ser arquivado com o diálogo aberto ou no meio da ação. */
function assertWritable({ epic, root }: Awaited<ReturnType<typeof loadEpic>>): void {
    if (epic.status === "archived") throw new DomainError(409, `O épico ${root.code} está arquivado: reabra-o para apagar a branch`, EPIC_ERROR.notActive)
    if (isArchiving(epic)) throw new DomainError(409, `O épico ${root.code} está sendo arquivado. Tente de novo em instantes.`, EPIC_ERROR.locked)
}

type CleanupTarget = Pick<PromotionDoc, "epicId" | "repo" | "branch" | "status">

/** Centrais do repositório que usam a branch como base ou destino. */
async function usedByCentral(repo: string, branch: string): Promise<boolean> {
    const projects = (await Project.find({ repo }).select({ _id: 1 }).lean()).map((project) => String(project._id))
    const centrals = projects.length ? await AgenticCentral.find({ projectId: { $in: projects } }).select({ config: 1 }).lean() : []
    return centrals.some((central) => {
        const { git } = parseCentralConfig(central.config)
        return git.baseBranch === branch || git.prTargetBranch === branch
    })
}

/** O que o banco já diz contra a limpeza; `null` = nada. O GitHub é conferido só na hora de apagar. */
export async function cleanupRefusal(promotion: CleanupTarget, integration: IEpicIntegration | null): Promise<string | null> {
    const { repo, branch, epicId } = promotion
    if (promotion.status !== "delivered") return "A entrega ainda não foi comprovada no destino final."
    if (integration?.origin !== "created") return `${branch} já existia antes do épico: o Opex só apaga branches que ele criou.`
    if (await usedByCentral(repo, branch)) return `${branch} é a base ou o destino de uma central.`
    const shared = await epicsSharing(epicId, repo, branch)
    if (shared.length) return `${branch} também é usada por ${shared.join(", ")}.`
    const open = await AgenticWorkbench.find({ stage: { $ne: "done" }, "gitRoute.repo": repo, $or: [{ "gitRoute.base": branch }, { "gitRoute.target": branch }] }).select({ taskCode: 1 }).lean()
    return open.length ? `Há mesas abertas usando ${branch}: ${open.map((doc) => doc.taskCode).join(", ")}.` : null
}

/**
 * O que está em `head` continua no destino de hoje? A comprovação é de quando a entrega terminou, e o destino pode ter sido
 * reescrito depois. Sem resposta do GitHub, lança: na dúvida, a branch fica.
 */
async function assertStillDelivered({ projectId, repo, branch, merge, ...promotion }: PromotionDoc, head: string): Promise<void> {
    const target = (await targetBranchesByProject([projectId])).get(projectId) ?? promotion.target
    if ((await compareBranches(repo, target, head)).ahead === 0) return
    if (head !== merge?.headSha) throw refuse(`${branch} tem commits posteriores ao que foi entregue.`)
    // Squash e rebase deixam os commits de origem fora do destino: vale o commit que o merge deixou lá.
    if (!merge.sha || !(await containsCommit(repo, merge.sha, target))) throw refuse(`A entrega não está mais em ${target}: ${branch} pode ser a única cópia do código.`)
}

/** Confere o GitHub e devolve a ponta que pode ser apagada; `null` = a branch já não existe. */
async function deletableHead(promotion: PromotionDoc): Promise<string | null> {
    const { repo, branch } = promotion
    const [head, repository] = await Promise.all([headOf(repo, branch), readRepository(repo)])
    if (!head) return null
    if (repository.permissions?.push === false) throw new GithubError(`O token do GitHub não pode apagar branches em ${repo}.`, "FORBIDDEN", 403)
    if (repository.default_branch === branch) throw refuse(`${branch} é a branch padrão do repositório.`)
    if ((await readBranch(repo, branch)).protected) throw refuse(`${branch} é protegida no GitHub.`)
    const [from, into] = await Promise.all([pullsFrom(repo, branch), pullsInto(repo, branch)])
    const open = [...from, ...into].filter((pull) => pull.state === "open")
    if (open.length) throw refuse(`Há PR aberto usando ${branch}: ${open.map((pull) => `#${pull.number}`).join(", ")}.`)
    await assertStillDelivered(promotion, head)
    return head
}

/** Aposenta a integração, ou a faz valer de novo. Mesma trava e mesma reserva da troca de branch. */
async function setIntegration(promotion: PromotionDoc, state: "retired" | "active"): Promise<void> {
    const { epicId, projectId, integrationId } = promotion
    await withLinksLock(async (stillHeld) => {
        const revision = await recoverIntegrationWrite(projectId)
        const loaded = await loadEpic(epicId)
        const { epic } = loaded
        // Mesma trava do arquivamento: os dois não passam ao mesmo tempo.
        if (state === "retired") assertWritable(loaded)
        const item = epic.integrations?.find((entry) => entry.id === integrationId)
        if (!item) throw refuse("A configuração da branch do épico mudou.")
        if (item.state === state) return
        if (state === "retired") {
            // Uma mesa ou outro épico pode ter passado a usar a branch depois da conferência.
            const late = await cleanupRefusal(promotion, item)
            if (late) throw refuse(late)
        } else if (currentIntegration(epic.integrations, projectId)) return
        const integrations = epic.integrations!.map((entry) => (entry.id === integrationId ? { ...entry, state, retiredAt: state === "retired" ? new Date() : null } : entry))
        await withIntegrationWrite(epicId, projectId, revision, async (id) => {
            const saved = (await stillHeld()) ? await Epic.updateOne({ taskId: epicId, integrationWriteId: id }, { $set: { integrations, integrationWriteId: null } }) : null
            if (!saved?.matchedCount) throw refuse("A configuração mudou durante a limpeza. Tente de novo.")
        })
    })
}

/** Apaga a branch com a integração já aposentada. */
async function erase(held: HeldPromotion, actorId: string): Promise<void> {
    const { doc } = held
    const cleanup = doc.cleanup!
    const { repo, branch } = doc
    const settle = async (error: unknown): Promise<"done" | never> => {
        const transient = !(error instanceof GithubError) || error.code === "UNAVAILABLE" || error.code === "RATE_LIMITED"
        // Uma resposta perdida também cai aqui: a branch pode já ter sido apagada.
        const head = await headOf(repo, branch).catch(() => undefined)
        if (head === null) return "done"
        if (head === undefined || (transient && head === cleanup.headSha)) {
            await held.save({ cleanup: { ...cleanup, error: errorMessage(error) } })
            throw error
        }
        // Commit novo ou recusa do GitHub: a branch fica, e a integração volta a valer.
        await setIntegration(doc, "active")
        await held.save({ cleanup: null })
        throw head === cleanup.headSha ? error : refuse(`${branch} recebeu commits novos: ela não foi apagada.`)
    }
    await held.renew()
    if (cleanup.headSha) {
        const repositoryId = await repositoryNodeId(repo)
        await withLinksLock(async (stillHeld) => {
            assertWritable(await loadEpic(doc.epicId))
            await held.save({ cleanup: { ...cleanup, erasingUntil: new Date(Date.now() + ERASE_MS) } })
            if (!(await stillHeld())) throw refuse("A limpeza demorou para começar. Tente de novo.")
        })
        // Toda gravação daqui em diante parte de `cleanup`, sem a reserva: ela termina junto com a tentativa.
        await deleteBranchAt(repositoryId, branch, cleanup.headSha).catch(settle)
    } else assertWritable(await loadEpic(doc.epicId))
    await held.save({ cleanup: { ...cleanup, state: "done", error: null, at: new Date() } })
    await held.mark("cleaned")
    const { root } = await loadEpic(doc.epicId)
    await recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: doc.epicId, acao: AcaoAuditoria.EXCLUIR, antes: { codigo: root.code, repositorio: repo, branch: `${branch} (${cleanup.headSha.slice(0, 7) || "já não existia"})` } })
}

async function clean(held: HeldPromotion, actorId: string): Promise<void> {
    const { doc } = held
    if (doc.cleanup?.state === "done") return
    try {
        const loaded = await loadEpic(doc.epicId)
        assertWritable(loaded)
        const integration = loaded.epic.integrations?.find((item) => item.id === doc.integrationId) ?? null
        const refusal = await cleanupRefusal(doc, integration)
        if (refusal) throw refuse(refusal)
        const head = await deletableHead(doc)
        const previous = doc.cleanup
        // Gravada antes: um processo interrompido depois daqui é retomado pela varredura.
        await held.save({ cleanup: { state: "retired", headSha: head ?? "", error: null, by: actorId, at: new Date() } })
        try {
            await setIntegration(doc, "retired")
        } catch (error) {
            await held.save({ cleanup: previous })
            throw error
        }
        await erase(held, actorId)
    } catch (error) {
        countPromotionFailure(doc.sampled, "cleanup", failureOf(error))
        // Uma limpeza já começada continua na tela com o motivo da última tentativa.
        if (doc.cleanup?.state === "retired") await held.save({ cleanup: { ...doc.cleanup, erasingUntil: undefined, error: errorMessage(error) } })
        throw error
    }
}

/** A entrega cuja branch ainda pode ser apagada: a pendente ou a última comprovada. */
async function cleanable(epicId: string, projectId: string): Promise<PromotionDoc | null> {
    const pending = await EpicPromotion.findOne({ epicId, projectId, "cleanup.state": "retired" }).lean()
    return (pending ?? (await EpicPromotion.findOne({ epicId, projectId, status: "delivered" }).sort({ createdAt: -1 }).lean())) as PromotionDoc | null
}

export async function cleanupPromotion(epicId: string, projectId: string, { branch }: CleanupPromotionInput, actorId: string): Promise<void> {
    assertIsolationSupported()
    await telemetry.measure("epics.promotion.cleanup", async () => {
        assertWritable(await loadEpic(epicId))
        const promotion = await cleanable(epicId, projectId)
        if (!promotion) throw refuse("A entrega ainda não foi comprovada no destino final.")
        if (promotion.branch !== branch) throw new DomainError(409, "A branch desta entrega mudou. Confira de novo.", PROMOTION_ERROR.changed)
        if (await EpicPromotion.exists({ integrationId: promotion.integrationId, status: "open" })) throw refuse(`${branch} já tem outra entrega em andamento.`)
        try {
            await withPromotion(promotion, (held) => clean(held, actorId))
        } catch (error) {
            toGithubDomainError(error)
        } finally {
            await publishEpicUpdated(epicId, "promotion")
        }
    })
}

/** Nova tentativa da varredura, só para a limpeza que a pessoa já confirmou. Com o épico arquivado, espera ele ser reaberto. `true` = algo mudou. */
export async function retryCleanup(epicId: string, projectId: string): Promise<boolean> {
    const promotion = await cleanable(epicId, projectId)
    if (promotion?.cleanup?.state !== "retired") return false
    const { epic } = await loadEpic(epicId)
    if (epic.status === "archived" || isArchiving(epic)) return false
    const { by, headSha } = promotion.cleanup
    await withPromotion(promotion, async (held) => {
        const head = await headOf(promotion.repo, promotion.branch)
        if (head && head !== headSha) {
            await setIntegration(held.doc, "active")
            await held.save({ cleanup: null })
            return
        }
        await clean(held, by)
    })
    return true
}
