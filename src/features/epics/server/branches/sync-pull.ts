import { DomainError } from "@/lib/api/route"
import { loggerFor } from "@/lib/logger"
import { EpicBranchSync, type IEpicBranchSync, type IEpicSyncPull } from "@/lib/db/models/EpicBranches"
import { measureSyncRequest } from "@/lib/telemetry/epic-sync"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { BRANCHES_ERROR, syncHelperBranch, syncMergeMessage, syncPullTitle } from "../../branches/rules"
import type { SyncResultDto } from "../../branches/types"
import { integrationConflict } from "../../integration/rules"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported } from "../integration/compatibility"
import { branchHead, closePull, containsCommit, createBranch, createPull, isNotFound, openPull, readBranch, readPull, removeHelperBranch, type GithubPull } from "../integration/github"
import { loadRepo, type RepoContext } from "../integration/service"
import { assertHeld, claimSync, isHeld, lostSync, releaseSync, SYNC_GRACE_MS } from "./claim"
import { listConflicts } from "./conflicts"
import { dropMergeBranch, landOnBranch } from "./land"
import { auditSync, completeSync, toSyncDto, updateSync } from "./sync"

/**
 * Sincronização por PR (OPE-290), quando há conflito ou a branch do épico é protegida. O PR sai de uma branch auxiliar no
 * commit do destino final: com a própria branch final como origem, resolver o conflito pelo GitHub gravaria nela.
 */

const log = loggerFor({ module: "epics-branches" })
const helperOf = (doc: IEpicBranchSync) => syncHelperBranch(doc.sourceSha, String(doc._id))

const reload = async (doc: IEpicBranchSync): Promise<IEpicBranchSync> => (await EpicBranchSync.findById(String(doc._id)).lean()) ?? doc

const cleanHelper = (doc: IEpicBranchSync) => removeHelperBranch(doc.repo, helperOf(doc), doc.branch, doc.sourceSha).catch((error: unknown) => log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: doc.epicId }, "[epics] Branch auxiliar da sincronização não removida"))

const bodyOf = (doc: IEpicBranchSync, conflicts: string[] | null) =>
    [
        `Traz \`${doc.finalBranch}\` (${doc.sourceSha.slice(0, 7)}) para \`${doc.branch}\`.`,
        conflicts?.length ? `Arquivos em conflito:\n${conflicts.map((file) => `- \`${file.replaceAll("`", "")}\``).join("\n")}` : null,
        `Resolva os conflitos nesta branch e volte ao Opex para concluir. Se concluir por aqui, use **merge commit**: squash e rebase não trazem o histórico.`,
    ]
        .filter(Boolean)
        .join("\n\n")

export async function openSyncPull(doc: IEpicBranchSync, actorId: string, reason: "conflict" | "protected"): Promise<SyncResultDto> {
    const conflicts = await listConflicts(doc.projectId, doc.targetSha, doc.sourceSha)
    const head = helperOf(doc)
    const existing = await branchHead(doc.repo, head).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
    await assertHeld(doc)
    if (!existing) await createBranch(doc.repo, head, doc.sourceSha)
    const pull = (await openPull(doc.repo, head, doc.branch)) ?? (await createPull(doc.repo, { title: syncPullTitle(doc.finalBranch), body: bodyOf(doc, conflicts), head, base: doc.branch }))
    const message = reason === "protected" && !conflicts?.length ? `${doc.branch} é protegida: a sincronização segue pelo PR #${pull.number}.` : `Há conflitos com ${doc.finalBranch}: resolva-os no PR #${pull.number} e conclua por aqui.`
    await updateSync(doc, { status: "pull_open", pull: { number: pull.number, url: pull.html_url, head }, conflicts, message })
    await auditSync(doc, actorId, { sincronizacao: `PR #${pull.number} aberto` })
    await publishEpicUpdated(doc.epicId, "updated")
    return { outcome: "pull_open", message, sync: toSyncDto(await reload(doc)) }
}

const SQUASHED = "O PR foi concluído sem merge commit, e o histórico não chegou à branch do épico. Sincronize de novo e conclua pelo Opex."
const failureOf = (doc: IEpicBranchSync, pull: GithubPull) => (pull.base.ref === doc.branch ? SQUASHED : `O PR #${pull.number} foi concluído em ${pull.base.ref}, e não em ${doc.branch}. Sincronize de novo.`)

/** Encerra a operação cujo PR já foi decidido no GitHub; `false` = o PR continua aberto. */
async function settlePull(doc: IEpicBranchSync, pull: GithubPull, actorId: string): Promise<boolean> {
    if (pull.state === "open") return false
    if (await containsCommit(doc.repo, doc.sourceSha, doc.branch)) await completeSync(doc, actorId)
    else {
        await updateSync(doc, pull.merged ? { status: "failed", message: failureOf(doc, pull) } : { status: "cancelled", message: `O PR #${pull.number} foi fechado sem merge.` })
        await publishEpicUpdated(doc.epicId, "updated")
    }
    await cleanHelper(doc)
    return true
}

