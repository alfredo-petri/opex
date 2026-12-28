"use client"

import { GitBranch, RotateCw } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { routeText, type GitRouteDto } from "@/features/agentic/git-route"
import { cn } from "@/lib/utils"
import { useStartRoute } from "../../hooks/useEpicIntegrations"

/** De onde sai o código e para onde vai o PR: `epic/x → PR para epic/x → final: main`. */
export function CodeRoute({ route, className }: { route: GitRouteDto; className?: string }) {
    return (
        <span className={cn("inline-flex min-w-0 items-start gap-1 font-mono text-xs", className)}>
            <GitBranch className="mt-0.5 h-3 w-3 shrink-0" aria-hidden /> <span className="min-w-0 break-words">{routeText(route)}</span>
        </span>
    )
}

/** Enquanto a rota não chega: carregando, ou a falha com "Tentar novamente". */
function RoutePending({ failed, retrying, onRetry }: { failed: boolean; retrying: boolean; onRetry: () => void }) {
    if (!failed || retrying)
        return (
            <span role="status" aria-label="Carregando de onde sai o código" className="block">
                <Skeleton className="h-4 w-56 max-w-full" />
            </span>
        )
    return (
        <span role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            Não foi possível carregar de onde sai o código.
            <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                <RotateCw aria-hidden /> Tentar novamente
            </Button>
        </span>
    )
}

/** Rota da próxima mesa de um repositório do épico, com o que a impede de abrir. */
export function EpicNextRoute({ epicId, projectId, className }: { epicId: string; projectId: string; className?: string }) {
    const { repos, block, failed, retrying, retry } = useStartRoute(epicId, [projectId])
    if (block) return <RoutePending failed={failed} retrying={retrying} onRetry={retry} />
    const repo = repos[0]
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
    const { repos, block, failed, retrying, retry } = useStartRoute(epicId, projectIds)
    const shown = repos.filter((repo) => repo.route)
    if (block)
        return (
            <div className="rounded-md border p-3">
                <RoutePending failed={failed} retrying={retrying} onRetry={retry} />
            </div>
        )
    if (!shown.length) return null
    return (
        <ul aria-label="Branches usadas" className="space-y-2 rounded-md border p-3">
            {shown.map((repo) => (
                <li key={repo.projectId} className="space-y-1 text-sm">
                    <p className="font-medium">{repo.projectName}</p>
                    <EpicNextRoute epicId={epicId} projectId={repo.projectId} className="text-muted-foreground" />
                </li>
            ))}
        </ul>
    )
}
