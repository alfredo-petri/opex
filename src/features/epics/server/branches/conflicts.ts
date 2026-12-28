import { loggerFor } from "@/lib/logger"
import { AgenticCentral } from "@/lib/db/models/Agentic"
import { parseCentralConfig } from "@/features/agentic/logic"
import { runOnHost } from "@/features/local-docker/server/shell"
import { hostPath } from "../environment/commands"

const log = loggerFor({ module: "epics-branches" })

/** `git merge-tree` calcula o merge só com objetos: não toca em nenhum worktree nem branch. */
export const conflictsCommand = (directory: string, branchSha: string, finalSha: string) =>
    `cd ${hostPath(directory)} && git fetch --quiet --no-tags origin ${branchSha} ${finalSha} && { git -c core.quotePath=false merge-tree --write-tree --name-only --no-messages ${branchSha} ${finalSha}; code=$?; echo "opex-merge-tree=$code"; }`

/** Saída do comando → arquivos em conflito; `null` = resposta que não dá para ler. */
export function parseConflicts(output: string): string[] | null {
    const lines = output.split("\n").map((line) => line.trimEnd())
    const code = /^opex-merge-tree=(\d+)$/.exec(lines.findLast((line) => line.startsWith("opex-merge-tree=")) ?? "")?.[1]
    if (code === "0") return []
    if (code !== "1") return null
    const tree = lines.findIndex((line) => /^[a-f0-9]{40,64}$/.test(line))
    if (tree < 0) return null
    return [...new Set(lines.slice(tree + 1).filter((line) => line && !line.startsWith("opex-merge-tree=")))]
}

/** Arquivos em conflito entre a branch do épico e o destino final. A API do GitHub não os informa; `null` = o servidor não respondeu. */
export async function listConflicts(projectId: string, branchSha: string, finalSha: string): Promise<string[] | null> {
    if (![branchSha, finalSha].every((sha) => /^[a-f0-9]{40}$/.test(sha))) return null
    try {
        const central = await AgenticCentral.findOne({ projectId }).select({ config: 1 }).lean()
        if (!central) return null
        const { exitCode, output } = await runOnHost(conflictsCommand(parseCentralConfig(central.config).sessionDirectory, branchSha, finalSha), 60_000)
        return exitCode === 0 ? parseConflicts(output) : null
    } catch (error) {
        log.warn({ reason: error instanceof Error ? error.name : "unknown" }, "[epics] Arquivos em conflito não lidos no servidor")
        return null
    }
}
