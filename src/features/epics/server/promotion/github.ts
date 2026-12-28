import { GithubError, githubGraphql, githubPaginate, githubRequest } from "@/features/github/client"
import { COMPARE_PAGES, COMPARE_PAGE_SIZE } from "../../promotion/constants"
import { checkStateOf, commitStatusOf } from "../../promotion/rules"
import type { CommitFact, PromotionCheck, PullFacts } from "../../promotion/types"
import { encodeRef, readBranch } from "../integration/github"

/** Leituras e escritas do GitHub na entrega final do épico (OPE-291). */

interface RawComparison {
    ahead_by: number
    behind_by: number
    total_commits: number
    commits: { sha: string; commit: { message: string }; parents: { sha: string }[] }[]
}

export interface Comparison {
    ahead: number
    behind: number
    commits: CommitFact[]
    partial: boolean
}

/** Commits de `headSha` que `base` (branch ou commit) não tem. */
export async function compareBranches(repo: string, base: string, headSha: string): Promise<Comparison> {
    const commits: CommitFact[] = []
    let first: RawComparison | null = null
    for (let page = 1; page <= COMPARE_PAGES; page++) {
        const read = await githubRequest<RawComparison>(`/repos/${repo}/compare/${encodeRef(base)}...${headSha}?per_page=${COMPARE_PAGE_SIZE}&page=${page}`, { label: "épicos: comparação" })
        first ??= read
        commits.push(...read.commits.map(({ sha, commit, parents }) => ({ sha, message: commit.message, parents: parents.map((parent) => parent.sha) })))
        if (!read.commits.length || commits.length >= read.total_commits) break
    }
    return { ahead: first!.ahead_by, behind: first!.behind_by, commits, partial: commits.length < first!.total_commits }
}

export interface ListedPull {
    number: number
    html_url: string
    state: "open" | "closed"
    merged_at: string | null
    /** Depois do merge, o commit que ele deixou no destino. */
    merge_commit_sha?: string | null
    body: string | null
    updated_at?: string
    head: { ref: string; sha: string }
    base: { ref: string }
}

/** PRs que saem da branch do épico, do mais novo ao mais antigo. */
export const pullsFrom = (repo: string, branch: string): Promise<ListedPull[]> =>
    githubPaginate<ListedPull>(`/repos/${repo}/pulls?${new URLSearchParams({ state: "all", head: `${repo.split("/")[0]}:${branch}`, sort: "created", direction: "desc", per_page: "100" })}`, { label: "épicos: PRs da branch", maxPages: 2 })

/** PRs abertos que entram na branch do épico (entregas ainda em revisão). */
export const pullsInto = (repo: string, branch: string): Promise<ListedPull[]> => githubPaginate<ListedPull>(`/repos/${repo}/pulls?${new URLSearchParams({ state: "open", base: branch, per_page: "100" })}`, { label: "épicos: PRs para a branch", maxPages: 1 })

type RawContext =
    | { __typename: "CheckRun"; name: string; status: string; conclusion: string | null; detailsUrl: string | null; isRequired: boolean }
    | { __typename: "StatusContext"; context: string; state: string; targetUrl: string | null; isRequired: boolean }

interface RawPull {
    number: number
    url: string
    state: "OPEN" | "CLOSED" | "MERGED"
    isDraft: boolean
    headRefName: string
    headRefOid: string
    baseRefName: string
    baseRef: { target: { oid: string } | null } | null
    baseRefOid: string
    mergeable: PullFacts["mergeable"]
    mergeStateStatus: string
    reviewDecision: string | null
    latestOpinionatedReviews: { nodes: ({ state: string } | null)[] } | null
    mergedAt: string | null
    mergeCommit: { oid: string } | null
    commits: { nodes: ({ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (RawContext | null)[] } } | null } } | null)[] }
}

const PULL_QUERY = `query($owner: String!, $name: String!, $number: Int!, $cursor: String) { repository(owner: $owner, name: $name) { mergeCommitAllowed pullRequest(number: $number) {
number url state isDraft headRefName headRefOid baseRefName baseRefOid baseRef { target { oid } } mergeable mergeStateStatus reviewDecision mergedAt mergeCommit { oid }
latestOpinionatedReviews(first: 100, writersOnly: true) { nodes { state } }
commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { __typename
... on CheckRun { name status conclusion detailsUrl isRequired(pullRequestNumber: $number) }
... on StatusContext { context state targetUrl isRequired(pullRequestNumber: $number) } } } } } } }
} } }`

const CHECK_PAGES = 5

const toCheck = (raw: RawContext): PromotionCheck =>
    raw.__typename === "CheckRun"
        ? { name: raw.name, state: checkStateOf(raw.status, raw.conclusion), required: raw.isRequired, url: raw.detailsUrl }
        : { name: raw.context, state: commitStatusOf(raw.state), required: raw.isRequired, url: raw.targetUrl }

