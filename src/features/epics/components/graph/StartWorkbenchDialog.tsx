"use client"

import { useState } from "react"
import Link from "next/link"
import { Loader2, Play } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { ReasonButton } from "@/components/ui/reason-button"
import { apiErrorCode, apiErrorMessage } from "@/lib/api"
import { StartWorkbenchModelSettings } from "@/features/agentic/components/workbench/StartWorkbenchModelSettings"
import { AGENTIC_CENTRALS_HREF, workbenchPath, type WorkbenchModelRole } from "@/features/agentic/constants"
import { useAgenticSettings, useCentrals, useStartWorkbench } from "@/features/agentic/hooks/useAgentic"
import { resolveCentralColumns, resolveCentralFlow, type ModelOverride } from "@/features/agentic/logic"
import { TASK_AGENTIC_FLOW_LABELS } from "@/features/tasks/constants"
import { useMoveTask, useTaskDetail } from "@/features/tasks/hooks/useTasks"
import { blockedMessage } from "../../constants"
import type { GraphNodeDto } from "../../graph/types"
import { useStartRoute } from "../../hooks/useEpicIntegrations"
import { EpicNextRoute } from "../integration/CodeRoute"
import { PanelField } from "./panel/PanelFields"

interface StartWorkbenchDialogProps {
    epicId: string
    node: GraphNodeDto & { task: NonNullable<GraphNodeDto["task"]> }
    onClose: () => void
}

/** Confirmação curta antes de abrir a mesa: central, fluxo e modelo. Sem vaga, oferece a fila da central. */
export function StartWorkbenchDialog({ epicId, node, onClose }: StartWorkbenchDialogProps) {
    const { task } = node
    const centrals = useCentrals()
    const settings = useAgenticSettings()
    const detail = useTaskDetail(task.id)
    const start = useStartWorkbench()
    const move = useMoveTask()
    const [modelOverrides, setModelOverrides] = useState<Partial<Record<WorkbenchModelRole, ModelOverride>>>({})
    const central = centrals.data?.find((item) => item.projectId === node.projectId) ?? null
    const projectId = node.projectId && node.taskType !== "plugin" ? node.projectId : null
    const code = useStartRoute(epicId, projectId ? [projectId] : [])
    const availability = settings.data?.availability
    const loading = centrals.isLoading || settings.isLoading || detail.isLoading
    const pending = start.isPending || move.isPending
    const queueColumn = central ? resolveCentralColumns(settings.data?.settings.columns, central.config.columns).queue : null
    const failure = centrals.error ?? settings.error ?? detail.error
    const busy = apiErrorCode(start.error) === "CENTRAL_BUSY"
    const block = loading
        ? "Carregando a central…"
        : failure
          ? apiErrorMessage(failure, "Não foi possível carregar a central")
          : !central
            ? "O repositório desta tarefa não tem central de desenvolvimento"
            : !central.config.enabled
              ? "A central está desativada"
              : availability && !availability.available
                ? availability.reason
                : node.blockers.length
                  ? blockedMessage(node.blockers)
                  : code.block

    const confirm = () => {
        if (!central || block) return
        start.mutate({ centralId: central.id, taskId: task.id, expectedRoute: code.expectedRoute, ...(Object.keys(modelOverrides).length ? { modelOverrides } : {}) }, { onSuccess: onClose, onError: () => code.retry() })
    }
    const enqueue = () => {
        if (queueColumn) move.mutate({ task: { id: task.id, code: task.code, columnId: task.columnId }, target: queueColumn, targetLabel: "a fila da central" }, { onSuccess: onClose })
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>Iniciar a mesa de {node.label}</DialogTitle>
                    <DialogDescription>{node.title}. A mesa começa pelo plano, e nada muda no código antes de você aprovar.</DialogDescription>
                </DialogHeader>
                <dl className="space-y-4">
                    <PanelField label="Central">{central ? central.projectName : loading ? "Carregando…" : "Nenhuma"}</PanelField>
                    {central && <PanelField label="Fluxo">{TASK_AGENTIC_FLOW_LABELS[resolveCentralFlow(central.config.environment.publishPreview, detail.data?.agenticFlow)]}</PanelField>}
                    {central && projectId && (code.block || code.repos[0]?.route) && (
                        <PanelField label="Código">
                            <EpicNextRoute epicId={epicId} projectId={projectId} />
                        </PanelField>
                    )}
                    {central && settings.data && (
                        <PanelField label="Modelo">
                            <StartWorkbenchModelSettings
                                central={central}
                                taskId={task.id}
                                epicId={detail.data ? (detail.data.epicId ?? null) : undefined}
                                settings={settings.data.settings}
                                overrides={modelOverrides}
                                onChange={(role, input) =>
                                    setModelOverrides((current) => {
                                        const next = { ...current }
                                        if (input.model) next[role] = { model: input.model, variant: input.variant }
                                        else delete next[role]
                                        return next
                                    })
                                }
                            />
                        </PanelField>
                    )}
                </dl>
                {!loading && block && block !== code.block && (
                    <p role="alert" className="text-sm text-warning">
                        {block}.{" "}
                        {!central && !failure && (
                            <Link href={AGENTIC_CENTRALS_HREF} className="font-medium text-primary hover:underline">
                                Configurar centrais
                            </Link>
                        )}
                    </p>
                )}
                {!loading && !block && !start.isError && code.repos[0]?.impediment && (
                    <p className="text-sm text-muted-foreground">
                        O Opex confere a branch de novo ao iniciar.
                    </p>
                )}
                {start.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {busy ? `A central está sem vaga agora. ${queueColumn ? "Coloque a tarefa na fila: a mesa abre sozinha quando uma vaga liberar." : "Aguarde uma vaga: esta central não tem coluna de fila."}` : apiErrorMessage(start.error, "Não foi possível abrir a mesa")}
                    </p>
                )}
                {move.isError && (
                    <p role="alert" className="text-sm text-destructive">
                        {apiErrorMessage(move.error, "Não foi possível colocar na fila")}
                    </p>
                )}
                <DialogFooter>
                    <Button asChild variant="ghost" className="sm:mr-auto">
                        <Link href={workbenchPath(task.id)}>Mais opções na mesa</Link>
                    </Button>
                    <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
                        Cancelar
                    </Button>
                    {busy && queueColumn ? (
                        <Button type="button" onClick={enqueue} disabled={pending || Boolean(code.block)}>
                            {pending && <Loader2 className="animate-spin" aria-hidden />} Colocar na fila
                        </Button>
                    ) : (
                        <ReasonButton disabledReason={block} disabled={pending} onClick={confirm}>
                            {pending ? <Loader2 className="animate-spin" aria-hidden /> : <Play aria-hidden />} Iniciar mesa
                        </ReasonButton>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