/**
 * Põe em dia uma operação aberta com o que o GitHub mostra. A que perdeu o processo no meio é concluída, volta a apontar
 * para o PR já aberto ou é encerrada com o motivo; nada é refeito aqui.
 */
export async function reconcileSync(doc: IEpicBranchSync, now = Date.now()): Promise<void> {
    if (doc.status === "pull_open" && doc.pull) {
        if (isHeld(doc, now)) return
        const pull = await readPull(doc.repo, doc.pull.number)
        if (pull.state !== "open") await withClaim(doc, (own) => settlePull(own, pull, own.by))
        return
    }
    if (doc.status === "running" && now - new Date(doc.updatedAt).getTime() >= SYNC_GRACE_MS) await withClaim(doc, resumeInterrupted)
}

/** Roda com a posse da operação e a devolve no fim. Se outro pedido estiver com ela, não faz nada e devolve `null`. */
async function withClaim<T>(doc: IEpicBranchSync, run: (own: IEpicBranchSync) => Promise<T>): Promise<T | null> {
    const own = await claimSync(doc)
    if (!own) return null
    try {
        return await run(own)
    } finally {
        await releaseSync(own)
    }
}

async function resumeInterrupted(doc: IEpicBranchSync): Promise<void> {
    await dropMergeBranch(doc)
    if (await containsCommit(doc.repo, doc.sourceSha, doc.branch)) return completeSync(doc, doc.by)
    const head = helperOf(doc)
    const pull = await openPull(doc.repo, head, doc.branch)
    if (pull) await updateSync(doc, { status: "pull_open", pull: { number: pull.number, url: pull.html_url, head }, message: `Resolva o PR #${pull.number} e conclua por aqui.` })
    else {
        await updateSync(doc, { status: "failed", message: "A sincronização foi interrompida antes de chegar à branch do épico. Tente de novo." })
        await cleanHelper(doc)
    }
    await publishEpicUpdated(doc.epicId, "updated")
}

/** Rotina: operações abertas de todos os épicos. A falha de uma não segura as outras. */
export async function reconcileOpenSyncs(): Promise<number> {
    const open = await EpicBranchSync.find({ openKey: { $ne: null } }).lean()
    for (const doc of open) await reconcileSync(doc).catch((error: unknown) => log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: doc.epicId }, "[epics] Sincronização não conferida"))
    return open.length
}

async function currentPull(epicId: string, projectId: string): Promise<{ doc: IEpicBranchSync & { pull: IEpicSyncPull }; context: RepoContext }> {
    assertIsolationSupported()
    const context = await loadRepo(epicId, projectId)
    // Pela operação, e não pela configuração atual: trocar a branch não pode deixar um PR sem dono.
    const doc = await EpicBranchSync.findOne({ epicId, projectId, openKey: { $ne: null } }).lean()
    if (!doc) throw new DomainError(404, "Não há sincronização em andamento", BRANCHES_ERROR.notFound)
    const { pull } = doc
    if (!pull) throw new DomainError(409, "A sincronização ainda está em andamento. Aguarde alguns instantes.", BRANCHES_ERROR.busy)
    // Concluir e cancelar disputam a mesma posse: quem chega depois não lê nem grava nada no GitHub.
    const own = await claimSync(doc)
    if (!own) throw lostSync()
    return { doc: { ...own, pull }, context }
}

const stale = (detail: string) => new DomainError(409, `${detail} Nada foi gravado: cancele esta sincronização e comece outra.`, BRANCHES_ERROR.changed)

/** A operação ainda descreve o épico: mesma configuração, mesmas branches e o PR entre elas. */
function assertSameRoute(doc: IEpicBranchSync, { current, repo, git }: RepoContext, pull: GithubPull): void {
    if (current?.state !== "active" || current.id !== doc.integrationId || current.branch !== doc.branch || repo !== doc.repo || integrationConflict(current, repo, git)) throw stale("A branch do épico neste repositório mudou depois do começo da sincronização.")
    if (git.prTargetBranch !== doc.finalBranch) throw stale(`O destino final mudou de ${doc.finalBranch} para ${git.prTargetBranch}.`)
    if (pull.base.ref !== doc.branch) throw stale(`O PR #${pull.number} agora aponta para ${pull.base.ref}, e não para ${doc.branch}.`)
    if (pull.head.ref !== doc.pull!.head) throw stale(`O PR #${pull.number} não sai mais da branch auxiliar desta sincronização.`)
}

