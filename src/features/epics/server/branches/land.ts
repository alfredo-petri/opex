import { DomainError } from "@/lib/api/route"
import { loggerFor } from "@/lib/logger"
import type { IEpicBranchSync } from "@/lib/db/models/EpicBranches"
import { GithubError } from "@/features/github/client"
import { BRANCHES_ERROR, syncMergeBranch } from "../../branches/rules"
import { assertHeld, heldByOther } from "./claim"
import { branchHead, containsCommit, createBranch, deleteBranch, isNotFound, mergeCommit } from "../integration/github"
import { repositoryNodeId, updateRefs, ZERO_SHA } from "../promotion/github"

/**
 * Leva um commit à branch do épico (OPE-290) só se a ponta dela ainda for a conferida. A API de merge do GitHub não aceita
 * a ponta esperada, e a do PR usa a base que ele tiver na hora: o merge é montado numa branch auxiliar, e a do épico, que
 * vai pelo nome no pedido, avança por uma troca condicionada. A auxiliar faz parte da troca: apagá-la invalida um pedido
 * que já saiu, e é assim que o cancelamento impede uma conclusão atrasada de gravar.
 */

const log = loggerFor({ module: "epics-branches" })

/** `conflict` = o merge não é automático; `refused` = a ponta é a mesma, mas o GitHub não deixa gravar direto na branch. */
export type Landing = { sha: string } | "conflict" | "refused"

const headOf = (repo: string, branch: string) => branchHead(repo, branch).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
const isUnavailable = (error: unknown) => error instanceof GithubError && error.code === "UNAVAILABLE"
const isRejected = (error: unknown): error is GithubError => error instanceof GithubError && (error.status === 409 || error.status === 422 || error.status === 403)

/** A auxiliar do merge só tem o que o GitHub montou sozinho: apagá-la nunca perde trabalho. */
export async function dropMergeBranch({ _id, repo }: Pick<IEpicBranchSync, "_id" | "repo">): Promise<void> {
    const helper = syncMergeBranch(String(_id))
    if (await headOf(repo, helper)) await deleteBranch(repo, helper)
}

async function cleanMergeBranch(doc: IEpicBranchSync): Promise<void> {
    try {
        // Se outro pedido assumiu a operação, a auxiliar agora é dele.
        if (!(await heldByOther(doc))) await dropMergeBranch(doc)
    } catch (error) {
        log.warn({ reason: error instanceof Error ? error.name : "unknown", epicId: doc.epicId }, "[epics] Branch auxiliar do merge não removida")
    }
}

async function mergeOnHelper(repo: string, helper: string, expected: string, sha: string, message: string): Promise<string | "conflict"> {
    // Sobra de uma tentativa interrompida desta mesma operação.
    const left = await headOf(repo, helper)
    if (left && left !== expected) await deleteBranch(repo, helper)
    if (left !== expected) await createBranch(repo, helper, expected)
    try {
        return (await mergeCommit(repo, helper, sha, message)) ?? expected
    } catch (error) {
        if (error instanceof GithubError && error.status === 409) return "conflict"
        // Resposta perdida: a ponta da auxiliar diz se o merge foi feito.
        const head = isUnavailable(error) ? await headOf(repo, helper).catch(() => null) : null
        if (head && head !== expected) return head
        throw error
    }
}

export async function landOnBranch(doc: IEpicBranchSync, { expected, sha, message }: { expected: string; sha: string; message: string }): Promise<Landing> {
    const { repo, branch } = doc
    const helper = syncMergeBranch(String(doc._id))
    let moved = false
    try {
        const merged = await mergeOnHelper(repo, helper, expected, sha, message).catch(async (error: unknown) => {
            // Sem a posse, a auxiliar pode ter sido apagada por quem assumiu: o motivo é esse, e não o erro do GitHub.
            await assertHeld(doc)
            throw error
        })
        if (merged === "conflict") return "conflict"
        const repository = await repositoryNodeId(repo)
        // Depois de a auxiliar existir: quem assumir daqui em diante a apaga, e a troca abaixo deixa de valer.
        await assertHeld(doc)
        try {
            await updateRefs(
                repository,
                [
                    { name: `refs/heads/${branch}`, beforeOid: expected, afterOid: merged },
                    { name: `refs/heads/${helper}`, beforeOid: merged, afterOid: ZERO_SHA },
                ],
                "épicos: avançar branch do épico",
            )
        } catch (error) {
            if (isUnavailable(error)) {
                if (!(await containsCommit(repo, merged, branch).catch(() => false))) throw error
            } else {
                if (!isRejected(error)) throw error
                await assertHeld(doc)
                if ((await branchHead(repo, branch)) === expected) return "refused"
                throw new DomainError(409, `${branch} recebeu commits depois da conferência. Nada foi gravado: confira de novo.`, BRANCHES_ERROR.changed)
            }
        }
        moved = true
        return { sha: merged }
    } finally {
        if (!moved) await cleanMergeBranch(doc)
    }
}
