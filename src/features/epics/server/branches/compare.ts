import { DomainError } from "@/lib/api/route"
import { AgenticWorkbench } from "@/lib/db/models/Agentic"
import type { IEpicIntegration } from "@/lib/db/models/Epic"
import { telemetry } from "@/lib/telemetry/server"
import { toGithubDomainError } from "@/features/github/server/errors"
import { BRANCHES_ERROR } from "../../branches/rules"
import type { BranchComparisonDto, BranchDifferenceDto } from "../../branches/types"
import { integrationConflict } from "../../integration/rules"
import { branchHead, compareCommits, type GithubCompare } from "../integration/github"
import { loadRepo, type RepoContext } from "../integration/service"

export interface SyncContext extends RepoContext {
    integration: IEpicIntegration
}

/** Repositório do épico com branch própria em vigor. */
export async function loadIntegrated(epicId: string, projectId: string): Promise<SyncContext> {
    const context = await loadRepo(epicId, projectId)
    if (context.current?.state !== "active") throw new DomainError(409, "Este repositório não tem branch própria do épico", BRANCHES_ERROR.notFound)
    const conflict = integrationConflict(context.current, context.repo, context.git)
    if (conflict) throw new DomainError(409, conflict, BRANCHES_ERROR.blocked)
    return { ...context, integration: context.current }
}

const toDifference = ({ total_commits: total, commits }: GithubCompare): BranchDifferenceDto => ({
    total,
    // O GitHub devolve do mais antigo para o mais novo.
    commits: commits.map(({ sha, html_url: url, commit }) => ({ sha, title: commit.message.split("\n")[0]!.slice(0, 200), author: commit.author?.name ?? null, at: commit.author?.date ?? null, url })).reverse(),
    partial: commits.length < total,
})

/** Compara pelos commits lidos, e não pelos nomes: as duas listas são do mesmo instante. */
export async function readComparison({ repo, integration, git }: SyncContext): Promise<BranchComparisonDto> {
    const finalBranch = git.prTargetBranch
    const [branchSha, finalSha] = await Promise.all([branchHead(repo, integration.branch), branchHead(repo, finalBranch)])
    const [incoming, outgoing] = await Promise.all([compareCommits(repo, branchSha, finalSha), compareCommits(repo, finalSha, branchSha)])
    return { repo, branch: integration.branch, finalBranch, branchSha, finalSha, incoming: toDifference(incoming), outgoing: toDifference(outgoing), comparedAt: new Date().toISOString() }
}

export const compareBranches = (epicId: string, projectId: string): Promise<BranchComparisonDto> => telemetry.measure("epics.branches.compare", async () => readComparison(await loadIntegrated(epicId, projectId)).catch(toGithubDomainError))

/** Mesas abertas que saem da branch do épico, de qualquer épico que a use. */
export async function workbenchesOn(repo: string, branch: string): Promise<string[]> {
    return (await AgenticWorkbench.find({ "gitRoute.repo": repo, "gitRoute.base": branch, stage: { $ne: "done" } }).select({ taskCode: 1 }).lean()).map((doc) => doc.taskCode)
}