/** PR com revisões e verificações do último commit. */
export async function readPull(repo: string, number: number): Promise<PullFacts> {
    const [owner, name] = repo.split("/")
    const checks: PromotionCheck[] = []
    let first: { pull: RawPull; mergeCommitAllowed: boolean } | null = null
    let cursor: string | null = null
    let partial = false
    for (let page = 0; page < CHECK_PAGES; page++) {
        const data: { repository: { mergeCommitAllowed: boolean; pullRequest: RawPull | null } | null } = await githubGraphql(PULL_QUERY, { owner, name, number, cursor }, { label: "épicos: PR final" })
        const pull = data.repository?.pullRequest
        if (!pull) throw new GithubError(`PR ${repo}#${number} não encontrado (ou o token não tem acesso)`, "NOT_FOUND", 404)
        // As verificações são do último commit: se ele mudou entre as páginas, a leitura não descreve commit nenhum.
        if (first && first.pull.headRefOid !== pull.headRefOid) throw new GithubError("O PR recebeu um commit durante a leitura", "UNAVAILABLE", 409)
        first ??= { pull, mergeCommitAllowed: data.repository!.mergeCommitAllowed }
        const contexts = pull.commits.nodes[0]?.commit.statusCheckRollup?.contexts
        checks.push(...(contexts?.nodes ?? []).flatMap((node) => (node ? [toCheck(node)] : [])))
        partial = Boolean(contexts?.pageInfo.hasNextPage)
        cursor = contexts?.pageInfo.endCursor ?? null
        if (!partial || !cursor) break
    }
    const { pull, mergeCommitAllowed } = first!
    const baseProtected = pull.state === "OPEN" && (await readBranch(repo, pull.baseRefName)).protected
    return {
        number: pull.number,
        url: pull.url,
        state: pull.state === "MERGED" ? "merged" : pull.state === "OPEN" ? "open" : "closed",
        draft: pull.isDraft,
        headRef: pull.headRefName,
        headSha: pull.headRefOid,
        baseRef: pull.baseRefName,
        // `baseRefOid` fica no commit de quando o PR foi atualizado; a ponta do destino vem da própria referência.
        baseSha: pull.baseRef?.target?.oid ?? pull.baseRefOid,
        mergeable: pull.mergeable,
        mergeState: pull.mergeStateStatus,
        reviewDecision: pull.reviewDecision,
        changesRequested: (pull.latestOpinionatedReviews?.nodes ?? []).some((review) => review?.state === "CHANGES_REQUESTED"),
        checks,
        checksPartial: partial,
        mergeCommitAllowed,
        baseProtected,
        mergedAt: pull.mergedAt,
        mergeSha: pull.mergeCommit?.oid ?? null,
    }
}

export const createPull = (repo: string, input: { title: string; body: string; head: string; base: string }) => githubRequest<ListedPull>(`/repos/${repo}/pulls`, { method: "POST", body: input, label: "épicos: abrir PR final" })
export const patchPull = (repo: string, number: number, body: { body?: string; state?: "open" }) => githubRequest<ListedPull>(`/repos/${repo}/pulls/${number}`, { method: "PATCH", body, label: "épicos: atualizar PR final" })
export const getPull = (repo: string, number: number) => githubRequest<ListedPull>(`/repos/${repo}/pulls/${number}`, { label: "épicos: texto do PR final" })

/**
 * Merge commit de `headSha` em `target`. O destino vai no pedido: a API de merge do PR usa a base que o PR tiver na hora, que
 * alguém pode ter trocado. O GitHub marca o PR como mergeado sozinho. `null` = o destino já tinha o commit.
 */
export const mergeInto = (repo: string, target: string, headSha: string, message: string) => githubRequest<{ sha: string } | null>(`/repos/${repo}/merges`, { method: "POST", body: { base: target, head: headSha, commit_message: message }, label: "épicos: merge final" })

export const ZERO_SHA = "0".repeat(40)

/** Id do repositório no GraphQL, exigido por `deleteBranchAt`. */
export async function repositoryNodeId(repo: string): Promise<string> {
    const [owner, name] = repo.split("/")
    const data = await githubGraphql<{ repository: { id: string } | null }>("query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }", { owner, name }, { label: "épicos: repositório" })
    if (!data.repository) throw new GithubError(`Repositório ${repo} não encontrado (ou o token não tem acesso)`, "NOT_FOUND", 404)
    return data.repository.id
}

/** Move ou apaga referências, todas ou nenhuma, só se cada uma ainda estiver em `beforeOid`. Nunca força. */
export async function updateRefs(repositoryId: string, updates: readonly { name: string; beforeOid: string; afterOid: string }[], label: string): Promise<void> {
    let refusal: string | null = null
    // A mutação recusada pode vir com `data: { updateRefs: null }`, que o cliente trata como resposta parcial.
    await githubGraphql(
        "mutation($repository: ID!, $updates: [RefUpdate!]!) { updateRefs(input: { repositoryId: $repository, refUpdates: $updates }) { clientMutationId } }",
        { repository: repositoryId, updates },
        { label, onErrors: (errors) => void (refusal = errors[0]?.message ?? "recusado") },
    )
    if (refusal) throw new GithubError(`O GitHub recusou: ${refusal}`, "REJECTED", 422)
}

/** Apaga a branch só se a ponta ainda for `sha`: um commit que chegou no último instante não se perde. */
export const deleteBranchAt = (repositoryId: string, branch: string, sha: string): Promise<void> => updateRefs(repositoryId, [{ name: `refs/heads/${branch}`, beforeOid: sha, afterOid: ZERO_SHA }], "épicos: apagar branch")
