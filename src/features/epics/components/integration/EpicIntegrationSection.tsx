"use client"

import { useState } from "react"
import { AnimatePresence, motion } from "framer-motion"
import { Loader2, Pencil, RefreshCw, RotateCw } from "lucide-react"
import { listItem } from "@/components/motion/presets"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ReasonButton } from "@/components/ui/reason-button"
import { Skeleton } from "@/components/ui/skeleton"
import { formatDateTime } from "@/features/tasks/format"
import { CHECK_LABELS } from "../../integration/constants"
import type { EpicRepoIntegrationDto, IntegrationDto } from "../../integration/types"
import { useEpicIntegrations, useIntegrationMutations } from "../../hooks/useEpicIntegrations"
import { CodeRoute } from "./CodeRoute"
import { INTEGRATION_ROW, INTEGRATION_ROW_ACTIONS } from "./integration-layout"
import { IntegrationDialog } from "./IntegrationDialog"

function stateLabel(integration: IntegrationDto | null): string {
    if (!integration) return "Herda da central"
    if (integration.state === "creating") return integration.unresolved ? "Criação não confirmada" : "Criando a branch"
    return integration.check && integration.check.status !== "ok" ? CHECK_LABELS[integration.check.status] : "Branch do épico"
}

function RepoRow({ epicId, repo, editable, onEdit }: { epicId: string; repo: EpicRepoIntegrationDto; editable: boolean; onEdit: () => void }) {
    const { check } = useIntegrationMutations(epicId, repo.projectId)
    const { integration } = repo
    const blocked = !editable ? "Só um épico ativo muda de branch" : !repo.central ? "O projeto não tem central de desenvolvimento" : null
    return (
        <motion.li variants={listItem} initial="hidden" animate="visible" className={INTEGRATION_ROW}>
            <div className="min-w-0 space-y-1">
                <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    <span className="min-w-0 break-words">{repo.projectName}</span>
                    <Badge variant={repo.impediment ? "destructive" : integration ? "default" : "secondary"}>{stateLabel(integration)}</Badge>
                </p>
                {repo.route && <CodeRoute route={repo.route} className="text-muted-foreground" />}
                {repo.impediment && (
                    <p role="alert" className="break-words text-xs text-warning">
                        {repo.impediment}
                    </p>
                )}
                {repo.notice && <p className="text-xs text-muted-foreground">{repo.notice}</p>}
                {integration?.check && <p className="text-xs text-muted-foreground">Conferida no GitHub em {formatDateTime(integration.check.checkedAt)}</p>}
            </div>
            <div className={INTEGRATION_ROW_ACTIONS}>
                {integration && editable && (
                    <Button type="button" variant="ghost" size="sm" aria-label={`Conferir a branch de ${repo.projectName}`} disabled={check.isPending} onClick={() => check.mutate()}>
                        {check.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />} Conferir
                    </Button>
                )}
                <ReasonButton variant="outline" size="sm" disabledReason={blocked} buttonProps={{ "aria-label": `Alterar a branch de ${repo.projectName}` }} onClick={onEdit}>
                    <Pencil aria-hidden /> Alterar
                </ReasonButton>
            </div>
        </motion.li>
    )
}

export function IntegrationSkeleton() {
    return (
        <div role="status" aria-label="Carregando as branches" className={INTEGRATION_ROW}>
            <div className="flex-1 space-y-1.5">
                <Skeleton className="h-5 w-40" />
                <Skeleton className="h-4 w-full" />
            </div>
            <div className={INTEGRATION_ROW_ACTIONS}>
                <Skeleton className="h-8 w-24" />
            </div>
        </div>
    )
}

/** Branch de integração de cada repositório do épico. Cada mudança é gravada na hora, fora do Salvar do diálogo. */
export function EpicIntegrationSection({ epicId }: { epicId: string }) {
    const query = useEpicIntegrations(epicId)
    const [editing, setEditing] = useState<string | null>(null)
    const { data } = query
    const target = data?.repos.find((repo) => repo.projectId === editing) ?? null
    return (
        <section aria-labelledby="epic-integration-title" className="space-y-2">
            <div className="space-y-1">
                <h3 id="epic-integration-title" className="text-xs font-semibold">
                    Branch de cada repositório
                </h3>
                <p className="text-xs text-muted-foreground">De onde saem as próximas mesas e para onde vão os PRs delas. A mudança é aplicada na confirmação, sem depender do Salvar, e não afeta mesas abertas.</p>
            </div>
            {query.isLoading ? (
                <IntegrationSkeleton />
            ) : !data ? (
                <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-warning">
                    Não foi possível carregar as branches do épico.
                    <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
                        <RotateCw aria-hidden /> Tentar novamente
                    </Button>
                </div>
            ) : data.repos.length ? (
                <ul className="space-y-2">
                    {data.repos.map((repo) => (
                        <RepoRow key={repo.projectId} epicId={epicId} repo={repo} editable={data.editable} onEdit={() => setEditing(repo.projectId)} />
                    ))}
                </ul>
            ) : (
                <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">Adicione tarefas ao épico para escolher a branch do repositório delas.</p>
            )}
            <AnimatePresence>{target && <IntegrationDialog key={target.projectId} epicId={epicId} repo={target} onClose={() => setEditing(null)} />}</AnimatePresence>
        </section>
    )
}