async function finish(epicId: string, projectId: string, actorId: string): Promise<SyncResultDto> {
    const { doc, context } = await currentPull(epicId, projectId)
    const done = async (): Promise<SyncResultDto> => {
        const saved = await reload(doc)
        if (saved.status !== "done") throw new DomainError(409, saved.message ?? "A sincronização não foi concluída", BRANCHES_ERROR.squashed)
        return { outcome: "synced", message: `${doc.branch} recebeu ${doc.finalBranch}.`, sync: toSyncDto(saved) }
    }
    try {
        const pull = await readPull(doc.repo, doc.pull.number)
        if (await settlePull(doc, pull, actorId)) return await done()
        assertSameRoute(doc, context, pull)
        if (pull.mergeable === null) throw new DomainError(409, "O GitHub ainda está conferindo o PR. Tente de novo em instantes.", BRANCHES_ERROR.uncertain)
        if (!pull.mergeable) {
            const conflicts = await listConflicts(projectId, await branchHead(doc.repo, doc.branch), pull.head.sha)
            await updateSync(doc, { conflicts, message: `Ainda há conflitos no PR #${pull.number}.` })
            await publishEpicUpdated(epicId, "updated")
            throw new DomainError(409, `Ainda há conflitos no PR #${pull.number}${conflicts?.length ? `: ${conflicts.join(", ")}` : ""}.`, BRANCHES_ERROR.conflict)
        }
        if (!(await containsCommit(doc.repo, doc.sourceSha, pull.head.sha))) throw new DomainError(409, `O PR #${pull.number} não contém mais o commit conferido de ${doc.finalBranch}. Cancele e sincronize de novo.`, BRANCHES_ERROR.changed)
        // O merge do PR pela API usaria a base que ele tiver na hora; a gravação direta passaria por cima da proteção.
        const onGithub = () => new DomainError(409, `${doc.branch} é protegida: conclua o PR #${pull.number} no GitHub, com merge commit. O Opex reconhece o resultado.`, BRANCHES_ERROR.blocked)
        if ((await readBranch(doc.repo, doc.branch)).protected) throw onGithub()
        const landed = await landOnBranch(doc, { expected: await branchHead(doc.repo, doc.branch), sha: pull.head.sha, message: syncMergeMessage(doc.finalBranch, doc.sourceSha) })
        if (landed === "refused") throw onGithub()
        if (landed === "conflict") throw new DomainError(409, `Ainda há conflitos no PR #${pull.number}.`, BRANCHES_ERROR.conflict)
        await completeSync(doc, actorId, landed.sha)
        await cleanHelper(doc)
        return await done()
    } catch (error) {
        if (error instanceof GithubError && error.code === "UNAVAILABLE") throw new DomainError(502, "O GitHub não confirmou a sincronização. Confira de novo em instantes.", BRANCHES_ERROR.uncertain)
        return toGithubDomainError(error)
    } finally {
        await releaseSync(doc)
    }
}

/** Reconfere o PR e leva o conteúdo dele à branch do épico com merge commit, na ponta conferida. */
export const finishSync = (epicId: string, projectId: string, actorId: string): Promise<SyncResultDto> => measureSyncRequest(() => finish(epicId, projectId, actorId))

/**
 * Fecha o PR. A branch auxiliar só é apagada se não tiver resolução de conflito que se perderia. Uma conclusão anterior sem
 * resposta é resolvida antes: ou ela já chegou à branch do épico, e não há o que cancelar, ou não pode mais chegar.
 */
export async function cancelSync(epicId: string, projectId: string, actorId: string): Promise<void> {
    const { doc } = await currentPull(epicId, projectId)
    try {
        await dropMergeBranch(doc)
        const pull = await readPull(doc.repo, doc.pull.number)
        // O GitHub pode demorar a marcar como concluído o PR cujo conteúdo já chegou.
        if (!(await settlePull(doc, pull, actorId)) && (await containsCommit(doc.repo, doc.sourceSha, doc.branch))) {
            await completeSync(doc, actorId)
            await cleanHelper(doc)
        }
        const { status } = await reload(doc)
        if (status === "done") throw new DomainError(409, `${doc.branch} já recebeu ${doc.finalBranch}: a sincronização foi concluída e não pode ser cancelada.`, BRANCHES_ERROR.changed)
        if (status !== "pull_open") return
        await assertHeld(doc)
        await closePull(doc.repo, pull.number)
        if (!(await updateSync(doc, { status: "cancelled", message: `PR #${pull.number} fechado sem sincronizar.` }))) throw lostSync()
        await cleanHelper(doc)
    } catch (error) {
        toGithubDomainError(error)
    } finally {
        await releaseSync(doc)
    }
    await auditSync(doc, actorId, { sincronizacao: "cancelada" })
    await publishEpicUpdated(epicId, "updated")
}
