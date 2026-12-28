import { matchesTaskCode } from "../delivery-proof"
import { EXTRAS_SHOWN } from "./constants"
import type { CommitFact, ComparisonSummary } from "./types"

/** De quem é cada commit que o destino ainda não tem (OPE-291). Módulo puro. */

export interface CommitOwner {
    taskId: string
    code: string
    /** Commits de merge dos PRs da tarefa na branch do épico. */
    mergeShas: readonly string[]
}

const subjectOf = (message: string) => message.split("\n", 1)[0]!.trim()

function reachable(from: readonly string[], commits: ReadonlyMap<string, CommitFact>): Set<string> {
    const seen = new Set<string>()
    const queue = [...from]
    while (queue.length) {
        const commit = commits.get(queue.pop()!)
        if (!commit || seen.has(commit.sha)) continue
        seen.add(commit.sha)
        queue.push(...commit.parents)
    }
    return seen
}

/**
 * Um merge leva tudo o que entrou pelo outro lado dele. Squash é um commit só; no rebase, o PR guarda o último commit, e os
 * demais são reconhecidos pelo código da tarefa no título. O que sobra é diferença extra.
 */
export function attributeCommits(list: readonly CommitFact[], owners: readonly CommitOwner[]): Pick<ComparisonSummary, "byTask" | "syncs" | "extras" | "extraCount"> {
    const commits = new Map(list.map((commit) => [commit.sha, commit]))
    const ownerOf = new Map<string, string>()
    const claim = (sha: string, taskId: string) => void (ownerOf.has(sha) || ownerOf.set(sha, taskId))
    for (const { taskId, mergeShas } of owners) {
        for (const sha of mergeShas) {
            const merge = commits.get(sha)
            if (!merge) continue
            const before = reachable(merge.parents.slice(0, 1), commits)
            claim(sha, taskId)
            for (const own of reachable(merge.parents.slice(1), commits)) if (!before.has(own)) claim(own, taskId)
        }
    }
    let syncs = 0
    const byTask: Record<string, number> = {}
    const extras: ComparisonSummary["extras"] = []
    for (const commit of list) {
        const subject = subjectOf(commit.message)
        const taskId = ownerOf.get(commit.sha) ?? owners.find((owner) => matchesTaskCode(subject, owner.code))?.taskId
        if (taskId) byTask[taskId] = (byTask[taskId] ?? 0) + 1
        // O outro lado do merge não aparece na comparação: já estava no destino.
        else if (commit.parents.length > 1 && commit.parents.slice(1).every((sha) => !commits.has(sha))) syncs++
        else extras.push({ sha: commit.sha, subject })
    }
    return { byTask, syncs, extras: extras.slice(0, EXTRAS_SHOWN), extraCount: extras.length }
}
