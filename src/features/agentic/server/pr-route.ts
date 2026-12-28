import type { IAgenticWorkbench } from "@/lib/db/models/Agentic"
import { githubRequest } from "@/features/github/client"
import { prRouteProblem } from "../git-route"
import { repoFromPrUrl } from "../logic"
import type { GithubPullMergeState } from "./pull-merge-state"

/**
 * O PR da mesa lido no GitHub antes de publicar a branch dele ou agir sobre ele (OPE-289): por que não pode seguir, ou
 * `null`. Um push já atualiza o PR, então a conferência vem antes. Mesa sem rota, sem PR ou com PR encerrado não tem o
 * que conferir. Lança quando o GitHub não responde.
 */
export async function currentPrProblem(doc: Pick<IAgenticWorkbench, "gitRoute" | "branch" | "pr">): Promise<string | null> {
    const { gitRoute, pr } = doc
    if (!gitRoute || !pr || pr.state === "merged") return null
    // PR de outro repositório: recusado sem consultar o repositório alheio.
    const foreign = pr.state === "open" ? prRouteProblem(doc, pr.url, null) : null
    if (foreign) return foreign
    const pull = await githubRequest<GithubPullMergeState>(`/repos/${repoFromPrUrl(pr.url) ?? gitRoute.repo}/pulls/${pr.number}`)
    return pull.merged || pull.state === "closed" ? null : prRouteProblem(doc, pr.url, pull)
}
