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
