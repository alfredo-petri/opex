import { GithubError, githubPaginate, githubRequest } from "@/features/github/client"

/** Consultas de branches e commits no GitHub para a branch de integração (OPE-289). */

export const encodeRef = (ref: string) => ref.split("/").map(encodeURIComponent).join("/")

export const isNotFound = (error: unknown): boolean => error instanceof GithubError && error.code === "NOT_FOUND"

/** Commit na ponta da branch. A referência exata, e não `/branches/<nome>`, que segue a branch renomeada. */
export async function branchHead(repo: string, branch: string): Promise<string> {
    const ref = await githubRequest<{ object: { sha: string } }>(`/repos/${repo}/git/ref/heads/${encodeRef(branch)}`, { label: "épicos: branch" })
    return ref.object.sha
}

/** O commit faz parte do histórico de `head` (branch ou commit)? Commit que o GitHub não conhece não faz. */
export async function containsCommit(repo: string, sha: string, head: string): Promise<boolean> {
    if (sha === head) return true
    try {
        const { status } = await githubRequest<{ status: string }>(`/repos/${repo}/compare/${sha}...${encodeRef(head)}?per_page=1`, { label: "épicos: commit na branch" })
        return status === "ahead" || status === "identical"
    } catch (error) {
        if (isNotFound(error)) {
            await readRepository(repo)
            return false
        }
        throw error
    }
}

export const createBranch = (repo: string, branch: string, sha: string) => githubRequest(`/repos/${repo}/git/refs`, { method: "POST", body: { ref: `refs/heads/${branch}`, sha }, label: "épicos: criar branch" })

export interface GithubBranch {
    name: string
    protected: boolean
}

export const BRANCH_PAGES = 10
export const listBranches = (repo: string) => githubPaginate<GithubBranch>(`/repos/${repo}/branches?per_page=100`, { label: "épicos: branches", maxPages: BRANCH_PAGES })

export interface RepositoryInfo {
    default_branch: string
    /** Permissões do token no repositório. */
    permissions?: { push?: boolean }
}

export const readRepository = (repo: string) => githubRequest<RepositoryInfo>(`/repos/${repo}`, { label: "épicos: repositório" })

/** A proteção aparece na própria branch, sem exigir permissão de administrador. */
export const readBranch = (repo: string, branch: string) => githubRequest<GithubBranch>(`/repos/${repo}/branches/${encodeRef(branch)}`, { label: "épicos: proteção da branch" })

export interface GithubMergedPull {
    number: number
    html_url: string
    merged_at: string | null
    head: { sha: string }
}

/** PRs mergeados de `head` para `base`; a consulta continua valendo depois de a branch ser apagada. */
export async function mergedPulls(repo: string, head: string, base: string): Promise<GithubMergedPull[]> {
    const query = new URLSearchParams({ state: "closed", head: `${repo.split("/")[0]}:${head}`, base, per_page: "100" })
    return (await githubPaginate<GithubMergedPull>(`/repos/${repo}/pulls?${query}`, { label: "épicos: PRs da integração", maxPages: 3 })).filter((pull) => pull.merged_at)
}

export interface GithubCompare {
    status: "ahead" | "behind" | "identical" | "diverged"
    ahead_by: number
    total_commits: number
    commits: { sha: string; html_url: string; commit: { message: string; author: { name?: string; date?: string } | null } }[]
}

/** Commits de `head` que `base` não tem. */
export const compareCommits = (repo: string, base: string, head: string) => githubRequest<GithubCompare>(`/repos/${repo}/compare/${encodeRef(base)}...${encodeRef(head)}?per_page=100`, { label: "épicos: comparar branches" })

/** Merge no servidor do GitHub: nunca reescreve `base`. `null` = o commit já estava nela. */
export async function mergeCommit(repo: string, base: string, sha: string, message: string): Promise<string | null> {
    const merged = await githubRequest<{ sha: string } | null>(`/repos/${repo}/merges`, { method: "POST", body: { base, head: sha, commit_message: message }, label: "épicos: sincronizar branch" })
    return merged?.sha ?? null
}

export interface GithubPull {
    number: number
    html_url: string
    state: "open" | "closed"
    merged: boolean
    /** `null` = o GitHub ainda está calculando. */
    mergeable: boolean | null
    head: { sha: string; ref: string }
}

export const createPull = (repo: string, input: { title: string; body: string; head: string; base: string }) => githubRequest<GithubPull>(`/repos/${repo}/pulls`, { method: "POST", body: input, label: "épicos: abrir PR da sincronização" })

export const readPull = (repo: string, number: number) => githubRequest<GithubPull>(`/repos/${repo}/pulls/${number}`, { label: "épicos: PR da sincronização" })

/** PR aberto que sai de `head` para `base`. */
export async function openPull(repo: string, head: string, base: string): Promise<GithubPull | null> {
    const query = new URLSearchParams({ state: "open", head: `${repo.split("/")[0]}:${head}`, base })
    return (await githubRequest<GithubPull[]>(`/repos/${repo}/pulls?${query}`, { label: "épicos: PR da sincronização" }))[0] ?? null
}

/** Sempre com merge commit e só se a ponta do PR ainda for a conferida. */
export const mergePull = (repo: string, number: number, sha: string) => githubRequest<{ sha: string }>(`/repos/${repo}/pulls/${number}/merge`, { method: "PUT", body: { sha, merge_method: "merge" }, label: "épicos: concluir sincronização" })

export const closePull = (repo: string, number: number) => githubRequest(`/repos/${repo}/pulls/${number}`, { method: "PATCH", body: { state: "closed" }, label: "épicos: fechar PR da sincronização" })

export const deleteBranch = (repo: string, branch: string) => githubRequest(`/repos/${repo}/git/refs/heads/${encodeRef(branch)}`, { method: "DELETE", label: "épicos: apagar branch auxiliar" })

/** Apaga uma branch auxiliar do Opex só quando nada se perde: o conteúdo dela já está em `target` ou é o próprio `source`. */
export async function removeHelperBranch(repo: string, helper: string, target: string, source: string | null = null): Promise<boolean> {
    const head = await branchHead(repo, helper).catch((error: unknown) => (isNotFound(error) ? null : Promise.reject(error)))
    if (!head) return true
    if (head !== source && !(await containsCommit(repo, head, target))) return false
    await deleteBranch(repo, helper)
    return true
}
