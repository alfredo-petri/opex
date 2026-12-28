"use client"

import { GitBranch } from "lucide-react"
import { routeText, type GitRouteDto } from "@/features/agentic/git-route"
import { cn } from "@/lib/utils"
import { useEpicIntegrations } from "../../hooks/useEpicIntegrations"

/** De onde sai o código e para onde vai o PR: `epic/x → PR para epic/x → final: main`. */
export function CodeRoute({ route, className }: { route: GitRouteDto; className?: string }) {
    return (
        <span className={cn("inline-flex min-w-0 items-start gap-1 font-mono text-xs", className)}>
            <GitBranch className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{routeText(route)}</span>
        </span>
    )
}

/** Rota da próxima mesa de um repositório do épico, com o que a impede de abrir. */
export function EpicNextRoute({ epicId, projectId, className }: { epicId: string; projectId: string; className?: string }) {
    const repo = useEpicIntegrations(epicId).data?.repos.find((item) => item.projectId === projectId)
    if (!repo?.route) return null
    return (
        <span className={cn("flex min-w-0 flex-col gap-1", className)}>
            <CodeRoute route={repo.route} />
            {repo.impediment && (
                <span role="alert" className="text-xs text-warning">
                    {repo.impediment}
                </span>
            )}
        </span>
    )
}

/** Rotas dos repositórios que vão abrir mesa, para os diálogos de início. */
export function EpicRouteList({ epicId, projectIds }: { epicId: string; projectIds: readonly string[] }) {
    const repos = useEpicIntegrations(epicId).data?.repos.filter((repo) => repo.route && projectIds.includes(repo.projectId)) ?? []
    if (!repos.length) return null
    return (
        <ul aria-label="Branches usadas" className="space-y-2 rounded-md border p-3">
            {repos.map((repo) => (
                <li key={repo.projectId} className="space-y-1 text-sm">
                    <p className="font-medium">{repo.projectName}</p>
                    <EpicNextRoute epicId={epicId} projectId={repo.projectId} className="text-muted-foreground" />
                </li>
            ))}
        </ul>
    )
}
