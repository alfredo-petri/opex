import { createHash } from "node:crypto"
import { AcaoAuditoria, recordAudit } from "@/lib/db"
import { DomainError } from "@/lib/api/route"
import { EpicBranchSync, EpicEnvironment, type IEpicBranchSync } from "@/lib/db/models/EpicBranches"
import { measureSyncOperation, measureSyncRequest } from "@/lib/telemetry/epic-sync"
import { telemetry } from "@/lib/telemetry/server"
import { GithubError } from "@/features/github/client"
import { toGithubDomainError } from "@/features/github/server/errors"
import { EPIC_AUDIT_ENTITY } from "../../constants"
import { BRANCHES_ERROR, syncKey, syncMergeMessage } from "../../branches/rules"
import type { BranchComparisonDto, EpicSyncDto, SyncResultDto, SyncReviewDto } from "../../branches/types"
import { refreshEpicDeliveriesLater } from "../deliveries"
import { publishEpicUpdated } from "../events"
import { assertIsolationSupported, isolationBlocker } from "../integration/compatibility"
import { branchHead, containsCommit, readBranch } from "../integration/github"
import { measurable } from "../integration/telemetry"
import { heldFilter, newHolder } from "./claim"
import { loadIntegrated, readComparison, workbenchesOn, type SyncContext } from "./compare"
import { listConflicts } from "./conflicts"
import { landOnBranch } from "./land"

/**
 * Sincronização da branch do épico (OPE-290): só do destino final para ela, nunca o contrário. Cada operação fica em
 * `epic_branch_syncs`, com uma aberta por repositório e branch; resposta perdida é resolvida perguntando ao GitHub.
 */

export const toSyncDto = (doc: IEpicBranchSync): EpicSyncDto => ({
    id: String(doc._id),
    status: doc.status,
    branch: doc.branch,
    finalBranch: doc.finalBranch,
    sourceSha: doc.sourceSha,
    targetSha: doc.targetSha,
    pull: doc.pull ? { number: doc.pull.number, url: doc.pull.url } : null,
    conflicts: doc.conflicts,
    resultSha: doc.resultSha,
    message: doc.message,
    startedAt: new Date(doc.startedAt).toISOString(),
    endedAt: doc.endedAt ? new Date(doc.endedAt).toISOString() : null,
})

const tokenOf = ({ epic, projectId, integration }: SyncContext, { repo, branch, finalBranch, branchSha, finalSha }: BranchComparisonDto) =>
    createHash("sha256").update(JSON.stringify([epic.taskId, projectId, integration.id, repo, branch, finalBranch, branchSha, finalSha])).digest("hex").slice(0, 32)

export const openSync = (repo: string, branch: string) => EpicBranchSync.findOne({ openKey: syncKey(repo, branch) }).lean()

const busy = (doc: Pick<IEpicBranchSync, "status" | "pull" | "branch">) =>
    new DomainError(409, doc.pull ? `O PR #${doc.pull.number} já está levando a sincronização para ${doc.branch}. Conclua ou cancele essa sincronização.` : `Já existe uma sincronização de ${doc.branch} em andamento.`, BRANCHES_ERROR.busy)

/**
 * Grava só com a posse e no estado esperado: dois processos não a encerram duas vezes. Mudar de estado termina a posse. O
 * resultado é contado aqui, por quem encerrou a operação, seja pela tela, pela rotina ou por um PR concluído no GitHub.
 */
export async function updateSync(doc: IEpicBranchSync, fields: Partial<IEpicBranchSync>, cause: unknown = { status: 409 }): Promise<boolean> {
    const { status } = fields
    const ended = status && status !== "running" && status !== "pull_open"
    const now = new Date()
    const saved = await EpicBranchSync.updateOne(heldFilter(doc), { $set: { ...fields, updatedAt: now, ...(status ? { holder: null } : {}), ...(ended ? { openKey: null, endedAt: now } : {}) } })
    if (!saved.matchedCount) return false
    if (ended) {
        const result = telemetry.start("epics.sync.run")
        if (status === "done") result.ok()
        else if (status === "cancelled") result.cancel()
        else result.error(cause)
        measureSyncOperation(doc, status, now)
    }
    return true
}

export const auditSync = (doc: IEpicBranchSync, actorId: string, depois: Record<string, unknown>) =>
    recordAudit({ userId: actorId, entidade: EPIC_AUDIT_ENTITY, entidadeId: doc.epicId, acao: AcaoAuditoria.ATUALIZAR, antes: { repositorio: doc.repo, branch: doc.branch, commit: doc.targetSha.slice(0, 7) }, depois: { repositorio: doc.repo, branch: doc.branch, destinoFinal: `${doc.finalBranch} (${doc.sourceSha.slice(0, 7)})`, ...depois } })

