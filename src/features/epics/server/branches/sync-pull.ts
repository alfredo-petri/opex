import { DomainError } from "@/lib/api/route"
import { loggerFor } from "@/lib/logger"
import { EpicBranchSync, type IEpicBranchSync } from "@/lib/db/models/EpicBranches"
import { telemetry } from "@/lib/telemetry/server"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { BRANCHES_ERROR, syncHelperBranch, syncPullTitle } from "../../branches/rules"
import type { SyncResultDto } from "../../branches/types"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported } from "../integration/compatibility"
import { branchHead, closePull, containsCommit, createBranch, createPull, isNotFound, mergePull, openPull, readPull, removeHelperBranch, type GithubPull } from "../integration/github"
import { loadRepo } from "../integration/service"
import { listConflicts } from "./conflicts"
import { auditSync, completeSync, SYNC_GRACE_MS, toSyncDto, updateSync } from "./sync"

/**
 * Sincronização por PR (OPE-290), quando há conflito ou a branch do épico é protegida. O PR sai de uma branch auxiliar no
 * commit do destino final: com a própria branch final como origem, resolver o conflito pelo GitHub gravaria nela.
 */

const log = loggerFor("epics-branches")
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
    if (!existing) await createBranch(doc.repo, head, doc.sourceSha)
    const pull = (await openPull(doc.repo, head, doc.branch)) ?? (await createPull(doc.repo, { title: syncPullTitle(doc.finalBranch), body: bodyOf(doc, conflicts), head, base: doc.branch }))
    const message = reason === "protected" && !conflicts?.length ? `${doc.branch} é protegida: a sincronização segue pelo PR #${pull.number}.` : `Há conflitos com ${doc.finalBranch}: resolva-os no PR #${pull.number} e conclua por aqui.`
    await updateSync(doc, { status: "pull_open", pull: { number: pull.number, url: pull.html_url, head }, conflicts, message })
    await auditSync(doc, actorId, { sincronizacao: `PR #${pull.number} aberto` })
    await publishEpicUpdated(doc.epicId, "updated")
    return { outcome: "pull_open", message, sync: toSyncDto(await reload(doc)) }
}

const SQUASHED = "O PR foi concluído sem merge commit, e o histórico não chegou à branch do épico. Sincronize de novo e conclua pelo Opex."

/** Encerra a operação cujo PR já foi decidido no GitHub; `false` = o PR continua aberto. */
async function settlePull(doc: IEpicBranchSync, pull: GithubPull, actorId: string): Promise<boolean> {
    if (pull.state === "open") return false
    if (await containsCommit(doc.repo, doc.sourceSha, doc.branch)) await completeSync(doc, actorId)
    else {
        await updateSync(doc, pull.merged ? { status: "failed", message: SQUASHED } : { status: "cancelled", message: `O PR #${pull.number} foi fechado sem merge.` })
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
        await settlePull(doc, await readPull(doc.repo, doc.pull.number), doc.by)
        return
    }
    if (doc.status !== "running" || now - new Date(doc.updatedAt).getTime() < SYNC_GRACE_MS) return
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

async function currentPull(epicId: string, projectId: string): Promise<IEpicBranchSync> {
    assertIsolationSupported()
    await loadRepo(epicId, projectId)
    // Pela operação, e não pela configuração atual: trocar a branch não pode deixar um PR sem dono.
    const doc = await EpicBranchSync.findOne({ epicId, projectId, openKey: { $ne: null } }).lean()
    if (!doc) throw new DomainError(404, "Não há sincronização em andamento", BRANCHES_ERROR.notFound)
    if (!doc.pull) throw new DomainError(409, "A sincronização ainda está em andamento. Aguarde alguns instantes.", BRANCHES_ERROR.busy)
    return doc
}

async function finish(epicId: string, projectId: string, actorId: string): Promise<SyncResultDto> {
    const doc = await currentPull(epicId, projectId)
    const done = async (): Promise<SyncResultDto> => {
        const saved = await reload(doc)
        if (saved.status !== "done") throw new DomainError(409, saved.message ?? "A sincronização não foi concluída", BRANCHES_ERROR.squashed)
        return { outcome: "synced", message: `${doc.branch} recebeu ${doc.finalBranch}.`, sync: toSyncDto(saved) }
    }
    try {
        const pull = await readPull(doc.repo, doc.pull!.number)
        if (await settlePull(doc, pull, actorId)) return await done()
        if (pull.mergeable === null) throw new DomainError(409, "O GitHub ainda está conferindo o PR. Tente de novo em instantes.", BRANCHES_ERROR.uncertain)
        if (!pull.mergeable) {
            const conflicts = await listConflicts(projectId, await branchHead(doc.repo, doc.branch), pull.head.sha)
            await updateSync(doc, { conflicts, message: `Ainda há conflitos no PR #${pull.number}.` })
            await publishEpicUpdated(epicId, "updated")
            throw new DomainError(409, `Ainda há conflitos no PR #${pull.number}${conflicts?.length ? `: ${conflicts.join(", ")}` : ""}.`, BRANCHES_ERROR.conflict)
        }
        if (!(await containsCommit(doc.repo, doc.sourceSha, pull.head.sha))) throw new DomainError(409, `O PR #${pull.number} não contém mais o commit conferido de ${doc.finalBranch}. Cancele e sincronize de novo.`, BRANCHES_ERROR.changed)
        let merged: string | null = null
        try {
            merged = (await mergePull(doc.repo, pull.number, pull.head.sha)).sha
        } catch (error) {
            // Resposta perdida: o PR diz se o merge aconteceu.
            if (!(error instanceof GithubError) || error.code !== "UNAVAILABLE") throw error
            if (!(await settlePull(doc, await readPull(doc.repo, pull.number), actorId))) throw error
            return await done()
        }
        await completeSync(doc, actorId, merged)
        await cleanHelper(doc)
        return await done()
    } catch (error) {
        return toGithubDomainError(error)
    }
}

/** Reconfere o PR e conclui com merge commit, na ponta conferida. */
export const finishSync = (epicId: string, projectId: string, actorId: string): Promise<SyncResultDto> => telemetry.measure("epics.sync.run", () => finish(epicId, projectId, actorId))

/** Fecha o PR. A branch auxiliar só é apagada se não tiver resolução de conflito que se perderia. */
export async function cancelSync(epicId: string, projectId: string, actorId: string): Promise<void> {
    const doc = await currentPull(epicId, projectId)
    try {
        const pull = await readPull(doc.repo, doc.pull!.number)
        if (await settlePull(doc, pull, actorId)) return
        await closePull(doc.repo, pull.number)
    } catch (error) {
        toGithubDomainError(error)
    }
    await updateSync(doc, { status: "cancelled", message: `PR #${doc.pull!.number} fechado sem sincronizar.` })
    await cleanHelper(doc)
    await auditSync(doc, actorId, { sincronizacao: "cancelada" })
    await publishEpicUpdated(epicId, "updated")
}

