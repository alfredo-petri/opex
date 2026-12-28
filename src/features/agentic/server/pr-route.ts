import { assertIsolationSupported } from "@/features/epics/server/integration/compatibility"
import type { IAgenticWorkbench } from "@/lib/db/models/Agentic"
import { githubRequest } from "@/features/github/client"
import { prRouteProblem } from "../git-route"
import { repoFromPrUrl } from "../logic"
import type { GithubPullMergeState } from "./pull-merge-state"

/**
 * O PR da mesa lido no GitHub antes de publicar a branch dele ou agir sobre ele (OPE-289): por que não pode seguir, ou
 * `null`. Um push atualiza também PRs ainda não vinculados. Lança quando o GitHub não responde.
 */
export async function currentPrProblem(doc: Pick<IAgenticWorkbench, "gitRoute" | "branch" | "pr">): Promise<string | null> {
    const { gitRoute, pr } = doc
    if (!gitRoute) return null
    if (gitRoute.mode === "isolated") assertIsolationSupported()
    // PR de outro repositório: recusado sem consultar o repositório alheio.
    const foreign = pr?.state === "open" ? prRouteProblem(doc, pr.url, null) : null
    if (foreign) return foreign
    if (pr && pr.state !== "merged") {
        const pull = await githubRequest<GithubPullMergeState>(`/repos/${repoFromPrUrl(pr.url) ?? gitRoute.repo}/pulls/${pr.number}`)
        const problem = pull.merged || pull.state === "closed" ? null : prRouteProblem(doc, pr.url, pull)
        if (problem) return problem
    }
    if (!doc.branch) return "A mesa ainda não definiu a branch de origem."
    const head = encodeURIComponent(`${gitRoute.repo.split("/")[0]}:${doc.branch}`)
    for (let page = 1; ; page++) {
        const pulls = await githubRequest<{ html_url: string; base: { ref: string }; head: { ref: string } }[]>(`/repos/${gitRoute.repo}/pulls?state=open&head=${head}&per_page=100&page=${page}`)
        for (const pull of pulls) {
            if (!pull.base?.ref || !pull.head?.ref) return "Não foi possível conferir as branches do PR."
            const problem = prRouteProblem(doc, pull.html_url, pull)
            if (problem) return problem
        }
        if (pulls.length < 100) return null
    }
}