/** O commit do destino final está na branch do épico. */
export async function completeSync(doc: IEpicBranchSync, actorId: string, resultSha?: string | null): Promise<void> {
    const head = resultSha ?? (await branchHead(doc.repo, doc.branch).catch(() => null))
    if (!(await updateSync(doc, { status: "done", resultSha: head, message: null, conflicts: null }))) return
    if (head) await EpicEnvironment.updateMany({ repo: doc.repo, "published.branch": doc.branch }, { $set: { latestSha: head, latestAt: new Date() } })
    await auditSync(doc, actorId, { sincronizacao: "concluída", commit: head?.slice(0, 7) ?? null })
    await publishEpicUpdated(doc.epicId, "updated")
    refreshEpicDeliveriesLater(doc.epicId)
}

/** O que entra, os conflitos e as mesas abertas, sem gravar nada. */
export async function reviewSync(epicId: string, projectId: string): Promise<SyncReviewDto> {
    const context = await loadIntegrated(epicId, projectId)
    const comparison = await readComparison(context).catch(toGithubDomainError)
    const upToDate = comparison.incoming.total === 0
    const [conflicts, openWorkbenches, open] = await Promise.all([upToDate ? [] : listConflicts(projectId, comparison.branchSha, comparison.finalSha), workbenchesOn(comparison.repo, comparison.branch), openSync(comparison.repo, comparison.branch)])
    const blockers = [isolationBlocker(), open ? busy(open).message : null].filter((item): item is string => Boolean(item))
    return { comparison, token: tokenOf(context, comparison), upToDate, conflicts, openWorkbenches, blockers }
}

async function reserve(context: SyncContext, comparison: BranchComparisonDto, actorId: string): Promise<IEpicBranchSync> {
    const { repo, branch, finalBranch, finalSha, branchSha } = comparison
    const now = new Date()
    try {
        const doc = await EpicBranchSync.create({ openKey: syncKey(repo, branch), epicId: context.epic.taskId, projectId: context.projectId, integrationId: context.integration.id, repo, branch, finalBranch, sourceSha: finalSha, targetSha: branchSha, status: "running", holder: newHolder(), by: actorId, startedAt: now, updatedAt: now })
        return doc.toObject()
    } catch (error) {
        if ((error as { code?: number }).code !== 11000) throw error
        const open = await openSync(repo, branch)
        throw busy(open ?? { status: "running", pull: null, branch })
    }
}

async function run(epicId: string, projectId: string, token: string, actorId: string): Promise<SyncResultDto> {
    assertIsolationSupported()
    const context = await loadIntegrated(epicId, projectId)
    const { repo, integration } = context
    const { reconcileSync } = await import("./sync-pull")
    const previous = await openSync(repo, integration.branch)
    if (previous) await reconcileSync(previous)
    const comparison = await readComparison(context).catch(toGithubDomainError)
    // A tentativa anterior pode ter terminado agora; "já atualizada" responde antes do token, que é de outro commit.
    if (comparison.incoming.total === 0) return { outcome: "up_to_date", message: `${comparison.branch} já está atualizada com ${comparison.finalBranch}.`, sync: null }
    const open = await openSync(repo, integration.branch)
    if (open) throw busy(open)
    if (tokenOf(context, comparison) !== token) throw new DomainError(409, "Uma das branches avançou depois da revisão. Confira de novo antes de sincronizar.", BRANCHES_ERROR.changed)

    const doc = await reserve(context, comparison, actorId)
    const { openSyncPull } = await import("./sync-pull")
    try {
        if ((await readBranch(repo, doc.branch)).protected) return await openSyncPull(doc, actorId, "protected")
        const landed = await landOnBranch(doc, { expected: doc.targetSha, sha: doc.sourceSha, message: syncMergeMessage(doc.finalBranch, doc.sourceSha) })
        if (typeof landed === "string") return await openSyncPull(doc, actorId, landed === "conflict" ? "conflict" : "protected")
        await completeSync(doc, actorId, landed.sha)
    } catch (error) {
        if (error instanceof GithubError && error.code === "UNAVAILABLE") {
            const arrived = await containsCommit(repo, doc.sourceSha, doc.branch).catch(() => null)
            // Sem confirmação, a operação fica aberta: a rotina ou o próximo clique perguntam de novo ao GitHub.
            if (!arrived) throw new DomainError(502, "O GitHub não confirmou a sincronização. O Opex confere de novo sozinho; aguarde antes de repetir.", BRANCHES_ERROR.uncertain)
            await completeSync(doc, actorId)
        } else {
            await updateSync(doc, { status: "failed", message: error instanceof Error ? error.message : "Falha inesperada" }, measurable(error))
            await publishEpicUpdated(epicId, "updated")
            return toGithubDomainError(error)
        }
    }
    const saved = await EpicBranchSync.findById(String(doc._id)).lean()
    return { outcome: "synced", message: `${doc.branch} recebeu ${doc.finalBranch}.`, sync: saved ? toSyncDto(saved) : null }
}

export const startSync = (epicId: string, projectId: string, token: string, actorId: string): Promise<SyncResultDto> => measureSyncRequest(() => run(epicId, projectId, token, actorId))
