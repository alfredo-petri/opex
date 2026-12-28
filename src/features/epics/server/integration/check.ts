import { Epic, type IEpicIntegration, type IIntegrationCheck, type IntegrationCheckStatus } from "@/lib/db/models/Epic"
import { GithubError } from "@/features/github/client"
import { errorMessage } from "@/features/github/server/errors"
import { branchHead, containsCommit, isNotFound, readRepository } from "./github"

/** Conferência da branch de integração no GitHub (OPE-289). Falha nunca vira outra rota: vira motivo, com o que fazer. */

const statusOf = (error: unknown): IntegrationCheckStatus => (error instanceof GithubError && ["NOT_CONFIGURED", "UNAUTHENTICATED", "FORBIDDEN", "NOT_FOUND"].includes(error.code) ? "no_access" : "unavailable")

/** `cause`: o erro do GitHub que impediu a conferência; não é gravado. */
export interface BranchCheck extends IIntegrationCheck {
    cause?: unknown
}

/** `knownHead`: último commit visto na branch. Ele precisa continuar no histórico dela. */
export async function checkBranch(repo: string, branch: string, knownHead: string | null): Promise<BranchCheck> {
    const result = (status: IntegrationCheckStatus, message: string | null, headSha = knownHead): IIntegrationCheck => ({ status, message, headSha, checkedAt: new Date() })
    const failure = (error: unknown): BranchCheck => {
        const status = statusOf(error)
        const check = result(status, status === "no_access" ? `O token do GitHub não tem acesso a ${repo}: ${errorMessage(error)}` : `Não foi possível conferir ${branch} em ${repo}: ${errorMessage(error)}. O Opex tenta de novo sozinho.`)
        return { ...check, cause: error }
    }
    let head: string
    try {
        head = await branchHead(repo, branch)
    } catch (error) {
        if (!isNotFound(error)) return failure(error)
        try {
            // Repositório sem acesso também responde 404.
            await readRepository(repo)
        } catch (denied) {
            return failure(denied)
        }
        return result("missing", `A branch ${branch} não existe mais em ${repo}. Restaure-a no GitHub ou troque a branch nas configurações do épico.`)
    }
    if (!knownHead || knownHead === head) return result("ok", null, head)
    try {
        if (await containsCommit(repo, knownHead, head)) return result("ok", null, head)
    } catch (error) {
        return failure(error)
    }
    return result("rewritten", `A branch ${branch} foi recriada ou teve o histórico reescrito: o commit ${knownHead.slice(0, 7)} não faz mais parte dela. Restaure o commit no GitHub ou escolha a branch de novo nas configurações do épico.`)
}

/** Confere e grava o resultado. O último commit conhecido só avança com a branch em ordem. */
export async function checkIntegration(epicId: string, integration: IEpicIntegration, known: IIntegrationCheck | null | undefined): Promise<BranchCheck> {
    const { cause, ...check } = await checkBranch(integration.repo, integration.branch, known?.headSha ?? null)
    await Epic.updateOne({ taskId: epicId }, { $set: { [`integrationChecks.${integration.id}`]: check } })
    return { ...check, cause }
}
